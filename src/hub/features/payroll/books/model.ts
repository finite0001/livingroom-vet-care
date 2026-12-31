// What goes to the books and whether it has all cleared. Pure.
import { z } from "zod";
import type { Liability, TaxDeposit } from "../../../../../supabase/functions/_shared/payroll/contract.ts";
import { quarterOf } from "../../../../../supabase/functions/_shared/payroll/accounting/money.ts";
import { liabilityStatus } from "../../../../../supabase/functions/_shared/payroll/accounting/reconcile.ts";
import { standing, type Deposit, type LiabilityRow, type StubRow } from "../due/reads.ts";

export const entrySchema = z.object({
  docNumber: z.string(),
  date: z.iso.date(),
  version: z.number().int(),
  mappingVersion: z.number().int(),
  debitCents: z.number().int(),
  creditCents: z.number().int(),
  lines: z.array(z.object({ account: z.string(), description: z.string(), debitCents: z.number().int(), creditCents: z.number().int() })),
  files: z.array(z.object({ name: z.string(), contentType: z.string(), text: z.string() })),
  entrySha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** What the entry leaves out, in plain words. */
  notes: z.array(z.string()).optional(),
});
export type Entry = z.infer<typeof entrySchema>;
export const balanced = (e: Pick<Entry, "debitCents" | "creditCents">) => e.debitCents === e.creditCents;
/** Refusals that are fixed by choosing accounts in setup. */
export const needsAccounts = (code: string) => /ACCOUNT|MAPPING|ROLE|STAFF_GROUP/.test(code);

export interface Run {
  id: string;
  payday: string;
  kind: string;
  people: number;
  netCents: number;
}
export const runKindName = (kind: string) =>
  (({ REGULAR: "Regular payroll", OFF_CYCLE: "Extra payday", FIX_MISTAKE: "Correction", EXTERNAL_PAY: "Pay made outside", FIRST_PAY: "First pay", FINAL_PAY: "Final pay" }) as Record<string, string>)[kind] ??
  kind.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** One row per pay run that has paystubs and still stands, newest first. */
export function runsFrom(stubs: StubRow[]): Run[] {
  const runs = new Map<string, Run>();
  for (const s of stubs) {
    if (s.superseded) continue;
    const run = runs.get(s.run_id) ?? { id: s.run_id, payday: s.payday, kind: s.run_kind, people: 0, netCents: 0 };
    run.people += 1;
    run.netCents += s.content.netCents;
    runs.set(s.run_id, run);
  }
  return [...runs.values()].sort((a, b) => b.payday.localeCompare(a.payday) || a.id.localeCompare(b.id));
}

export interface PaidItem {
  purpose: string;
  payee_kind: string;
  amount_cents: number;
  returned: unknown;
}
/** Net pay owed by a run against what went out in its payment files and checks. */
export function clearing(run: Run, files: { replaced: boolean; status?: string; items: PaidItem[] }[]) {
  const paidCents = files
    .filter((f) => !f.replaced && f.status !== "VOIDED")
    .flatMap((f) => f.items)
    .filter((i) => i.payee_kind === "STAFF" && !i.returned)
    .reduce((t, i) => t + i.amount_cents, 0);
  // Pay made outside payroll was already paid, so nothing is left to clear.
  const owedCents = run.kind === "EXTERNAL_PAY" ? 0 : run.netCents;
  return { owedCents, paidCents, leftCents: owedCents - paidCents };
}

/** Each agency by quarter: what paychecks owe against what was recorded as paid. */
export function owedAndPaid(rows: LiabilityRow[], deposits: Deposit[]) {
  const owed: Liability[] = rows.filter((l) => !l.superseded && !l.paid_outside).map((l) => l.content);
  const paid: TaxDeposit[] = standing(deposits).map((d) => ({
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
  }));
  return liabilityStatus(owed, paid, "QUARTER");
}
