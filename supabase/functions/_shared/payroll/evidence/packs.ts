// Evidence pack indexes. Pure: they return a manifest of items with content
// hashes. They do not create or store files.
//
// Data given here is hashed in canonical form after the SSN and bank number
// guard. Files that hold bank numbers (the payment file) are never passed in;
// only their hash is.

import type { Agency, Cents, IsoDate, Liability, Paystub, TaxCode, TaxDeposit } from "../contract.ts";
import { runOf } from "../accounting/journal.ts";
import { sumCents } from "../accounting/money.ts";
import { liabilityStatus, tieOut } from "../accounting/reconcile.ts";
import { payrollRegister, taxLiabilityReport } from "../accounting/reports.ts";
import type { JournalEntry } from "../accounting/types.ts";
import { canonicalJson, isSha256Hex, sha256Hex } from "./canonical.ts";
import { assertNoSensitive } from "./guard.ts";

export interface EvidenceItem {
  key: string;
  title: string;
  required: boolean;
  present: boolean;
  /** SHA-256 of the item's content. Null when the item is missing. */
  contentHash: string | null;
  /** A few plain facts about the item, for the reader. */
  facts: Record<string, string | number | boolean | null>;
}

export interface EvidenceManifest {
  kind: "PAY_RUN" | "QUARTER";
  subject: string;
  items: EvidenceItem[];
  /** Titles of required items that are not there yet. */
  missing: string[];
  complete: boolean;
  /** SHA-256 over the item list. Changes if any item changes. */
  manifestHash: string;
}

export interface Approval {
  step: string; // for example "prepared", "approved", "paid"
  actorId: string;
  actorRole: string;
  at: string;
}

export interface PaymentBatchRef {
  batchId: string;
  /** SHA-256 of the payment file, worked out where the file was made. */
  fileHash: string;
  count: number;
  totalCents: Cents;
}

export interface DepositConfirmation {
  depositId: string;
  agency: Agency;
  period: string;
  settlementDate: IsoDate;
  cents: Cents;
  confirmationNumber: string;
  /** SHA-256 of the saved receipt, if there is one. */
  receiptHash: string | null;
}

/** Hash of plain data, after the guard. */
export async function contentHash(data: unknown): Promise<string> {
  assertNoSensitive(data);
  return sha256Hex(canonicalJson(data));
}

async function dataItem(
  key: string,
  title: string,
  required: boolean,
  data: unknown | null,
  facts: EvidenceItem["facts"] = {},
): Promise<EvidenceItem> {
  const present = data !== null;
  return { key, title, required, present, contentHash: present ? await contentHash(data) : null, facts };
}

function fileItem(key: string, title: string, required: boolean, hash: string | null, facts: EvidenceItem["facts"] = {}): EvidenceItem {
  if (hash !== null && !isSha256Hex(hash)) throw new Error(`${title}: the file hash is not a SHA-256 hash.`);
  return { key, title, required, present: hash !== null, contentHash: hash, facts };
}

async function manifest(kind: EvidenceManifest["kind"], subject: string, items: EvidenceItem[]): Promise<EvidenceManifest> {
  const missing = items.filter((item) => item.required && !item.present).map((item) => item.title);
  return { kind, subject, items, missing, complete: missing.length === 0, manifestHash: await contentHash({ kind, subject, items }) };
}

export interface PayRunEvidenceInput {
  stubs: Paystub[];
  liabilities: Liability[];
  approvals: Approval[];
  /** Null when the run is paid by hand and there is no payment file. */
  paymentBatch: PaymentBatchRef | null;
  paymentBatchRequired?: boolean;
  /** The posted pay-run journal. Null until it is made. */
  journal: JournalEntry | null;
  /** One per deposit that pays this run's taxes. Often arrives after payday. */
  depositConfirmations: DepositConfirmation[];
  /** SHA-256 of each stored paystub document, if kept. */
  paystubHashes?: { stubId: string; hash: string }[];
}

/** The evidence index for one pay run. */
export async function payRunEvidenceIndex(input: PayRunEvidenceInput): Promise<EvidenceManifest> {
  const run = runOf(input.stubs);
  const register = payrollRegister(input.stubs);
  const agencies = [...new Set(input.liabilities.map((item) => item.agency))].sort();
  const confirmedAgencies = new Set(input.depositConfirmations.map((item) => item.agency));
  const unconfirmed = agencies.filter((agency) => !confirmedAgencies.has(agency));
  const approved = input.approvals.some((item) => item.step.toLowerCase() === "approved");
  const journalTieOut = input.journal ? tieOut(input.stubs, input.journal, input.liabilities) : null;

  const items: EvidenceItem[] = [
    await dataItem("register", "Payroll register", true, register, {
      paychecks: input.stubs.length,
      grossCents: register.totals.grossCents,
      netCents: register.totals.netCents,
    }),
    await dataItem("tax_liability", "Tax owed by agency", true, input.liabilities, {
      agencies: agencies.length,
      totalCents: sumCents(input.liabilities.map((item) => item.cents)),
    }),
    await dataItem("approvals", "Approvals: who and when", true, approved ? input.approvals : null, {
      steps: input.approvals.length,
      approvedBy: input.approvals.find((item) => item.step.toLowerCase() === "approved")?.actorId ?? null,
      approvedAt: input.approvals.find((item) => item.step.toLowerCase() === "approved")?.at ?? null,
    }),
    fileItem("payment_batch", "Payment file", input.paymentBatchRequired ?? true, input.paymentBatch?.fileHash ?? null, {
      batchId: input.paymentBatch?.batchId ?? null,
      count: input.paymentBatch?.count ?? null,
      totalCents: input.paymentBatch?.totalCents ?? null,
      matchesNetPay: input.paymentBatch ? input.paymentBatch.totalCents === register.totals.netCents : null,
    }),
    await dataItem("journal", "Journal entry", true, input.journal, {
      docNumber: input.journal?.docNumber ?? null,
      tiesToRegister: journalTieOut ? journalTieOut.ok : null,
    }),
    await dataItem(
      "deposit_confirmations",
      "Tax deposit confirmations",
      true,
      agencies.length > 0 && unconfirmed.length === 0 ? input.depositConfirmations : agencies.length === 0 ? [] : null,
      { confirmed: input.depositConfirmations.length, waitingOn: unconfirmed.join(", ") || null },
    ),
  ];
  if (input.paystubHashes) {
    items.push(await dataItem("paystubs", "Paystub documents", false, input.paystubHashes, { count: input.paystubHashes.length }));
  }
  return manifest("PAY_RUN", `${run.runId} (payday ${run.payday})`, items);
}

/** A figure that should agree across the register and the filed forms. */
export type WageMeasure =
  | "GROSS_WAGES"
  | "FEDERAL_TAXABLE_WAGES"
  | "FEDERAL_INCOME_TAX_WITHHELD"
  | "SOCIAL_SECURITY_WAGES"
  | "MEDICARE_WAGES"
  | "FUTA_TAXABLE_WAGES"
  | "STATE_TAXABLE_WAGES"
  | "STATE_INCOME_TAX_WITHHELD"
  | "STATE_UNEMPLOYMENT_WAGES"
  | "FAMILY_LEAVE_WAGES";

const WAGES_FROM: [WageMeasure, TaxCode][] = [
  ["FEDERAL_TAXABLE_WAGES", "FIT"],
  ["SOCIAL_SECURITY_WAGES", "SS_EE"],
  ["MEDICARE_WAGES", "MED_EE"],
  ["FUTA_TAXABLE_WAGES", "FUTA"],
  ["STATE_TAXABLE_WAGES", "CO_SIT"],
  // The three unemployment parts are figured on the same wages; the base line carries them.
  ["STATE_UNEMPLOYMENT_WAGES", "CO_SUI_BASE"],
  ["FAMILY_LEAVE_WAGES", "CO_FAMLI_EE"],
];

/** Wage figures from the paychecks themselves. */
export function registerWageFigures(stubs: Paystub[]): Record<WageMeasure, Cents> {
  const lines = stubs.flatMap((stub) => [...stub.employeeTaxes, ...stub.employerTaxes]);
  const of = (code: TaxCode, field: "taxableWagesCents" | "cents") =>
    sumCents(lines.filter((line) => line.code === code).map((line) => line[field]));
  const figures = { GROSS_WAGES: sumCents(stubs.map((stub) => stub.grossCents)) } as Record<WageMeasure, Cents>;
  for (const [measure, code] of WAGES_FROM) figures[measure] = of(code, "taxableWagesCents");
  figures.FEDERAL_INCOME_TAX_WITHHELD = of("FIT", "cents");
  figures.STATE_INCOME_TAX_WITHHELD = of("CO_SIT", "cents");
  return figures;
}

/** The figures as they appear on one filed form. Only the ones that form reports. */
export interface FiledFigures {
  form: string; // for example "Federal quarterly return" or "Year-end wage statements"
  figures: Partial<Record<WageMeasure, Cents>>;
}

export interface WageTieOutRow {
  measure: WageMeasure;
  registerCents: Cents;
  forms: { form: string; cents: Cents; differenceCents: Cents }[];
  /** A person's note on why a difference is expected. Null when there is none. */
  explanation: string | null;
  ok: boolean;
}

export interface WageTieOut {
  rows: WageTieOutRow[];
  ok: boolean;
}

/**
 * Compares wage figures from the paychecks with federal, state and year-end
 * forms. A row passes when every form agrees to the cent or a person has
 * written why it differs.
 */
export function wageTieOut(stubs: Paystub[], filed: FiledFigures[], explanations: Partial<Record<WageMeasure, string>> = {}): WageTieOut {
  const register = registerWageFigures(stubs);
  const rows: WageTieOutRow[] = [];
  for (const measure of Object.keys(register) as WageMeasure[]) {
    const forms = filed
      .filter((item) => item.figures[measure] !== undefined)
      .map((item) => ({ form: item.form, cents: item.figures[measure]!, differenceCents: item.figures[measure]! - register[measure] }));
    if (forms.length === 0) continue;
    const explanation = explanations[measure]?.trim() || null;
    rows.push({
      measure,
      registerCents: register[measure],
      forms,
      explanation,
      ok: forms.every((item) => item.differenceCents === 0) || explanation !== null,
    });
  }
  return { rows, ok: rows.every((row) => row.ok) };
}

export interface FiledReturn {
  form: string;
  period: string;
  filedAt: string;
  /** SHA-256 of the return as filed. */
  fileHash: string;
  confirmationNumber: string | null;
  /** SHA-256 of the agency's acknowledgment, if saved. */
  acknowledgmentHash: string | null;
}

export interface QuarterEvidenceInput {
  quarter: string; // "2027-Q1"
  /** The pay-run manifests for every run paid in the quarter. */
  runManifests: EvidenceManifest[];
  stubs: Paystub[];
  liabilities: Liability[];
  deposits: TaxDeposit[];
  journals: JournalEntry[];
  /** Forms that must be filed for this quarter. Configuration. */
  requiredForms: string[];
  filedReturns: FiledReturn[];
  filedFigures: FiledFigures[];
  explanations?: Partial<Record<WageMeasure, string>>;
}

/** The evidence index for one quarter: the runs rolled up, returns, and the wage tie-out. */
export async function quarterEvidenceIndex(input: QuarterEvidenceInput): Promise<EvidenceManifest> {
  const register = payrollRegister(input.stubs);
  const liability = taxLiabilityReport(input.liabilities, input.deposits, "QUARTER");
  const status = liabilityStatus(input.liabilities, input.deposits, "QUARTER");
  const wages = wageTieOut(input.stubs, input.filedFigures, input.explanations ?? {});
  const incompleteRuns = input.runManifests.filter((item) => !item.complete).length;
  const journalHashes: { docNumber: string; hash: string }[] = [];
  for (const entry of input.journals) journalHashes.push({ docNumber: entry.docNumber, hash: await contentHash(entry) });

  const items: EvidenceItem[] = [
    await dataItem(
      "runs",
      "Pay run evidence",
      true,
      input.runManifests.length > 0 && incompleteRuns === 0
        ? input.runManifests.map((item) => ({ subject: item.subject, manifestHash: item.manifestHash }))
        : null,
      { runs: input.runManifests.length, incompleteRuns },
    ),
    await dataItem("register", "Quarterly payroll register", true, register, {
      paychecks: input.stubs.length,
      grossCents: register.totals.grossCents,
      netCents: register.totals.netCents,
    }),
    await dataItem("tax_liability", "Tax owed and deposited", true, liability, {
      accruedCents: liability.accruedCents,
      depositedCents: liability.depositedCents,
      outstandingCents: liability.outstandingCents,
      agenciesNotSettled: status.filter((row) => row.outstandingCents !== 0).length,
    }),
    await dataItem(
      "journals",
      "Journal entries",
      true,
      journalHashes.length > 0 ? journalHashes : null,
      { entries: input.journals.length },
    ),
  ];
  for (const form of input.requiredForms) {
    const filed = input.filedReturns.find((item) => item.form === form && item.period === input.quarter) ?? null;
    if (filed) assertNoSensitive(filed);
    items.push(
      fileItem(`return:${form}`, `Filed return: ${form}`, true, filed?.fileHash ?? null, {
        filedAt: filed?.filedAt ?? null,
        confirmationNumber: filed?.confirmationNumber ?? null,
        acknowledgmentHash: filed?.acknowledgmentHash ?? null,
      }),
    );
  }
  items.push(
    await dataItem("wage_tie_out", "Wage tie-out across forms", true, wages.rows.length > 0 ? wages : null, {
      figuresCompared: wages.rows.length,
      allAgree: wages.rows.length > 0 ? wages.ok : null,
      differences: wages.rows.filter((row) => row.forms.some((item) => item.differenceCents !== 0)).length,
    }),
  );
  return manifest("QUARTER", input.quarter, items);
}
