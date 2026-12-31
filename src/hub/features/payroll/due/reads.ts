// Shapes of the stored payroll records these screens read. Unknown keys are
// dropped on parse, so account numbers and taxpayer numbers never reach the cache.
import { z } from "zod";
import type { Agency, EarningKind, Paystub, TaxCode } from "../../../../../supabase/functions/_shared/payroll/contract.ts";
import { AGENCIES, EARNING_KINDS, TAX_CODES } from "../../../../../supabase/functions/_shared/payroll/contract.ts";

const day = z.iso.date();
const cents = z.number().int();
const id = z.string().min(1);
export const agencySchema = z.enum([...AGENCIES] as [Agency, ...Agency[]]);
const code = z.enum([...TAX_CODES] as [TaxCode, ...TaxCode[]]);
const taxAmount = z.object({ code, cents });
const taxLine = z.object({ code, taxableWagesCents: cents, cents });

export const stubContentSchema = z.object({
  stubId: id,
  runId: id,
  staffId: id,
  payday: day,
  periodStart: day,
  periodEnd: day,
  earnings: z.array(z.object({ kind: z.enum([...EARNING_KINDS] as [EarningKind, ...EarningKind[]]), hours: z.number().nullable(), cents })),
  grossCents: cents,
  deductions: z.array(
    z.object({
      kind: z.enum(["RETIREMENT_PRETAX", "HEALTH_PRETAX", "GARNISHMENT", "OTHER_POSTTAX"]),
      label: z.string(),
      cents,
      lowers: z.array(code),
      payeeRef: z.string().optional(),
    }),
  ),
  employeeTaxes: z.array(taxLine),
  employerTaxes: z.array(taxLine),
  reimbursementCents: cents,
  netCents: cents,
  tablesVersion: z.string(),
  warnings: z.array(z.string()),
});

export const stubRowSchema = z.object({
  id,
  run_id: id,
  staff_id: id,
  payday: day,
  superseded: z.boolean(),
  run_kind: z.string(),
  correction_role: z.string().nullable(),
  content: stubContentSchema.transform((c) => c as Paystub),
});
export const stubRowsSchema = z.array(stubRowSchema);
export interface StubRow extends z.infer<typeof stubRowSchema> {}

export const liabilityContentSchema = z.object({
  runId: id,
  payday: day,
  agency: agencySchema,
  returnPeriodEnd: day,
  lines: z.array(taxAmount),
  cents,
});
export const liabilityRowSchema = z.object({
  id,
  run_id: id,
  agency: agencySchema,
  payday: day,
  cents,
  superseded: z.boolean(),
  run_kind: z.string().optional(),
  paid_outside: z.boolean().default(false),
  content: liabilityContentSchema,
});
export const liabilityRowsSchema = z.array(liabilityRowSchema);
export interface LiabilityRow extends z.infer<typeof liabilityRowSchema> {}

export const depositSchema = z.object({
  id,
  agency: agencySchema,
  period_start: day,
  period_end: day,
  amount_cents: cents,
  due_on: day,
  paid_on: day,
  lines: z.array(taxAmount).nullable(),
  method: z.enum(["ACH", "AGENCY_SITE", "CHECK"]),
  confirmation: z.string(),
  reverses_id: id.nullable(),
  reason: z.string().nullable(),
  recorded_by: z.string().nullable(),
  recorded_at: z.string(),
  reversed: z.boolean(),
});
export const filingSchema = z.object({
  id,
  agency: z.string(),
  form: z.string(),
  period_start: day,
  period_end: day,
  filed_on: day,
  final_return: z.boolean().optional(),
  confirmation: z.string(),
  file_sha256: z.string(),
  /** Whether that fingerprint is of an uploaded file or of the figures on the return. */
  hash_of: z.enum(["FILE", "FIGURES"]).optional(),
  reverses_id: id.nullable(),
  reason: z.string().nullable(),
  recorded_by: z.string().nullable(),
  recorded_at: z.string(),
  reversed: z.boolean(),
});
/** Tax a correction gave back to a payday: what is left of it, and whether a return already filed has to be amended. */
export const taxCreditSchema = z.object({
  run_id: id,
  agency: agencySchema,
  tax_period_end: day,
  credit_cents: cents,
  used_cents: cents,
  left_cents: cents,
  plan_id: id.nullable(),
  needs_amended_return: z.boolean(),
});
export interface TaxCredit extends z.infer<typeof taxCreditSchema> {}
export const ledgerSchema = z.object({ year: z.number().int(), deposits: z.array(depositSchema), filings: z.array(filingSchema), tax_credits: z.array(taxCreditSchema).default([]) });
export interface Deposit extends z.infer<typeof depositSchema> {}
export interface Filing extends z.infer<typeof filingSchema> {}

/** A recorded row still counts when it is neither a reversal nor reversed. */
export const standing = <T extends { reversed?: boolean; reverses_id?: string | null }>(rows: T[]): T[] =>
  rows.filter((r) => !r.reversed && r.reverses_id === null);

const confirmed = <T extends z.ZodType>(value: T) => z.object({ value, source: z.string(), confirmedOn: day.nullable() });
const anyConfirmed = z.object({ confirmedOn: day.nullable() });
export const siteSchema = z.object({
  siteName: confirmed(z.string()),
  siteUrl: confirmed(z.string()),
  taxTypeLabel: confirmed(z.string()),
  periodLabelStyle: confirmed(z.enum(["QUARTER", "MONTH", "YEAR", "PERIOD_END_DATE"])),
  steps: confirmed(z.array(z.string())),
});
export interface Site extends z.infer<typeof siteSchema> {}
const achKeys = ["routingNumber", "accountNumber", "accountType", "receivingName", "companyEntryDescription", "taxTypeCode", "txpLayout", "identificationKey"] as const;

const agencyConfig = z.object({
  method: z.enum(["ACH", "AGENCY_SITE", "CHECK"]),
  // Only the confirmation dates are kept. The agency's bank numbers are dropped here.
  ach: z.object(Object.fromEntries(achKeys.map((k) => [k, anyConfirmed])) as Record<(typeof achKeys)[number], typeof anyConfirmed>).nullable(),
  site: siteSchema.nullable(),
});
const limits = z.object({ agencyConfirmedOnOrAfter: day }).nullable();
// A change that waits for a second person is not used: only what is in use is read from it.
const status = z.string().nullish();

export const paymentSetupSchema = z
  .object({
    limits,
    status,
    in_use: z.object({ limits }).nullish(),
    agencies: z.array(agencyConfig.extend({ agency: agencySchema, status, in_use: agencyConfig.nullish() })),
  })
  .transform((setup) => ({
    confirmedSince: (!setup.status || setup.status === "IN_USE" ? setup.limits : setup.in_use?.limits)?.agencyConfirmedOnOrAfter ?? null,
    agencies: setup.agencies.flatMap((newest) => {
      const used = !newest.status || newest.status === "IN_USE" ? newest : newest.in_use;
      return used ? [{ ...used, agency: newest.agency }] : [];
    }).map((a) => ({
      agency: a.agency,
      method: a.method,
      site: a.site,
      achConfirmedOn: a.ach ? achKeys.map((k) => a.ach![k].confirmedOn) : null,
    })),
  }));
export type PaymentSetup = z.output<typeof paymentSetupSchema>;
