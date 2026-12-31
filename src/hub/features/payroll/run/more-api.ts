import { z } from "zod";
import { call } from "../../workforce/leave-api";
import type { Contractor, FreezeData, RunKind } from "./requests";

const cents = z.number().int();
const employerSchema = z.object({
  needs_setup: z.array(z.string()),
  settings: z
    .object({
      pay_periods_per_year: cents.nullable(),
      famli_employer_share_paid: z.boolean().nullable(),
      federal_deposit_schedule: z.string().nullable(),
      co_withholding_frequency: z.string().nullable(),
      denver_opt_enabled: z.boolean().nullable(),
    })
    .passthrough()
    .nullable(),
  co_sui_rates: z.array(z.object({ component: z.string(), effective_from: z.string(), effective_to: z.string().nullish() })).optional(),
  co_sui_today: z.object({ base: z.unknown(), support: z.unknown(), solvency: z.unknown() }),
});
export async function readEmployer() {
  return employerSchema.parse(await call("payroll_employer_read", {}));
}

const contractorSchema = z.object({
  contractor_id: z.string().uuid(),
  name: z.string(),
  outside_us: z.boolean(),
  active: z.boolean(),
  entity_type: z.string(),
  tax_form: z.string().nullable(),
  tin_status: z.string(),
  gave_ssn: z.boolean(),
  first_work_date: z.string().nullable(),
  new_hire_reported: z.boolean(),
  paid_this_year_cents: cents,
  /** Last year, this year and next: what is sent, and what is approved but not sent yet. */
  year_totals: z.array(z.object({
    year: cents, paid_cents: cents, pending_cents: cents,
    pending: z.array(z.object({ payday: z.string(), reportableCents: cents })),
  })),
  // The fingerprint never leaves the server. The planner only asks that a stored account has one, and the database drops it on save.
  account: z
    .object({ accountId: z.string(), last4: z.string().max(4) })
    .transform((a) => ({ ...a, fingerprint: "on-file" }))
    .nullable(),
});
export async function readContractors(): Promise<Contractor[]> {
  return z.array(contractorSchema).parse(await call("payroll_contractors_read", {})) as Contractor[];
}

export async function freezeRun(id: string, kind: RunKind, data: FreezeData & { corrects_run_id?: string }) {
  const receipt = z.object({ id: z.string(), action: z.string() }).parse(await call("payroll_special_freeze", { p_id: id, p_kind: kind, p_data: data }));
  if (receipt.id !== id) throw new Error("The run could not be confirmed. Refresh before retrying.");
}

/** What the tax engine needs to check pay made outside the system. */
export async function readTaxFacts(staffId: string, payday: string) {
  const [form, ytd] = await Promise.all([
    call("payroll_tax_profile_read", { p_staff: staffId }),
    call("payroll_ytd", { p_year: Number(payday.slice(0, 4)), p_staff: staffId, p_before: payday }),
  ]);
  const profile = z
    .object({ profile: z.object({ staffId: z.string(), w4: z.record(z.string(), z.unknown()), dr0004: z.unknown(), exemptFrom: z.array(z.string()) }).nullable() })
    .parse(form).profile;
  return { profile, ytd: z.record(z.string(), z.unknown()).parse(ytd) };
}

const done = z.object({ id: z.string(), action: z.string() });
export async function reverseRun(id: string, runId: string, reason: string) {
  return done.parse(await call("payroll_reverse", { p_id: id, p_run: runId, p_reason: reason }));
}
export async function returnPayment(item: string, reason: string) {
  return done.parse(await call("payroll_payment_return", { p_item: item, p_reason: reason }));
}
export async function resendPayment(id: string, item: string, sendOn: string) {
  return done.parse(await call("payroll_payment_resend", { p_id: id, p_item: item, p_send_on: sendOn }));
}
