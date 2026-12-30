// Form 1099-NEC: who needs one, and the data rows for the IRS portal.
// Payments come in as the shared contract's ContractorPayment.

import type { Cents, ContractorPayment, IsoDate } from "../contract.ts";
import { yearOf } from "../schedule/dates.ts";
import { check, money, plainAmount, unsentCheck } from "./stubMath.ts";
import type { Check } from "./stubMath.ts";
import { necRulesFor } from "./tables.ts";

/** Facts about a contractor that decide whether a form is needed. No names or tax IDs. */
export interface ContractorStatus {
  contractorId: string;
  /** False for payees that do not get a 1099-NEC, such as most corporations. */
  reportable: boolean;
  reasonNotReportable?: string;
}

export interface Nec1099Input {
  /** The payday (`paidOn`) decides the year. `sentOn` null: approved but not sent, so it is left out and fails a check. Left out: not known, and counted. */
  payments: (ContractorPayment & { sentOn?: IsoDate | null })[];
  contractors: ContractorStatus[];
  year: number;
}

export interface Nec1099Row {
  contractorId: string;
  box1NonemployeeCompensationCents: Cents;
  box4FederalIncomeTaxWithheldCents: Cents;
  formRequired: boolean;
  reason: string;
}

export interface Nec1099List {
  year: number;
  thresholdCents: Cents;
  rows: Nec1099Row[];
  formsRequired: number;
  totalBox1Cents: Cents;
  totalBox4Cents: Cents;
  checks: Check[];
  notes: string[];
}

export function nec1099List(input: Nec1099Input): Nec1099List {
  const rules = necRulesFor(input.year);
  const status = new Map(input.contractors.map((c) => [c.contractorId, c]));
  const sums = new Map<string, { box1: Cents; box4: Cents; card: Cents }>();
  const unsent: { who: string; payday: IsoDate }[] = [];
  for (const p of input.payments) {
    if (yearOf(p.paidOn) !== input.year) continue;
    if (p.sentOn === null) {
      // The card company reports a card payment, so only tax held back from one matters here.
      if (p.method !== "CARD_OR_PAYMENT_APP" || p.backupWithholdingCents > 0) unsent.push({ who: p.contractorId, payday: p.paidOn });
      continue;
    }
    for (const v of [p.reportableCents, p.backupWithholdingCents]) {
      if (!Number.isInteger(v) || v < 0) throw new Error(`Payment to ${p.contractorId} on ${p.paidOn} must be whole cents, zero or more.`);
    }
    const s = sums.get(p.contractorId) ?? { box1: 0, box4: 0, card: 0 };
    // Box 1 is the payment for services, before any backup withholding.
    if (p.method === "CARD_OR_PAYMENT_APP") s.card += p.reportableCents;
    else s.box1 += p.reportableCents;
    // Box 4 is the backup withholding taken (code BACKUP_WH, Form 945).
    s.box4 += p.backupWithholdingCents;
    sums.set(p.contractorId, s);
  }

  const unknown: string[] = [];
  const rows: Nec1099Row[] = [...sums.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([contractorId, s]) => {
    const st = status.get(contractorId);
    if (!st) unknown.push(contractorId);
    let formRequired: boolean;
    let reason: string;
    if (s.box4 > 0) {
      formRequired = true;
      reason = "Federal tax was withheld, so a form is needed whatever the amount.";
    } else if (st && !st.reportable) {
      formRequired = false;
      reason = st.reasonNotReportable ?? "Marked as not reportable.";
    } else if (s.box1 >= rules.reportAtLeastCents) {
      formRequired = true;
      reason = `Paid ${money(s.box1)}, which is at least ${money(rules.reportAtLeastCents)}.`;
    } else {
      formRequired = false;
      reason = `Paid ${money(s.box1)}, which is under ${money(rules.reportAtLeastCents)}.`;
    }
    return {
      contractorId,
      box1NonemployeeCompensationCents: s.box1,
      box4FederalIncomeTaxWithheldCents: s.box4,
      formRequired, reason,
    };
  });

  const required = rows.filter((r) => r.formRequired);
  return {
    year: input.year,
    thresholdCents: rules.reportAtLeastCents,
    rows,
    formsRequired: required.length,
    totalBox1Cents: required.reduce((s, r) => s + r.box1NonemployeeCompensationCents, 0),
    totalBox4Cents: required.reduce((s, r) => s + r.box4FederalIncomeTaxWithheldCents, 0),
    checks: [
      check(
        unknown.length === 0,
        "Every paid contractor has a reportable or not-reportable status.",
        `No status on file for: ${unknown.join(", ")}. They are treated as reportable. Check their Form W-9.`,
      ),
      unsentCheck(unsent, false),
    ],
    notes: [
      `Source for the ${input.year} amount: ${rules.source}`,
      "Payments by credit card or payment app are left out; the card company reports those.",
      "Counting W-2s and 1099s together, 10 or more forms in a year means they must all be e-filed.",
    ],
  };
}

// ---------- IRS IRIS portal rows ----------

/** Name, tax ID and address arrive only when the rows are built. They are not stored here. */
export interface ContractorIdentity {
  contractorId: string;
  name: string;
  tin: string;
  tinType: "SSN" | "EIN";
  address1: string;
  address2?: string;
  city: string;
  state: string;
  zip: string;
}

/**
 * NOT CONFIRMED. The IRS gives the real CSV template only inside the IRIS
 * portal, per form and tax year. This is the one place that maps our data to
 * columns. Replace the names and order with the downloaded template's.
 */
export const IRIS_NEC_COLUMNS_NOT_CONFIRMED: { header: string; value: (r: Nec1099Row, c: ContractorIdentity) => string }[] = [
  { header: "Recipient TIN Type", value: (_r, c) => c.tinType },
  { header: "Recipient TIN", value: (_r, c) => c.tin },
  { header: "Recipient Name", value: (_r, c) => c.name },
  { header: "Address Line 1", value: (_r, c) => c.address1 },
  { header: "Address Line 2", value: (_r, c) => c.address2 ?? "" },
  { header: "City", value: (_r, c) => c.city },
  { header: "State", value: (_r, c) => c.state },
  { header: "ZIP", value: (_r, c) => c.zip },
  { header: "Box 1 Nonemployee compensation", value: (r) => plainAmount(r.box1NonemployeeCompensationCents) },
  { header: "Box 4 Federal income tax withheld", value: (r) => plainAmount(r.box4FederalIncomeTaxWithheldCents) },
];

export interface IrisNecRows {
  confirmed: false;
  headers: string[];
  rows: string[][];
  notes: string[];
}

export function irisNecRows(list: Nec1099List, identities: ContractorIdentity[]): IrisNecRows {
  const byId = new Map(identities.map((c) => [c.contractorId, c]));
  const rows = list.rows.filter((r) => r.formRequired).map((r) => {
    const c = byId.get(r.contractorId);
    if (!c) throw new Error(`No name and tax ID were given for contractor ${r.contractorId}.`);
    if (!/^\d{9}$/.test(c.tin)) throw new Error(`The tax ID for contractor ${r.contractorId} must be 9 digits with no dashes.`);
    return IRIS_NEC_COLUMNS_NOT_CONFIRMED.map((col) => col.value(r, c));
  });
  return {
    confirmed: false,
    headers: IRIS_NEC_COLUMNS_NOT_CONFIRMED.map((c) => c.header),
    rows,
    notes: [
      "Column names and order are not confirmed. Download the 1099-NEC template for the tax year inside the IRIS portal and match these columns to it before uploading.",
      "One form type and one tax year per file.",
    ],
  };
}
