// TXP addenda text for tax payments sent as CCD+ credits. Each agency publishes
// its own TXP layout, so the layout is configuration: an ordered list of fields.
// Nothing here knows any agency's layout, codes or bank details.

import type { Agency, Cents, IsoDate, TaxCode } from "../contract.ts";
import type { AccountType, Confirmed, PaymentProblem } from "./types.ts";
import { isIsoDate } from "./util.ts";

export type TxpField =
  /** A taxpayer number looked up by key at generation time, for example "EIN". */
  | { kind: "TAXPAYER_ID"; key: string }
  | { kind: "TAX_TYPE_CODE" }
  /** YYMM01 writes the period's year and month with day 01. */
  | { kind: "PERIOD_END"; format: "YYMMDD" | "YYMM01" | "YYYYMMDD" }
  /** The whole payment in cents, no decimal point, no leading zeros. */
  | { kind: "AMOUNT_CENTS" }
  /** Expands to code*amount pairs, one per configured subcategory with an amount. */
  | { kind: "SUBCATEGORIES" }
  | { kind: "LITERAL"; value: string };

export interface TxpSubcategory {
  /** The agency's amount-type code. */
  code: string;
  /** The payroll tax lines that roll up into it. */
  taxCodes: TaxCode[];
}

export interface TxpLayout {
  fields: TxpField[];
  subcategories: TxpSubcategory[];
  /** The most code*amount pairs the agency allows in one addenda. */
  maxSubcategories: number;
}

/** Everything needed to send one agency an ACH credit. Every value carries its source and confirmation date. */
export interface AgencyAchConfig {
  agency: Agency;
  routingNumber: Confirmed<string>;
  accountNumber: Confirmed<string>;
  accountType: Confirmed<AccountType>;
  /** Receiving company name on the entry (22 characters at most). */
  receivingName: Confirmed<string>;
  /** Company entry description on the batch header (10 characters at most). */
  companyEntryDescription: Confirmed<string>;
  taxTypeCode: Confirmed<string>;
  txpLayout: Confirmed<TxpLayout>;
  /** Which taxpayer number goes in the entry's identification field. */
  identificationKey: Confirmed<string>;
}

export interface ConfirmationRule {
  today: IsoDate;
  /** Values confirmed before this date count as unconfirmed. */
  confirmedOnOrAfter: IsoDate;
}

const TXP_SAFE = /^[A-Z0-9 .-]+$/;

/** Lists every configured value that is missing, unsourced, unconfirmed or stale. */
export function checkAgencyAchConfig(config: AgencyAchConfig | undefined, agencyName: string, rule: ConfirmationRule): PaymentProblem[] {
  if (!config) {
    return [{ code: "AGENCY_NOT_CONFIGURED", blocking: true, idempotencyKey: null, message: `${agencyName}: bank payment details have not been set up.` }];
  }
  const problems: PaymentProblem[] = [];
  const entries: [string, Confirmed<unknown> | undefined][] = [
    ["routing number", config.routingNumber],
    ["account number", config.accountNumber],
    ["account type", config.accountType],
    ["receiving name", config.receivingName],
    ["entry description", config.companyEntryDescription],
    ["tax type code", config.taxTypeCode],
    ["addenda layout", config.txpLayout],
    ["identification number choice", config.identificationKey],
  ];
  for (const [label, c] of entries) {
    const missing = !c || c.value === undefined || c.value === null || c.value === "";
    const unconfirmed = !missing && (!c.source || !c.confirmedOn || !isIsoDate(c.confirmedOn) || c.confirmedOn > rule.today || c.confirmedOn < rule.confirmedOnOrAfter);
    if (missing) {
      problems.push({ code: "AGENCY_NOT_CONFIGURED", blocking: true, idempotencyKey: null, message: `${agencyName}: the ${label} is missing.` });
    } else if (unconfirmed) {
      problems.push({ code: "AGENCY_NOT_CONFIRMED", blocking: true, idempotencyKey: null, message: `${agencyName}: the ${label} has not been confirmed recently against the agency's own instructions.` });
    }
  }
  return problems;
}

export interface BuildTxpInput {
  layout: TxpLayout;
  taxTypeCode: string;
  taxpayerIds: Record<string, string>;
  taxPeriodEnd: IsoDate;
  amountCents: Cents;
  lines: { code: TaxCode; cents: Cents }[];
}

export type BuildTxpResult = { ok: true; text: string } | { ok: false; errors: string[] };

/**
 * Builds "TXP*field*field...\" (80 characters at most, before padding).
 * Refuses anything it would have to guess: unknown taxpayer keys, tax lines with
 * no subcategory, subcategories that do not add up to the payment.
 */
export function buildTxp(input: BuildTxpInput): BuildTxpResult {
  const errors: string[] = [];
  const parts: string[] = [];
  const { layout } = input;
  if (!layout.fields || layout.fields.length === 0) return { ok: false, errors: ["The addenda layout has no fields."] };
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) return { ok: false, errors: ["The tax payment must be more than zero."] };

  for (const field of layout.fields) {
    switch (field.kind) {
      case "TAXPAYER_ID": {
        const id = input.taxpayerIds[field.key];
        if (!id) errors.push(`The taxpayer number "${field.key}" was not supplied.`);
        else parts.push(id);
        break;
      }
      case "TAX_TYPE_CODE":
        parts.push(input.taxTypeCode);
        break;
      case "PERIOD_END": {
        const d = input.taxPeriodEnd;
        if (!isIsoDate(d)) errors.push("The tax period end date is not valid.");
        else if (field.format === "YYYYMMDD") parts.push(d.slice(0, 4) + d.slice(5, 7) + d.slice(8, 10));
        else if (field.format === "YYMMDD") parts.push(d.slice(2, 4) + d.slice(5, 7) + d.slice(8, 10));
        else parts.push(d.slice(2, 4) + d.slice(5, 7) + "01");
        break;
      }
      case "AMOUNT_CENTS":
        parts.push(String(input.amountCents));
        break;
      case "LITERAL":
        parts.push(field.value);
        break;
      case "SUBCATEGORIES": {
        const pairs: [string, Cents][] = [];
        const used = new Set<TaxCode>();
        for (const sub of layout.subcategories) {
          let cents = 0;
          for (const line of input.lines) {
            if (!sub.taxCodes.includes(line.code)) continue;
            if (used.has(line.code)) errors.push(`The tax line ${line.code} is in two subcategories.`);
            used.add(line.code);
            cents += line.cents;
          }
          if (cents > 0) pairs.push([sub.code, cents]);
        }
        for (const line of input.lines) {
          if (line.cents !== 0 && !used.has(line.code)) errors.push(`The tax line ${line.code} has no subcategory in the addenda layout.`);
        }
        if (pairs.reduce((a, p) => a + p[1], 0) !== input.amountCents) errors.push("The subcategory amounts do not add up to the payment.");
        if (pairs.length > layout.maxSubcategories) errors.push("There are more subcategories than one addenda record can carry.");
        for (const [code, cents] of pairs) parts.push(code, String(cents));
        break;
      }
      default:
        errors.push("The addenda layout has a field this version does not know.");
    }
  }
  for (const p of parts) {
    if (!TXP_SAFE.test(p)) {
      errors.push("An addenda field is empty or has a character that is not allowed.");
      break;
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  const text = `TXP*${parts.join("*")}\\`;
  if (text.length > 80) return { ok: false, errors: ["The addenda text is longer than 80 characters."] };
  return { ok: true, text };
}

/** For summaries: the addenda with every taxpayer number masked to its last four. */
export function maskTxp(text: string, taxpayerIds: Record<string, string>): string {
  let out = text;
  for (const id of Object.values(taxpayerIds)) {
    if (id) out = out.split(id).join("X".repeat(Math.max(id.length - 4, 0)) + (id.length > 4 ? id.slice(-4) : ""));
  }
  return out;
}
