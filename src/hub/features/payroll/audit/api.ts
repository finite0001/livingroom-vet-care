import { z } from "zod";
import { call, readLedger, readLiabilities } from "../due/api";
import {
  approvalSchema, logFilters, logSchema, paidSchema, paymentFileSchema, postingSchema, type PaymentFile, type Posting, runSchema, stubSchema, verifySchema, yearSchema, type Approval, type LogFilters, type YearBooks,
} from "./model";

const auditorData = async (resource: string, params: Record<string, unknown> = {}) =>
  z.object({ data: z.unknown() }).parse(await call("auditor_read", { p_resource: resource, p_params: params })).data;

export interface Source {
  manager: boolean;
  year: (year: number) => Promise<YearBooks>;
  approvals: (year: number, books: YearBooks) => Promise<Approval[]>;
  files: (year: number, books: YearBooks) => Promise<PaymentFile[]>;
  postings: (year: number) => Promise<Posting[]>;
  log: (filters: LogFilters, before: number | null) => Promise<z.infer<typeof logSchema>>;
  verify: () => Promise<z.infer<typeof verifySchema>>;
}

const auditorSource: Source = {
  manager: false,
  year: async (year) => {
    const [runs, stubs, liabilities, deposits, filings] = await Promise.all(
      ["runs", "stubs", "liabilities", "deposits", "filings"].map((r) => auditorData(r, { year })),
    );
    return yearSchema.parse({ runs, stubs, liabilities, deposits, filings });
  },
  approvals: async (year) => z.array(approvalSchema).parse(await auditorData("approvals", { year })),
  files: async (year) => z.array(paymentFileSchema).parse(await auditorData("payment_files", { year })),
  postings: async (year) => z.array(postingSchema).parse(await auditorData("accounting_postings", { year })),
  log: async (filters, before) => logSchema.parse(await auditorData("audit", { filters: logFilters(filters), before, limit: 50 })),
  verify: async () => verifySchema.parse(await auditorData("audit_verify")),
};

const decision = z.object({
  run: z.object({ id: z.string(), kind: z.string(), version: z.number().int(), frozen_by_name: z.string().nullable(), content: z.object({ payday: z.string() }) }).nullable(),
  approval: z.object({ approved_at: z.string(), approved_by_name: z.string().nullable() }).nullable(),
});

const managerSource: Source = {
  manager: true,
  year: async (year) => {
    const [stubs, names, numbers, liabilities, ledger, next] = await Promise.all([
      call("payroll_stubs_read", { p_year: year, p_staff: null }),
      call("payroll_staff_info_read", { p_staff: null }),
      call("payroll_sensitive_read", { p_staff: null }),
      readLiabilities(year),
      readLedger(year),
      readLedger(year + 1),
    ]);
    const known = new Map(z.array(z.object({ staff_id: z.string(), name: z.string().nullable() })).parse(names).map((n) => [n.staff_id, n.name]));
    const held = z
      .array(z.object({ staff_id: z.string(), field: z.string(), last_four: z.string().max(4).nullable(), erased: z.boolean().nullable().optional() }))
      .parse(numbers);
    const four = (staff: string, field: string) => held.find((h) => h.staff_id === staff && h.field === field && !h.erased)?.last_four ?? null;
    const rows = z.array(stubSchema.omit({ name: true, ssn_last_four: true, bank_last_four: true }).extend({ run_kind: z.string() })).parse(stubs);
    const runs = [...new Map(rows.map((r) => [r.run_id, r])).values()];
    const inYear = <T extends { period_end: string }>(list: T[]) => list.filter((r) => r.period_end.startsWith(`${year}-`));
    return {
      runs: runs.map((r) => runSchema.parse({
        id: r.run_id, kind: r.run_kind, version: 1, approved: true, superseded: r.superseded, reason: null, frozen_at: r.payday, frozen_by: null, content: { payday: r.payday },
      })),
      stubs: rows.map((r) => ({ ...r, name: known.get(r.staff_id) ?? null, ssn_last_four: four(r.staff_id, "SSN"), bank_last_four: four(r.staff_id, "BANK_ACCOUNT") })),
      liabilities,
      deposits: z.array(paidSchema).parse(inYear([...ledger.deposits, ...next.deposits])),
      filings: inYear([...ledger.filings, ...next.filings]),
    };
  },
  approvals: async (_year, books) => {
    const found = await Promise.all(books.runs.map(async (r) => decision.parse(await call("payroll_approval_read", { p_period: null, p_run: r.id }))));
    return found.flatMap(({ run, approval }) =>
      run && approval
        ? [{
            run_id: run.id, kind: run.kind, version: run.version, payday: run.content.payday, approved_at: approval.approved_at,
            frozen_by: run.frozen_by_name, approved_by: approval.approved_by_name, reversal: null,
          }]
        : [],
    );
  },
  files: async (_year, books) => {
    const found = await Promise.all(books.runs.map(async (run) => {
      const { files } = z.object({ files: z.array(z.record(z.string(), z.unknown())) }).parse(await call("payroll_payments_read", { p_run: run.id }));
      return files.map((f) => paymentFileSchema.parse({ ...f, run_id: run.id, payday: run.payday, made_by: f.created_by, made_at: f.created_at }));
    }));
    return found.flat();
  },
  postings: async (year) => z.array(postingSchema).parse(await call("payroll_accounting_postings_read", { p_year: year })),
  log: async (filters, before) => logSchema.parse(await call("payroll_audit_read", { p_filters: logFilters(filters), p_before: before, p_limit: 50 })),
  verify: async () => verifySchema.parse(await call("payroll_audit_verify")),
};

/**
 * The accountant's grant is asked about first, so an accountant makes no staff call at all. Only a staff account is
 * answered "separate from staff access", and only then are the manager's own reads tried.
 */
export async function openSource(): Promise<Source> {
  try {
    await auditorData("audit_verify");
    return auditorSource;
  } catch (cause) {
    if (!(cause instanceof Error && /separate from staff access/i.test(cause.message))) throw cause;
    const overview = z.object({ can_pay: z.boolean(), two_step_needed: z.boolean().optional() }).parse(await call("payroll_read"));
    if (overview.two_step_needed) throw new Error("Two-step sign-in required");
    if (overview.can_pay) return managerSource;
    throw cause;
  }
}

export async function readEmployerAccounts() {
  return z
    .array(z.object({
      effective_from: z.string(), ein: z.string().nullable(), co_withholding_account: z.string().nullable(),
      co_ui_account: z.string().nullable(), co_famli_account: z.string().nullable(),
    }))
    .parse(await auditorData("employer_accounts"));
}

const grants = z.object({
  grants: z.array(z.object({
    id: z.string(), auditor_id: z.string(), auditor_email: z.string().nullish(), note: z.string().nullable(), show_account_numbers: z.boolean(),
    expires_at: z.string(), revoked_at: z.string().nullable(), granted_by: z.string().nullable(), active: z.boolean(),
  })),
});
export const readGrants = async () => grants.parse(await call("payroll_auditor_read")).grants;
export async function auditorCommand(action: "grant" | "revoke", id: string, data: Record<string, unknown>) {
  const saved = z.object({ id: z.string() }).parse(await call("payroll_auditor_command", { p_action: action, p_id: id, p_data: data }));
  if (saved.id !== id) throw new Error("The save could not be checked. Refresh before trying again.");
}
