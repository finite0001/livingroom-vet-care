// The accountant's read-only view: one shape for both sources, and the evidence index. Pure.
import { z } from "zod";
import type { Liability, Paystub, TaxDeposit } from "../../../../../supabase/functions/_shared/payroll/contract.ts";
import { quarterOf } from "../../../../../supabase/functions/_shared/payroll/accounting/money.ts";
import { payRunEvidenceIndex, quarterEvidenceIndex, type EvidenceManifest, type PaymentBatchRef } from "../../../../../supabase/functions/_shared/payroll/evidence/packs.ts";
import { depositSchema, filingSchema, liabilityRowSchema, standing, stubContentSchema, type Deposit, type Filing, type LiabilityRow } from "../due/reads.ts";

const lastFour = z.string().max(4).nullable();

/** Bank details inside a stored run are dropped: only these fields are kept. */
export const runSchema = z
  .object({
    id: z.string(), kind: z.string(), version: z.number().int(), approved: z.boolean(), superseded: z.boolean(),
    reason: z.string().nullable(), frozen_at: z.string(), frozen_by: z.string().nullable(), content: z.object({ payday: z.iso.date() }),
  })
  .transform(({ content, ...run }) => ({ ...run, payday: content.payday }));
export type Run = z.output<typeof runSchema>;
export const approvalSchema = z.object({
  run_id: z.string(), kind: z.string(), version: z.number().int(), payday: z.string(), approved_at: z.string(),
  frozen_by: z.string().nullable(), approved_by: z.string().nullable(),
  reversal: z.object({ reason: z.string(), recorded_at: z.string(), recorded_by: z.string().nullable() }).nullable(),
});
export type Approval = z.infer<typeof approvalSchema>;
export const stubSchema = z.object({
  id: z.string(), run_id: z.string(), staff_id: z.string(), name: z.string().nullable(), payday: z.iso.date(), superseded: z.boolean(),
  ssn_last_four: lastFour, bank_last_four: lastFour, content: stubContentSchema.transform((c) => c as Paystub),
});
export type Stub = z.infer<typeof stubSchema>;
/** The server rows carry which pay runs a payment covers. */
export const paidSchema = depositSchema.extend({ run_ids: z.array(z.string()).nullable().optional() });
export type Paid = z.infer<typeof paidSchema>;
export const yearSchema = z.object({
  runs: z.array(runSchema),
  stubs: z.array(stubSchema),
  liabilities: z.array(liabilityRowSchema),
  deposits: z.array(paidSchema),
  filings: z.array(filingSchema),
});
export interface YearBooks {
  runs: Run[];
  stubs: Stub[];
  liabilities: LiabilityRow[];
  deposits: Paid[];
  filings: Filing[];
}

export const paymentFileSchema = z.object({
  id: z.string(), kind: z.string(), payday: z.string().nullish(), period: z.string().nullish(), file_name: z.string().nullish(), sha256: z.string(),
  status: z.string().nullish(), made_by: z.string().nullish(), made_at: z.string(), sent_on: z.string().nullish(), sent_by: z.string().nullish(),
  replace_reason: z.string().nullish(), void_reason: z.string().nullish(),
});
export type PaymentFile = z.infer<typeof paymentFileSchema>;
export const postingSchema = z.object({
  id: z.string(), version: z.number().int(), mapping_version: z.number().int(), entry_sha256: z.string().nullable(), posted_by: z.string().nullable(), posted_at: z.string(),
  payday: z.string().nullish(), agency: z.string().nullish(), period_end: z.string().nullish(),
});
export type Posting = z.infer<typeof postingSchema>;
export const logRowSchema = z.object({
  seq: z.number().int(), id: z.string().or(z.number()), created_at: z.string(), actor_name: z.string().nullable(),
  action: z.string(), subject: z.string().nullable(), details: z.unknown(), row_hash: z.string().nullable(),
});
export const logSchema = z.object({ rows: z.array(logRowSchema), next_before: z.number().int().nullable() });
export type LogPage = z.infer<typeof logSchema>;
export const verifySchema = z.object({ ok: z.boolean(), first_bad_seq: z.number().int().nullable(), rows: z.number().int() });
export const chainSentence = (v: z.infer<typeof verifySchema>) =>
  v.ok ? `Chain verified: ${v.rows} entries, none changed or missing.` : `Broken: the first broken link is entry ${v.first_bad_seq}.`;

export interface LogFilters {
  action: string;
  from: string;
  until: string;
}
/** Only the filters that were filled in are sent. */
export const logFilters = (f: LogFilters) => ({
  ...(f.action ? { action_prefix: f.action } : {}),
  ...(f.from ? { from: `${f.from}T00:00:00-07:00` } : {}),
  ...(f.until ? { until: `${f.until}T23:59:59-07:00` } : {}),
});

export const toTaxDeposit = (d: Deposit): TaxDeposit => ({
  depositId: d.id,
  agency: d.agency,
  period: quarterOf(d.period_end),
  periodStart: d.period_start,
  periodEnd: d.period_end,
  dueDate: d.due_on,
  settlementDate: d.paid_on,
  method: d.method,
  lines: d.lines ?? [],
  cents: d.amount_cents,
  confirmationNumber: d.confirmation,
});

export interface Pack {
  complete: boolean;
  items: EvidenceManifest["items"];
}
const without = (manifest: EvidenceManifest, keys: string[]): EvidenceManifest => {
  const items = manifest.items.filter((i) => !keys.includes(i.key));
  const missing = items.filter((i) => i.required && !i.present).map((i) => i.title);
  return { ...manifest, items, missing, complete: missing.length === 0 };
};

/**
 * The index for one pay run. The journal file is not stored, and only pay managers
 * can see payment files, so those lines are left out where they cannot be known.
 */
export async function runPack(books: YearBooks, approvals: Approval[], runId: string, batch: PaymentBatchRef | null | undefined) {
  const stubs: Paystub[] = books.stubs.filter((s) => s.run_id === runId).map((s) => s.content);
  if (stubs.length === 0) return null;
  const liabilities: Liability[] = books.liabilities.filter((l) => l.run_id === runId).map((l) => l.content);
  const confirmations = standing(books.deposits)
    .filter((d) => d.run_ids?.includes(runId) || liabilities.some((l) => l.agency === d.agency && l.payday >= d.period_start && l.payday <= d.period_end))
    .map((d) => ({
      depositId: d.id, agency: d.agency, period: quarterOf(d.period_end), settlementDate: d.paid_on, cents: d.amount_cents,
      confirmationNumber: d.confirmation, receiptHash: null,
    }));
  const approval = approvals.find((a) => a.run_id === runId && !a.reversal);
  const manifest = await payRunEvidenceIndex({
    stubs,
    liabilities,
    approvals: approval ? [{ step: "approved", actorId: approval.approved_by ?? "unknown", actorRole: "approver", at: approval.approved_at }] : [],
    paymentBatch: batch ?? null,
    journal: null,
    depositConfirmations: confirmations,
  });
  return without(manifest, batch === undefined ? ["journal", "payment_batch"] : ["journal"]);
}

export async function quarterPack(books: YearBooks, approvals: Approval[], year: number, quarter: number) {
  const label = `${year}-Q${quarter}`;
  const inQuarter = (day: string) => quarterOf(day) === label;
  const stubs = books.stubs.filter((s) => !s.superseded && inQuarter(s.payday));
  if (stubs.length === 0) return null;
  const runManifests: EvidenceManifest[] = [];
  for (const id of new Set(stubs.map((s) => s.run_id))) {
    const pack = await runPack(books, approvals, id, undefined);
    if (pack) runManifests.push(pack);
  }
  const manifest = await quarterEvidenceIndex({
    quarter: label,
    runManifests,
    stubs: stubs.map((s) => s.content),
    liabilities: books.liabilities.filter((l) => !l.superseded && !l.paid_outside && inQuarter(l.payday)).map((l) => l.content),
    deposits: standing(books.deposits).filter((d) => inQuarter(d.period_end)).map(toTaxDeposit),
    journals: [],
    requiredForms: ["941", "CO UI", "CO FAMLI"],
    filedReturns: standing(books.filings)
      .filter((f) => inQuarter(f.period_end))
      .map((f) => ({ form: f.form, period: label, filedAt: f.filed_on, fileHash: f.file_sha256, confirmationNumber: f.confirmation, acknowledgmentHash: null })),
    filedFigures: [],
  });
  return without(manifest, ["journals", "wage_tie_out"]);
}
