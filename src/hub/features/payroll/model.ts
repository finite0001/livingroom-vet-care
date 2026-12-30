import { z } from "zod";
import { payrollSchema } from "../workforce/people-model.ts";

const uuid = z.string().uuid(),
  day = z.iso.date(),
  instant = z.iso.datetime({ offset: true }),
  cents = z.number().int(),
  hours = z.number();
const reason = z.string().trim().min(1, "Enter a reason").max(1000);

export const adjustmentKinds = {
  PAY: "Dollar amount",
  REGULAR_HOURS: "Regular hours",
  OVERTIME_HOURS: "Overtime hours",
  SICK_HOURS: "Sick hours",
  PTO_HOURS: "PTO hours",
  HOLIDAY_HOURS: "Holiday hours",
} as const;
export const reimbursementCategories = {
  MILEAGE: "Mileage",
  SUPPLIES: "Supplies",
  TRAVEL: "Travel",
  EDUCATION: "Education",
  OTHER: "Other",
} as const;
const kind = z.enum(Object.keys(adjustmentKinds) as [keyof typeof adjustmentKinds]);
const category = z.enum(Object.keys(reimbursementCategories) as [keyof typeof reimbursementCategories]);
const status = z.enum(["PENDING", "APPROVED", "DENIED", "WITHDRAWN"]);

const checkSchema = z.object({
  code: z.string(),
  blocks: z.boolean(),
  staff_id: uuid.nullable(),
  message: z.string(),
});
const rowSchema = z.object({
  staff_id: uuid,
  name: z.string(),
  week_from: day,
  week_until: day,
  rate_cents: cents.nullable(),
  basis: z.string().nullable(),
  several_rates: z.boolean(),
  regular_hours: hours,
  overtime_hours: hours,
  sick_hours: hours,
  pto_hours: hours,
  holiday_hours: hours,
  bonus_cents: cents,
  adjustment_cents: cents,
  reimbursement_cents: cents,
});
const lineSchema = z.object({
  staff_id: uuid,
  name: z.string(),
  employment_type: z.string().nullable(),
  week_from: day,
  week_until: day,
  amount_cents: cents.nullable(),
  basis: z.string().nullable(),
  worked_hours: hours,
  regular_hours: hours,
  overtime_hours: hours,
  /** Already inside regular and overtime hours. Shown for information; never paid again. */
  rest_premium_hours: hours,
  sick_hours: hours,
  pto_hours: hours,
  holiday_hours: hours,
});
const daySchema = z.object({
  staff_id: uuid,
  on_day: day,
  week_start: day,
  employment_type: z.string().nullable(),
  amount_cents: cents.nullable(),
  basis: z.string().nullable(),
  worked_hours: hours,
  regular_hours: hours,
  overtime_hours: hours,
  rest_premium_hours: hours,
  sick_hours: hours,
  pto_hours: hours,
  holiday_hours: hours,
});
const extra = { id: uuid, staff_id: uuid, name: z.string(), reason: z.string() };
export const contentSchema = z.object({
  period: z.object({ id: uuid, starts_on: day, ends_on: day }),
  payday: day.nullable(),
  /** Source clock records and daily hours, for providers that take timecards instead of totals. */
  entries: z.array(z.object({ id: uuid, staff_id: uuid, clock_in_at: instant, clock_out_at: instant })),
  breaks: z.array(z.object({ id: uuid, staff_id: uuid, entry_id: uuid, kind: z.string(), starts_at: instant, ends_at: instant.nullable() })),
  days: z.array(daySchema),
  lines: z.array(lineSchema),
  rows: z.array(rowSchema),
  bonuses: z.array(z.object({ ...extra, amount_cents: cents, recorded_by: z.string().nullable() })),
  adjustments: z.array(
    z.object({ ...extra, kind, hours: hours.nullable(), amount_cents: cents.nullable(), original_from: day, original_until: day }),
  ),
  reimbursements: z.array(z.object({ ...extra, category, spent_on: day, amount_cents: cents })),
  estimated_gross_cents: cents.nullable(),
  checks: z.array(checkSchema),
});
const runSchema = z.object({
  id: uuid,
  version: z.number().int().positive(),
  reason: z.string(),
  created_at: instant,
  created_by: z.string().nullable(),
  content: contentSchema,
  exports: z.array(
    z.object({ id: uuid, provider: z.string(), file_name: z.string(), file_sha256: z.string(), created_at: instant, created_by: z.string().nullable() }),
  ),
});
export const periodDetailSchema = z.object({
  id: uuid,
  state: z.enum(["OPEN", "CLOSED"]),
  close_checks: z.array(checkSchema),
  preview: contentSchema.nullable(),
  changed: z.boolean(),
  export_checks: z.array(checkSchema),
  runs: z.array(runSchema),
  submission: z
    .object({ run_id: uuid, provider: z.string(), provider_gross_cents: cents.nullable(), version: z.number(), submitted_at: instant, submitted_by: z.string().nullable() })
    .nullable(),
  old_summary: payrollSchema.nullable(),
});
const matchSchema = z.object({
  staff_id: uuid,
  external_employee_id: z.string().nullable(),
  first_name: z.string(),
  last_name: z.string(),
  version: z.number(),
});
const decided = { id: uuid, staff_id: uuid, reason: z.string(), reverses_id: uuid.nullable(), status, version: z.number(), created_by: uuid };
export const overviewSchema = z.object({
  me: uuid,
  can_pay: z.boolean(),
  /** A pay manager signed in with only a password was given their own rows alone. */
  two_step_needed: z.boolean().optional(),
  can_close: z.boolean(),
  can_submit: z.boolean(),
  staff: z.array(z.object({ id: uuid, name: z.string(), active: z.boolean() })),
  /** The payroll provider's name from the time and leave settings. Null until set up. */
  provider: z.string().nullable(),
  matches: z.array(matchSchema),
  periods: z.array(
    z.object({
      id: uuid,
      starts_on: day,
      ends_on: day,
      state: z.enum(["OPEN", "CLOSED"]),
      payday: day.nullable().optional(),
      payday_version: z.number().default(0),
      run_version: z.number().default(0),
      submitted: z.boolean().default(false),
    }),
  ),
  adjustments: z.array(
    z.object({ ...decided, kind, hours: hours.nullable(), amount_cents: cents.nullable(), original_period_id: uuid, target_period_id: uuid }),
  ),
  reimbursements: z.array(z.object({ ...decided, period_id: uuid, amount_cents: cents, category, spent_on: day })),
});
/** Names copied from the provider account. An absent key means "Needs setup". */
export const providerCodesSchema = z.object({ provider: z.string().nullable(), codes: z.record(z.string(), z.string()), version: z.number().int() });
export type ProviderCodes = Partial<Record<string, string>>;
export interface EmployeeMatch extends z.infer<typeof matchSchema> {}
export interface PayrollCheck extends z.infer<typeof checkSchema> {}
export interface PayrollRow extends z.infer<typeof rowSchema> {}
export interface PayrollLine extends z.infer<typeof lineSchema> {}
export interface PayrollContent extends z.infer<typeof contentSchema> {}
export interface PayrollRun extends z.infer<typeof runSchema> {}
export interface PeriodDetail extends z.infer<typeof periodDetailSchema> {}
export interface PayrollOverview extends z.infer<typeof overviewSchema> {}

const reversal = { reverses_id: uuid, reason };
export const commandSchemas = {
  payday: z.object({ payday: day, version: z.number().int() }),
  match: z.object({
    provider: z.string().min(1),
    external_employee_id: z.string().trim().max(100).nullable(),
    first_name: z.string().trim().min(1).max(100),
    last_name: z.string().trim().min(1).max(100),
    version: z.number().int(),
  }),
  adjustment: z.union([
    z.strictObject({ ...reversal, target_period_id: uuid }),
    z
      .strictObject({
        staff_id: uuid,
        kind,
        hours: hours.nullable(),
        amount_cents: cents.nullable(),
        original_period_id: uuid,
        target_period_id: uuid,
        reason,
      })
      .refine((v) => (v.kind === "PAY" ? v.amount_cents && v.hours === null : v.hours && v.amount_cents === null), "Enter an amount other than zero"),
  ]),
  reimbursement: z.union([
    z.strictObject({ ...reversal, period_id: uuid }),
    z.strictObject({ staff_id: uuid, period_id: uuid, amount_cents: cents.positive(), category, spent_on: day, reason }),
  ]),
  decide_adjustment: z.object({ version: z.number().int(), decision: status.exclude(["PENDING"]) }),
  decide_reimbursement: z.object({ version: z.number().int(), decision: status.exclude(["PENDING"]) }),
  freeze: z.object({ period_id: uuid, version: z.number().int().min(0), reason: z.string().trim().max(1000) }),
  export: z.object({ run_id: uuid, provider: z.string().min(1), file_sha256: z.string().regex(/^[0-9a-f]{64}$/), file_name: z.string().min(1).max(200) }),
  submit: z.object({ provider_gross_cents: cents.min(0).nullable() }),
  gross: z.object({ provider_gross_cents: cents.min(0).nullable(), version: z.number().int() }),
};
export type PayrollAction = keyof typeof commandSchemas;

/** Signed dollars to whole cents, without passing through a rounded decimal. */
export function signedCents(value: string): number {
  const match = /^(-?)(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) throw new Error("Use a dollar amount with at most two decimal places");
  const total = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return match[1] && total ? -total : total;
}

export async function sha256(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface CheckLink {
  to: string;
  label: string;
}
const timePage: CheckLink = { to: "/hub/team/time-off", label: "Open time & leave" };
const payPage: CheckLink = { to: "/hub/team/people", label: "Open pay & benefits" };
const links: Record<string, CheckLink> = {
  SHIFT_OPEN: timePage,
  TIME_NOT_SUBMITTED: timePage,
  TIME_NOT_APPROVED: timePage,
  TIME_RESUBMIT: timePage,
  CLOCK_FLAG: timePage,
  CORRECTION_PENDING: timePage,
  LEAVE_PENDING: timePage,
  LEAVE_CROSSES: timePage,
  TYPE_MISSING: timePage,
  TYPE_UNSET: timePage,
  WAGE_RULES_MISSING: timePage,
  RATE_MISSING: payPage,
  RATE_MISMATCH: payPage,
  RATE_BELOW_MINIMUM: payPage,
  SALARY_BELOW_THRESHOLD: payPage,
  PROVIDER_MISSING: { to: timePage.to, label: "Set up provider" },
  PAYDAY_MISSING: { to: "#payday", label: "Set payday" },
  PAYDAY_LATE: { to: "#payday", label: "Change payday" },
  MAPPING_MISSING: { to: "#employee-matches", label: "Match employee" },
  ADJUSTMENT_PENDING: { to: "#adjustments", label: "Review adjustments" },
  ADJUSTMENT_PROBLEM: { to: "#adjustments", label: "Review adjustments" },
  HOURS_BELOW_ZERO: { to: "#adjustments", label: "Review adjustments" },
  TIME_CHANGED: { to: "#adjustments", label: "Add an adjustment" },
  REIMBURSEMENT_PENDING: { to: "#reimbursements", label: "Review reimbursements" },
};
export function checkLink(code: string): CheckLink | null {
  return links[code] ?? null;
}

export function money(value: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value / 100);
}
export function shortDay(value: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
}
export function periodLabel(period: { starts_on: string; ends_on: string }): string {
  return `${shortDay(period.starts_on)} – ${shortDay(period.ends_on)}, ${period.ends_on.slice(0, 4)}`;
}
