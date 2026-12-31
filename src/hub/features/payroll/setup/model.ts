import { cleanStateAccount } from "../../../../../supabase/functions/_shared/payroll/filings/stateAccounts.ts";
import { deductionReadiness, type DeductionReadiness, type SavedDeductionSet } from "../../../../../supabase/functions/_shared/payroll/runs/readiness.ts";
import { missingOn, rulesDate } from "../run/requests.ts";
import { z } from "zod";
import { SUGGESTED_CHART } from "../../../../../supabase/functions/_shared/payroll/accounting/mapping.ts";
import type { Agency, Dr0004, TaxCode, W4Current, W4Legacy } from "../../../../../supabase/functions/_shared/payroll/contract.ts";

// ---------- What the database answers ----------
const id = z.string().uuid();
const text = z.string().nullable();
const address = z.object({ deliveryAddress: z.string(), city: z.string(), state: z.string(), zip: z.string() }).passthrough();
export type Address = z.infer<typeof address>;

export const meSchema = z.object({ me: id, can_pay: z.boolean(), two_step_needed: z.boolean().optional() });

const suiRow = z.object({ id, component: z.enum(["BASE", "SUPPORT", "SOLVENCY"]), effective_from: z.string(), effective_to: z.string(), rate_per_million: z.number().int(), source: z.string() });
export const employerSettingsSchema = z.object({
  effective_from: z.string(),
  federal_deposit_schedule: text, pay_periods_per_year: z.number().nullable(), famli_employer_share_paid: z.boolean().nullable(),
  co_withholding_frequency: text, denver_opt_enabled: z.boolean().nullable(), denver_opt_frequency: text,
  ein: text, co_withholding_account: text, co_ui_account: text, co_famli_account: text,
  form_945_lookback: z.record(z.string(), z.number()).nullish(),
});
export type EmployerSettings = z.infer<typeof employerSettingsSchema>;
export const employerSchema = z.object({
  version: z.number().int(), today: z.string(), needs_setup: z.array(z.string()), settings: employerSettingsSchema.nullable(),
  in_force_version: z.number().nullable(),
  co_sui_today: z.object({ base: z.unknown(), support: z.unknown(), solvency: z.unknown() }),
  co_sui_rates: z.array(suiRow),
});
export type Employer = z.infer<typeof employerSchema>;

export const filingSchema = z.object({
  version: z.number().int(),
  employer: z.object({ legal_name: z.string(), address, contact_name: z.string(), contact_phone: z.string(), contact_email: z.string(), ssa_user_id: text }).nullable(),
});
export type Filing = z.infer<typeof filingSchema>;

// The two numbers are the ones in force. A saved change sits in `pending` until a second person approves it.
export const safetySchema = z.object({
  version: z.number().int(),
  bank_hold_days: z.number().nullable(),
  sensitive_retention_days: z.number().nullable(),
  needs_setup: z.array(z.string()),
  pending: z
    .object({ version: z.number().int(), bank_hold_days: z.number().nullable(), sensitive_retention_days: z.number().nullable(), saved_by: z.string().nullable(), saved_at: z.string(), can_decide: z.boolean() })
    .nullish(),
});
export const agencySetupSchema = z.object({ agency: z.string(), version: z.number().int(), method: z.enum(["ACH", "AGENCY_SITE", "CHECK"]), ach: z.record(z.string(), z.unknown()).nullable(), site: z.record(z.string(), z.unknown()).nullable() });
export type AgencySetup = z.infer<typeof agencySetupSchema>;
const setupStatus = z.enum(["WAITING", "IN_USE", "REJECTED"]).nullish();
const limitsSchema = z.object({ maxOverAverageBasisPoints: z.number(), minHistoryCount: z.number(), agencyConfirmedOnOrAfter: z.string() }).nullable();
/** The newest version as saved, who saved it, whether it waits, and the version payments use now. */
export const paymentSetupSchema = z.object({
  version: z.number().int(),
  limits: limitsSchema,
  originator: z.record(z.string(), z.unknown()).nullable(),
  bank_lead_days: z.number().int().nullish(),
  transfer_service: z.string().nullish(),
  handout_hold_minutes: z.number().int().nullish(),
  status: setupStatus,
  reason: z.string().nullish(),
  saved_by: z.string().nullish(),
  can_decide: z.boolean().optional(),
  in_use: z
    .object({ version: z.number().int(), limits: limitsSchema, originator: z.record(z.string(), z.unknown()).nullable(), bank_lead_days: z.number().int().nullish(), transfer_service: z.string().nullish(), handout_hold_minutes: z.number().int().nullish() })
    .nullish(),
  needs_setup: z.array(z.string()),
  agencies: z.array(
    agencySetupSchema.extend({
      saved_by: z.string().nullish(),
      status: setupStatus,
      can_decide: z.boolean().optional(),
      in_use: z.object({ version: z.number().int(), method: z.string() }).passthrough().nullish(),
    }),
  ),
});
export type PaymentSetup = z.infer<typeof paymentSetupSchema>;

const account = z.object({ name: z.string(), id: text, type: z.enum(["Expense", "Other Current Liability", "Bank"]) });
export type Account = z.infer<typeof account>;
export const mappingSchema = z.object({ version: z.number().int(), accounts: z.record(z.string(), account).nullable() });

export const staffInfoSchema = z.object({
  staff_id: id, name: text, version: z.number().int(), first_name: text, middle_name: text, last_name: text, suffix: text,
  owner_or_officer: z.boolean().nullable(), address: address.nullable(), staff_group: text, workers_comp_class: text, retirement_plan_type: text,
});
export type StaffInfo = z.infer<typeof staffInfoSchema>;
export const staffInfoListSchema = z.array(staffInfoSchema);

export const taxListSchema = z.array(z.object({ staff_id: id, active: z.boolean(), profile: z.unknown() }));
export const taxReadSchema = z.object({
  staff_id: id, today: z.string(),
  forms: z.array(z.object({ id, kind: z.enum(["W4", "DR0004", "EXEMPT_FROM"]), effective_on: z.string(), signed_on: text, ended_on: text, content: z.unknown() })),
});
export type TaxForm = z.infer<typeof taxReadSchema>["forms"][number];

export const numbersSchema = z.array(z.object({ staff_id: id, field: z.enum(["SSN", "EIN", "BANK_ROUTING", "BANK_ACCOUNT"]), last_four: z.string().regex(/^\d{4}$/), erased: z.boolean() }));
export type Numbers = z.infer<typeof numbersSchema>;
export const bankSchema = z.array(z.object({
  account_id: id, staff_id: id, name: text, last_four: z.string().regex(/^\d{4}$/), account_type: z.enum(["CHECKING", "SAVINGS"]),
  hold_until: z.string(), written_by: text, status: z.enum(["ERASED", "REJECTED", "UNCONFIRMED", "ON_HOLD", "IN_USE", "REPLACED"]), can_confirm: z.boolean(),
}));
export type BankAccount = z.infer<typeof bankSchema>[number];
const splitRule = z.object({ kind: z.enum(["FIXED", "PERCENT", "REMAINDER"]), cents: z.number().int().optional(), basisPoints: z.number().int().optional() });
export const splitSchema = z.array(z.object({
  id, staff_id: id, parts: z.array(z.object({ account_id: id, last_four: z.string().regex(/^\d{4}$/), account_type: z.enum(["CHECKING", "SAVINGS"]), rule: splitRule })),
  hold_until: z.string(), status: z.enum(["REJECTED", "UNCONFIRMED", "ON_HOLD", "WAITING_FOR_ACCOUNT", "IN_USE", "REPLACED"]), can_confirm: z.boolean(),
}));
export type Split = z.infer<typeof splitSchema>[number];

export const sensitiveResultSchema = z.object({ staffId: id, kind: z.enum(["SSN", "EIN", "BANK"]), last4: z.string().regex(/^\d{4}$/) });

export const noticesSchema = z.array(z.object({
  id, kind: z.string(), seen_at: text, created_at: z.string(),
  details: z.object({ accounts: z.number().optional(), last_four: z.string().optional(), hold_until: z.string().optional(), by_you: z.boolean().optional(), by: text.optional() }),
}));
export type Notice = z.infer<typeof noticesSchema>[number];

const deductionLine = z.object({
  kind: z.enum(["RETIREMENT_PRETAX", "HEALTH_PRETAX", "GARNISHMENT", "OTHER_POSTTAX"]),
  label: z.string(), cents: z.number().int(), lowers: z.array(z.string()), payeeRef: z.string().optional(),
  maxDisposableBasisPoints: z.number().nullish(), noPercentageLimit: z.boolean().optional(),
});
export type DeductionLine = z.infer<typeof deductionLine>;
export const deductionsSchema = z.array(z.object({
  id, staff_id: id, effective_from: z.string(), lines: z.array(deductionLine), reason: z.string(), saved_by: text,
  status: z.enum(["WAITING", "REJECTED", "IN_FORCE", "UPCOMING", "PAST"]), can_decide: z.boolean(),
}));
export type DeductionSet = z.infer<typeof deductionsSchema>[number];

export const contractorSchema = z.object({
  contractor_id: id, version: z.number().int(), name: z.string(), outside_us: z.boolean(), active: z.boolean(), entity_type: z.string(),
  tax_form: text, tax_form_on: text, tin_status: z.string(), gave_ssn: z.boolean(), backup_withholding: z.boolean(),
  services_outside_us_confirmed_on: text,
  tax_id: z.object({ kind: z.enum(["SSN", "EIN"]), last_four: z.string().regex(/^\d{4}$/) }).nullish(), first_work_date: text, new_hire_reported: z.boolean(), address: address.nullable(), pending_this_year_cents: z.number().int().optional(), paid_this_year_cents: z.number().int().optional(),
});
export type Contractor = z.infer<typeof contractorSchema>;
export const contractorsSchema = z.array(contractorSchema);

// ---------- Denver, registrations, and who can approve ----------
const denverAnswer = { covered: z.boolean().nullable(), effective_from: text, form_on: text };
export const denverOtherSchema = z.array(z.object({ staff_id: id, ...denverAnswer, upcoming: z.object(denverAnswer).nullable() }));
export type DenverOther = z.infer<typeof denverOtherSchema>[number];
export const registrationsSchema = z.array(z.object({ item: z.string(), done_on: z.string(), note: text, recorded_by: text }));
export type Registration = z.infer<typeof registrationsSchema>[number];
export const secondPeopleSchema = z.array(z.object({ staff_id: id, name: text, acts_as: z.enum(["PAY_MANAGER", "ADMINISTRATOR"]) }));
export type SecondPerson = z.infer<typeof secondPeopleSchema>[number];
/** The line under "Waiting for a second person". The one who saved it is never named. */
export function approverLine(people: SecondPerson[], savedBy?: string | null) {
  const names = people.filter((p) => p.name && p.name !== savedBy).map((p) => (p.acts_as === "ADMINISTRATOR" ? `${p.name} (administrator)` : p.name!));
  if (!names.length) return "Nobody else can approve this yet. Make someone else a pay manager or an administrator.";
  return `${names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`} can approve it.`;
}

// ---------- Reading what a person typed ----------
const str = (v: FormDataEntryValue | string | null | undefined) => String(v ?? "").trim();

/** Dollars as typed to whole cents, without floating point. Null when blank. */
export function cents(typed: string): number | null {
  const value = str(typed).replace(/[$,\s]/g, "");
  if (!value) return null;
  const found = /^(\d{0,9})(?:\.(\d{1,2}))?$/.exec(value);
  if (!found || (!found[1] && !found[2])) throw new Error(`Write money as numbers, like 1200 or 12.50. "${typed}" is not one.`);
  return Number(found[1] || 0) * 100 + Number((found[2] ?? "").padEnd(2, "0"));
}
export const dollars = (value: number | null | undefined) => (value == null ? "" : (value / 100).toFixed(2));

/** A percent as printed on a rate notice to millionths: 1.53 is 15300. Null when blank. */
export function millionths(typed: string): number | null {
  const value = str(typed).replace(/%$/, "").trim();
  if (!value) return null;
  const found = /^(\d{0,2})(?:\.(\d{1,4}))?$/.exec(value);
  if (!found || (!found[1] && !found[2])) throw new Error(`Write the rate as a percent with up to 4 decimals. "${typed}" is not one.`);
  const result = Number(found[1] || 0) * 10_000 + Number((found[2] ?? "").padEnd(4, "0"));
  if (result > 200_000) throw new Error("A rate over 20% cannot be right. Check the notice.");
  return result;
}
export const percent = (value: number) => `${Number((value / 10_000).toFixed(4))}%`;

/** Whole numbers only. Null when blank. */
export function whole(typed: string): number | null {
  const value = str(typed);
  if (!value) return null;
  if (!/^\d{1,9}$/.test(value)) throw new Error(`Write a whole number. "${typed}" is not one.`);
  return Number(value);
}

export const todayInDenver = (now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
export const longDay = (day: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

type Values = (name: string) => string;
const need = (value: string, message: string) => {
  if (!value) throw new Error(message);
  return value;
};

// ---------- Tax forms ----------
export function w4From(get: Values, older: boolean): W4Current | W4Legacy {
  const signedOn = need(get("w4_signed_on"), "Enter the date the W-4 was signed or received.");
  const exempt = get("exempt") === "on";
  if (older) {
    const allowances = whole(get("allowances"));
    if (allowances === null) throw new Error("Enter the number of allowances. Write 0 if the form says 0.");
    return {
      version: "2019_OR_EARLIER",
      maritalStatus: need(get("maritalStatus"), "Choose single or married.") as W4Legacy["maritalStatus"],
      allowances, extraCents: cents(get("extra")) ?? 0, exempt, signedOn,
    };
  }
  // On a W-4 an empty box means nothing to add, so blank is zero here. The Colorado form below is different.
  return {
    version: "2020_OR_LATER",
    filingStatus: need(get("filingStatus"), "Choose the filing status.") as W4Current["filingStatus"],
    step2Checkbox: get("step2") === "on",
    step3CreditsCents: cents(get("step3")) ?? 0,
    step4aOtherIncomeCents: cents(get("step4a")) ?? 0,
    step4bDeductionsCents: cents(get("step4b")) ?? 0,
    step4cExtraCents: cents(get("step4c")) ?? 0,
    exempt, signedOn,
  };
}

/** Colorado DR 0004. A blank line 2 and a written 0 are different answers, so the person must say which. */
export function dr0004From(get: Values): Dr0004 {
  const formYear = whole(get("formYear"));
  if (formYear === null) throw new Error("Choose the year printed on the Colorado form.");
  const choice = need(get("line2"), "Say whether line 2 was left blank or has a number.");
  const blank = choice === "BLANK";
  const allowance = blank ? null : cents(get("allowance"));
  if (!blank && allowance === null) throw new Error("Enter the number written on line 2. Write 0 if they wrote 0.");
  return {
    formYear,
    annualAllowanceCents: allowance,
    line2Blank: blank,
    taxCreditAllowanceCents: formYear >= 2027 ? (cents(get("credit")) ?? 0) : 0,
    extraCents: cents(get("coExtra")) ?? 0,
  };
}

export function taxSave(get: Values, kind: "W4" | "BOTH" | "DR0004", older: boolean) {
  const effective_on = need(get("effective_on"), "Choose the date these forms take effect.");
  return {
    effective_on,
    ...(kind !== "DR0004" ? { w4: w4From(get, older) } : {}),
    ...(kind !== "W4" ? { dr0004: dr0004From(get), ...(get("dr_signed_on") ? { dr0004_signed_on: get("dr_signed_on") } : {}) } : {}),
  };
}

/**
 * A person's own W-4 and Colorado form. No start date: the database picks the first
 * one that leaves finished payrolls alone. `exemptFrom` is what is on file now; an
 * exemption a pay manager entered is carried through unchanged.
 */
export function ownTaxSave(get: Values, kind: "W4" | "BOTH" | "DR0004" | "NONE", exemptFrom: string[], today: string) {
  const signed: Values = (name) => (name === "w4_signed_on" && !get(name) ? today : get(name));
  const co = get("co_exempt") === "on";
  return {
    ...(kind === "W4" || kind === "BOTH" ? { w4: w4From(signed, false) } : {}),
    ...(kind === "DR0004" || kind === "BOTH" ? { dr0004: dr0004From(get), ...(get("dr_signed_on") ? { dr0004_signed_on: get("dr_signed_on") } : {}) } : {}),
    ...(co !== exemptFrom.includes("CO_SIT") ? { exempt_from: [...(exemptFrom.includes("FIT") ? ["FIT"] : []), ...(co ? ["CO_SIT"] : [])] } : {}),
  };
}

// ---------- Regular deductions ----------
export const deductionKinds: Record<DeductionLine["kind"], string> = {
  RETIREMENT_PRETAX: "Retirement, before tax",
  HEALTH_PRETAX: "Health plan, before tax",
  GARNISHMENT: "Garnishment (court or agency order)",
  OTHER_POSTTAX: "Other, after tax",
};
/** Which taxes a before-tax deduction lowers, in the words of the plan papers. The clinic ticks them; nothing is assumed. */
export const lowerGroups: { key: string; label: string; codes: TaxCode[] }[] = [
  { key: "FIT", label: "Federal income tax", codes: ["FIT"] },
  { key: "CO", label: "Colorado income tax", codes: ["CO_SIT"] },
  { key: "FICA", label: "Social Security and Medicare", codes: ["SS_EE", "SS_ER", "MED_EE", "MED_ER", "ADDL_MED"] },
  { key: "UI", label: "Unemployment (federal and state)", codes: ["FUTA", "CO_SUI_BASE", "CO_SUI_SUPPORT", "CO_SUI_SOLVENCY"] },
  { key: "FAMLI", label: "Colorado family leave", codes: ["CO_FAMLI_EE", "CO_FAMLI_ER"] },
];
export const isPretax = (kind: string) => kind === "RETIREMENT_PRETAX" || kind === "HEALTH_PRETAX";

export interface DeductionDraft {
  kind: DeductionLine["kind"];
  label: string;
  amount: string;
  lowers: string[];
  payeeRef: string;
  /** For a garnishment: "PERCENT" or "NONE", as the order reads. */
  limit?: string;
  percent?: string;
}
export function deductionLines(drafts: DeductionDraft[]): DeductionLine[] {
  return drafts.map((d) => {
    const label = need(d.label.trim(), "Give each deduction a short name.");
    const amount = cents(d.amount);
    if (!amount) throw new Error(`Enter how much ${label} takes from each paycheck.`);
    const lowers = isPretax(d.kind) ? lowerGroups.filter((g) => d.lowers.includes(g.key)).flatMap((g) => g.codes) : [];
    if (isPretax(d.kind) && !lowers.length) throw new Error(`Tick the taxes ${label} lowers. The plan papers say which.`);
    const line: DeductionLine = { kind: d.kind, label, cents: amount, lowers };
    if (d.kind === "GARNISHMENT") {
      const ref = d.payeeRef.trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(ref) || /^[0-9-]{5,}$/.test(ref)) throw new Error("Give a short code for who receives the garnishment: letters and dashes, no spaces or account numbers.");
      line.payeeRef = ref;
      if (d.limit === "NONE") line.noPercentageLimit = true;
      else {
        const percent = Number((d.percent ?? "").replace("%", "").trim());
        if (d.limit !== "PERCENT" || !(percent > 0 && percent <= 100)) throw new Error("Answer whether the order limits each paycheck. If it does, enter the percentage written on the order.");
        line.maxDisposableBasisPoints = Math.round(percent * 100);
      }
    }
    return line;
  });
}

// ---------- Splitting pay between accounts ----------
export interface SplitDraft {
  account_id: string;
  use: "" | "REMAINDER" | "FIXED" | "PERCENT";
  amount: string;
}
/** The parts to save. Exactly one account takes the rest. */
export function splitParts(drafts: SplitDraft[]) {
  const used = drafts.filter((d) => d.use);
  if (used.filter((d) => d.use === "REMAINDER").length !== 1) throw new Error("Choose exactly one account to get the rest of the pay.");
  if (used.length < 2) throw new Error("A split needs at least two accounts.");
  let total = 0;
  const parts = used.map((d) => {
    if (d.use === "REMAINDER") return { account_id: d.account_id, rule: { kind: "REMAINDER" as const } };
    if (d.use === "FIXED") {
      const amount = cents(d.amount);
      if (!amount) throw new Error("Enter the dollar amount for each part.");
      return { account_id: d.account_id, rule: { kind: "FIXED" as const, cents: amount } };
    }
    // Percent to basis points: 12.5% is 1250.
    const points = cents(d.amount);
    if (!points || points >= 10_000) throw new Error("A percent is more than 0 and less than 100.");
    total += points;
    return { account_id: d.account_id, rule: { kind: "PERCENT" as const, basisPoints: points } };
  });
  if (total > 10_000) throw new Error("The percents add up to more than 100.");
  return parts;
}

// ---------- Agencies ----------
export const agencyNames: Record<Agency, string> = {
  IRS_941: "IRS: income tax, Social Security and Medicare (Form 941)",
  IRS_940: "IRS: federal unemployment (Form 940)",
  IRS_945: "IRS: tax held back from contractors (Form 945)",
  CO_DOR: "Colorado Department of Revenue: state income tax",
  CO_UI: "Colorado unemployment insurance",
  CO_FAMLI: "Colorado family leave",
  DENVER_OPT: "Denver occupational tax",
};
export const neededAgencies = (denver: boolean): Agency[] => ["IRS_941", "IRS_940", "CO_DOR", "CO_UI", "CO_FAMLI", ...(denver ? (["DENVER_OPT"] as const) : [])];

/** One source and one checked date cover every value typed on the same form. */
export function confirmed<T>(value: T, source: string, confirmedOn: string) {
  return { value, source: need(source.trim(), "Say where you got these details."), confirmedOn: confirmedOn || null };
}
export function siteConfig(agency: string, get: Values, keepExtra: unknown) {
  const c = <T,>(value: T) => confirmed(value, get("source"), get("confirmedOn"));
  const url = need(get("siteUrl"), "Enter the website address.");
  if (!url.startsWith("https://")) throw new Error("The website address must start with https://");
  const steps = get("steps").split("\n").map((s) => s.trim()).filter(Boolean);
  if (!steps.length) throw new Error("Write the payment steps, one per line.");
  return {
    agency,
    siteName: c(need(get("siteName"), "Enter the website's name.")),
    siteUrl: c(url),
    taxTypeLabel: c(need(get("taxTypeLabel"), "Enter the tax type as the website words it.")),
    periodLabelStyle: c(need(get("periodLabelStyle"), "Choose how the website names the period.")),
    steps: c(steps),
    extraFieldsToRecord: Array.isArray(keepExtra) ? keepExtra : [],
  };
}
export function achConfig(agency: string, get: Values) {
  const c = <T,>(value: T) => confirmed(value, get("achSource"), get("achConfirmedOn"));
  let layout: unknown;
  try {
    layout = JSON.parse(get("txpLayout"));
  } catch {
    layout = null;
  }
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) throw new Error("The payment record layout is not readable. Paste it exactly as your accountant gave it.");
  const routing = get("routingNumber");
  if (!/^\d{9}$/.test(routing)) throw new Error("The routing number is 9 digits.");
  return {
    agency,
    routingNumber: c(routing),
    accountNumber: c(need(get("accountNumber"), "Enter the agency's account number.")),
    accountType: c(need(get("accountType"), "Choose checking or savings.")),
    receivingName: c(need(get("receivingName"), "Enter the receiving name.")),
    companyEntryDescription: c(need(get("companyEntryDescription"), "Enter the entry description.")),
    taxTypeCode: c(need(get("taxTypeCode"), "Enter the tax type code.")),
    txpLayout: c(layout),
    identificationKey: c(need(get("identificationKey"), "Say which number identifies you.")),
  };
}

// ---------- Accounting accounts ----------
export interface AccountRow {
  roles: string[];
  suggested: string;
  type: Account["type"];
  note: string;
  name: string;
}
/** One row per account: roles the suggested chart sends to the same place share a box, unless the saved list split them. */
export function accountRows(saved: Record<string, Account> | null): AccountRow[] {
  const rows = new Map<string, AccountRow>();
  for (const s of SUGGESTED_CHART) {
    const name = saved?.[s.role]?.name ?? "";
    const key = `${s.name}\n${name}`;
    const row = rows.get(key);
    if (row) row.roles.push(s.role);
    else rows.set(key, { roles: [s.role], suggested: s.name, type: saved?.[s.role]?.type ?? s.type, note: s.note, name });
  }
  return [...rows.values()];
}
/** The whole mapping to save. Accounts already saved under other roles are kept; empty boxes are left out. */
export function mappingFrom(rows: AccountRow[], saved: Record<string, Account> | null): Record<string, Account> {
  const result: Record<string, Account> = { ...saved };
  for (const row of rows)
    for (const role of row.roles) {
      const name = row.name.trim();
      if (!name) delete result[role];
      else result[role] = { name, id: saved?.[role]?.name === name ? saved[role].id : null, type: row.type };
    }
  if (!Object.keys(result).length) throw new Error("Enter at least one account name.");
  return result;
}

// ---------- Contractors ----------
export const entityTypes: Record<string, string> = {
  INDIVIDUAL: "Individual or sole proprietor", LLC_C: "LLC taxed as a C corporation", LLC_S: "LLC taxed as an S corporation", LLC_PARTNERSHIP: "LLC taxed as a partnership",
  C_CORPORATION: "C corporation", S_CORPORATION: "S corporation", PARTNERSHIP: "Partnership", TRUST_OR_ESTATE: "Trust or estate", FOREIGN_COMPANY: "Company outside the US", OTHER: "Other",
};
export const tinStatuses: Record<string, string> = {
  OK: "They gave it and nothing says it is wrong", MISSING: "Not given yet", IRS_SAYS_WRONG: "The IRS says it is wrong", IRS_SAYS_WITHHOLD: "The IRS told us to hold back tax",
};
export function contractorData(get: Values, keepGaveSsn: boolean) {
  const outside = get("outside_us") === "YES";
  if (!get("outside_us")) throw new Error("Say whether they work in the US or outside it.");
  const taxForm = get("tax_form") || null;
  const formOn = get("tax_form_on") || null;
  if ((taxForm === null) !== (formOn === null)) throw new Error("Enter both the form on file and its date, or neither.");
  const street = [get("street"), get("city"), get("state"), get("zip")];
  if (street.some(Boolean) && !street.every(Boolean)) throw new Error("Fill in the whole address, or leave it all blank.");
  return {
    name: need(get("name"), "Enter the contractor's name."),
    outside_us: outside,
    active: get("active") === "on",
    entity_type: need(get("entity_type"), "Choose the kind of business."),
    tax_form: taxForm,
    tax_form_on: formOn,
    tin_status: outside ? "NOT_NEEDED" : need(get("tin_status"), "Say where their taxpayer number stands."),
    gave_ssn: outside ? false : keepGaveSsn,
    services_outside_us_confirmed_on: outside ? get("confirmed_outside") || null : null,
    first_work_date: get("first_work_date") || null,
    new_hire_reported: get("new_hire_reported") === "on",
    address: street.every(Boolean) ? { deliveryAddress: street[0], city: street[1], state: street[2].toUpperCase(), zip: street[3] } : null,
  };
}

// ---------- The setup checklist ----------
export type RowState = "DONE" | "NEEDS_SETUP" | "WAITING" | "CHECK";
export const stateLabel: Record<RowState, string> = { DONE: "Done", NEEDS_SETUP: "Needs setup", WAITING: "Waiting for a second person", CHECK: "Check this" };
export interface ChecklistRow {
  step: string;
  title: string;
  state: RowState;
  detail: string;
}
export interface ChecklistInput {
  clinic: { legalName: string; address: Address } | null;
  filing: Filing;
  employer: Employer;
  payment: PaymentSetup;
  safety: z.infer<typeof safetySchema>;
  mappingVersion: number;
  /** Active staff with something missing, by the same rule as the People page. */
  peopleNotReady: number;
  waiting: number;
}
export function filingMatchesClinic(filing: Filing, clinic: ChecklistInput["clinic"]) {
  const e = filing.employer;
  return !!e && !!clinic && e.legal_name === clinic.legalName && (["deliveryAddress", "city", "state", "zip"] as const).every((k) => e.address[k] === clinic.address[k]);
}
/** What one person still needs before they can be paid. Used by the checklist and the People page. */
export function personMissing(
  info: { first_name?: string | null; last_name?: string | null; address?: unknown; staff_group?: string | null },
  hasW4: boolean,
  hasSsn: boolean,
  deductions: DeductionReadiness["code"],
): string[] {
  return [
    (!info.first_name || !info.last_name || !info.address || !info.staff_group) && "name, address or group",
    !hasW4 && "W-4",
    !hasSsn && "Social Security number",
    deductions === "DEDUCTIONS_MISSING" && "regular deductions",
  ].filter((v): v is string => !!v);
}
/** How many active staff are not ready. */
export function peopleNotReady(
  people: (Parameters<typeof personMissing>[0] & { staff_id: string })[],
  taxes: { staff_id: string; profile?: unknown }[],
  numbers: { staff_id: string; field: string; erased?: unknown }[],
  deductions: SavedDeductionSet[],
  payday: string | null,
): number {
  return people.filter((p) => {
    // A change still waiting is not ready either, though nothing is missing.
    const { code } = deductionReadiness({ staffId: p.staff_id, name: "" }, payday, deductions);
    return !!code || personMissing(p, !!taxes.find((t) => t.staff_id === p.staff_id)?.profile, numbers.some((n) => n.staff_id === p.staff_id && n.field === "SSN" && !n.erased), code).length > 0;
  }).length;
}
export function checklist(i: ChecklistInput): ChecklistRow[] {
  const needs = missingOn(i.employer as unknown as Parameters<typeof missingOn>[0], rulesDate());
  const has = (...codes: string[]) => !codes.some((c) => needs.includes(c));
  const s = i.employer.settings;
  // A change that waits does not count; the version in use before it still does.
  const usable = (g: PaymentSetup["agencies"][number]) => !g.status || g.status === "IN_USE" || !!g.in_use;
  const missingAgencies = neededAgencies(!!s?.denver_opt_enabled).filter((a) => !i.payment.agencies.some((g) => g.agency === a && usable(g)));
  const sui = i.employer.co_sui_today;
  const row = (step: string, title: string, done: boolean, todo: string, ok = "Saved."): ChecklistRow => ({ step, title, state: done ? "DONE" : "NEEDS_SETUP", detail: done ? ok : todo });
  return [
    row("employer", "Employer name, address and filing contact", filingMatchesClinic(i.filing, i.clinic),
      !i.clinic?.legalName ? "Enter the legal name in Clinic settings first." : i.filing.employer ? "Clinic settings changed. Save these again." : "Say who the tax offices should contact."),
    row("accounts", "Federal employer number and state account numbers", !!s && has("EIN", "CO_WITHHOLDING_ACCOUNT", "CO_UI_ACCOUNT", "CO_FAMLI_ACCOUNT")
      && ([["CO_WITHHOLDING", s.co_withholding_account], ["CO_UI", s.co_ui_account], ["CO_FAMLI", s.co_famli_account]] as const).every(([agency, saved]) => !saved || cleanStateAccount(agency, saved).ok), "Copy them from the letters each office sent."),
    row("choices", "Tax choices", !!s && has("FEDERAL_DEPOSIT_SCHEDULE", "PAY_PERIODS_PER_YEAR", "FAMLI_EMPLOYER_SHARE", "CO_WITHHOLDING_FREQUENCY", "DENVER_OPT", "DENVER_OPT_FREQUENCY"), "How often you pay and file."),
    row("rates", "Colorado unemployment rates", !!(sui.base && sui.support && sui.solvency), "Enter the three rates from the state's rate notice."),
    i.payment.agencies.some((g) => g.status === "WAITING")
      ? { step: "agencies", title: "How each tax office is paid", state: "WAITING", detail: "A change is waiting." }
      : row("agencies", "How each tax office is paid", !missingAgencies.length, `${missingAgencies.length} still to set up.`),
    i.payment.status === "WAITING" || i.safety.pending
      ? { step: "safety", title: "Bank account wait and payment limits", state: "WAITING", detail: "A change is waiting." }
      : row("safety", "Bank account wait and payment limits", !i.safety.needs_setup.length && !i.payment.needs_setup.length, "Choose the wait for changed bank accounts and the payment limits."),
    row("books", "Accounting accounts", i.mappingVersion > 0, "Say which account each amount goes to."),
    i.waiting
      ? { step: "people", title: "Each person's payroll details", state: "WAITING", detail: `${i.waiting} bank or deduction change${i.waiting === 1 ? "" : "s"} waiting.` }
      : row("people", "Each person's payroll details", !i.peopleNotReady,
          `${i.peopleNotReady} ${i.peopleNotReady === 1 ? "person still needs" : "people still need"} a name, address, W-4, Social Security number or regular deductions.`, "Everyone's details are in."),
    { step: "registrations", title: "Registrations that take weeks", state: "CHECK", detail: "Some arrive by mail. Start early." },
  ];
}
