// "Pay on the agency site" instructions: the exact steps a person follows, and
// what to write down afterwards. Site names, addresses, menu wording and tax
// type labels all come from configuration with a source and confirmation date.
// Nothing here knows any agency's website.

import type { Agency, Cents, IsoDate } from "../contract.ts";
import { AGENCY_NAMES } from "./batch.ts";
import type { ConfirmationRule } from "./txp.ts";
import type { Confirmed, PaymentItem, PaymentProblem } from "./types.ts";
import { formatCents, formatLongDate, isIsoDate } from "./util.ts";

export type PeriodLabelStyle = "QUARTER" | "MONTH" | "YEAR" | "PERIOD_END_DATE";

export interface AgencySiteConfig {
  agency: Agency;
  siteName: Confirmed<string>;
  siteUrl: Confirmed<string>;
  /** What the person picks for the kind of tax, in the site's own words. */
  taxTypeLabel: Confirmed<string>;
  /** How the site asks for the period. */
  periodLabelStyle: Confirmed<PeriodLabelStyle>;
  /**
   * Steps in order, in plain words. Placeholders: {site} {taxType} {period}
   * {amount} {date} {dueDate} {fundingAccount}.
   */
  steps: Confirmed<string[]>;
  /** Extra things to write down afterwards, beyond confirmation number and date. */
  extraFieldsToRecord: { field: string; label: string; required: boolean }[];
}

export interface FieldToRecord {
  field: string;
  label: string;
  required: boolean;
}

export interface AgencySiteInstruction {
  idempotencyKey: string;
  agency: Agency;
  agencyName: string;
  siteName: string;
  siteUrl: string;
  taxTypeLabel: string;
  periodLabel: string;
  amountCents: Cents;
  amountText: string;
  /** The payment (settlement) date to choose on the site. */
  dateToChoose: IsoDate;
  dueDate: IsoDate;
  steps: string[];
  fieldsToRecord: FieldToRecord[];
  /** Where each configured value came from, for the audit trail. */
  sources: { item: string; source: string; confirmedOn: IsoDate }[];
}

export type AgencySiteResult =
  | { ok: true; instruction: AgencySiteInstruction }
  | { ok: false; problems: PaymentProblem[] };

const PLACEHOLDERS = ["site", "taxType", "period", "amount", "date", "dueDate", "fundingAccount"];

export function periodLabel(periodEnd: IsoDate, style: PeriodLabelStyle): string {
  const year = periodEnd.slice(0, 4);
  const month = Number(periodEnd.slice(5, 7));
  if (style === "YEAR") return year;
  if (style === "QUARTER") return `Quarter ${Math.ceil(month / 3)} of ${year}`;
  if (style === "MONTH") return formatLongDate(periodEnd).replace(/ \d+,/, "");
  return `period ending ${formatLongDate(periodEnd)}`;
}

/**
 * Builds the steps for one agency payment. `fundingAccountLast4` is the last
 * four digits of the clinic account the agency will draw from.
 */
export function buildAgencySiteInstruction(
  item: PaymentItem,
  config: AgencySiteConfig | undefined,
  fundingAccountLast4: string,
  rule: ConfirmationRule,
): AgencySiteResult {
  const key = item.idempotencyKey;
  const fail = (code: PaymentProblem["code"], message: string): PaymentProblem => ({ code, blocking: true, idempotencyKey: key, message });
  if (item.purpose !== "TAX" || !item.tax) return { ok: false, problems: [fail("INVALID_INPUT", `${item.payeeName} is not a tax payment.`)] };
  const agencyName = AGENCY_NAMES[item.tax.agency];
  if (item.method !== "AGENCY_SITE") return { ok: false, problems: [fail("INVALID_INPUT", `${agencyName}: this payment is not set to be paid on the agency site.`)] };
  if (!config || config.agency !== item.tax.agency) return { ok: false, problems: [fail("AGENCY_NOT_CONFIGURED", `${agencyName}: the payment site has not been set up.`)] };
  if (!/^\d{4}$/.test(fundingAccountLast4)) return { ok: false, problems: [fail("INVALID_INPUT", "Give only the last four digits of the clinic account.")] };

  const problems: PaymentProblem[] = [];
  const entries: [string, Confirmed<unknown> | undefined][] = [
    ["site name", config.siteName],
    ["site address", config.siteUrl],
    ["tax type wording", config.taxTypeLabel],
    ["period wording", config.periodLabelStyle],
    ["steps", config.steps],
  ];
  for (const [label, c] of entries) {
    const empty = !c || c.value === undefined || c.value === null || c.value === "" || (Array.isArray(c.value) && c.value.length === 0);
    if (empty) problems.push(fail("AGENCY_NOT_CONFIGURED", `${agencyName}: the ${label} is missing.`));
    else if (!c.source || !c.confirmedOn || !isIsoDate(c.confirmedOn) || c.confirmedOn > rule.today || c.confirmedOn < rule.confirmedOnOrAfter) {
      problems.push(fail("AGENCY_NOT_CONFIRMED", `${agencyName}: the ${label} has not been confirmed recently against the agency's site.`));
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  if (!/^https:\/\//.test(config.siteUrl.value)) return { ok: false, problems: [fail("INVALID_INPUT", `${agencyName}: the site address must start with https://.`)] };

  const period = periodLabel(item.tax.taxPeriodEnd, config.periodLabelStyle.value);
  const values: Record<string, string> = {
    site: config.siteName.value,
    taxType: config.taxTypeLabel.value,
    period,
    amount: formatCents(item.amountCents),
    date: formatLongDate(item.effectiveDate),
    dueDate: formatLongDate(item.tax.dueDate),
    fundingAccount: `account ending ${fundingAccountLast4}`,
  };
  const steps: string[] = [];
  for (const template of config.steps.value) {
    const unknown = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((name) => !PLACEHOLDERS.includes(name));
    if (unknown.length > 0) return { ok: false, problems: [fail("INVALID_INPUT", `${agencyName}: a step uses an unknown blank ({${unknown[0]}}).`)] };
    steps.push(template.replace(/\{(\w+)\}/g, (_, name: string) => values[name]));
  }
  const used = config.steps.value.join(" ");
  for (const needed of ["amount", "date", "period", "taxType"]) {
    if (!used.includes(`{${needed}}`)) return { ok: false, problems: [fail("INVALID_INPUT", `${agencyName}: the steps never mention the {${needed}}.`)] };
  }

  const confirmed = (label: string, c: Confirmed<unknown>) => ({ item: label, source: c.source, confirmedOn: c.confirmedOn as IsoDate });
  return {
    ok: true,
    instruction: {
      idempotencyKey: key,
      agency: item.tax.agency,
      agencyName,
      siteName: config.siteName.value,
      siteUrl: config.siteUrl.value,
      taxTypeLabel: config.taxTypeLabel.value,
      periodLabel: period,
      amountCents: item.amountCents,
      amountText: formatCents(item.amountCents),
      dateToChoose: item.effectiveDate,
      dueDate: item.tax.dueDate,
      steps,
      fieldsToRecord: [
        { field: "confirmationNumber", label: "Confirmation number shown by the site", required: true },
        { field: "submittedOn", label: "Date you submitted the payment", required: true },
        { field: "settlementDate", label: "Payment date you chose on the site", required: true },
        { field: "amountCents", label: "Amount shown on the confirmation", required: true },
        ...config.extraFieldsToRecord,
      ],
      sources: [
        confirmed("site name", config.siteName),
        confirmed("site address", config.siteUrl),
        confirmed("tax type wording", config.taxTypeLabel),
        confirmed("period wording", config.periodLabelStyle),
        confirmed("steps", config.steps),
      ],
    },
  };
}

export interface AgencyPaymentRecord {
  confirmationNumber: string;
  submittedOn: IsoDate;
  settlementDate: IsoDate;
  amountCents: Cents;
}

/** Checks what the person typed after paying. An empty list means it can be saved. */
export function checkAgencyPaymentRecord(instruction: AgencySiteInstruction, record: AgencyPaymentRecord): string[] {
  const errors: string[] = [];
  if (!record.confirmationNumber || record.confirmationNumber.trim().length < 4) errors.push("Enter the confirmation number from the site.");
  if (!isIsoDate(record.submittedOn)) errors.push("Enter the date you submitted the payment.");
  if (!isIsoDate(record.settlementDate)) errors.push("Enter the payment date you chose.");
  else if (record.settlementDate > instruction.dueDate) errors.push(`The payment date is after the due date (${instruction.dueDate}). Tell the practice manager today.`);
  else if (isIsoDate(record.submittedOn) && record.settlementDate < record.submittedOn) errors.push("The payment date cannot be before the day you submitted it.");
  if (record.amountCents !== instruction.amountCents) errors.push(`The amount should be ${instruction.amountText}. Check the confirmation.`);
  return errors;
}
