// Nacha (ACH) file generator. Produces bytes for a person to upload to the
// bank; it sends nothing. PPD credits carry net pay with the entry description
// "PAYROLL"; tax payments are CCD credits with one TXP addenda record each.
//
// Record layouts follow the Nacha developer guide (file header, batch header,
// entry detail, addenda, batch control, file control; 94 characters each,
// blocked in tens) and, for tax entries, the Treasury "CCD + TXP addenda record
// format". Bank-specific choices (balanced or not, line endings, immediate
// origin, company id) are inputs.

import type { Agency, Cents, IsoDate } from "../contract.ts";
import { AGENCY_NAMES } from "./batch.ts";
import type { BankCalendar } from "./calendar.ts";
import { bankingDay } from "./calendar.ts";
import type { RiskCheckInput } from "./risk.ts";
import { blockingProblems, checkPaymentRisks } from "./risk.ts";
import type { AgencyAchConfig } from "./txp.ts";
import { buildTxp, checkAgencyAchConfig, maskTxp } from "./txp.ts";
import type { AccountType, BankAccount, PaymentBatch, PaymentItem, PaymentProblem, PaymentProblemCode, PaymentPurpose } from "./types.ts";
import { formatCents, isIsoDate, isValidRoutingNumber, maskLast4, sha256Hex, yymmdd } from "./util.ts";

export const PAYROLL_ENTRY_DESCRIPTION = "PAYROLL";
const MAX_ENTRY_CENTS = 9_999_999_999;

export interface NachaOriginator {
  /** Routing number of the bank that receives the file (9 digits). */
  immediateDestination: string;
  immediateDestinationName: string;
  /** Exactly what the bank assigns: 9 or 10 characters. */
  immediateOrigin: string;
  immediateOriginName: string;
  /** Shown to the person being paid (16 characters at most; longer names are cut). */
  companyName: string;
  /** Assigned by the bank (10 characters at most). */
  companyId: string;
  companyDiscretionaryData: string;
  /** Routing number of the originating bank (9 digits). */
  odfiRouting: string;
  /** True when the bank wants an offsetting debit in each batch. Ask the bank. */
  balanced: boolean;
  /** The clinic's own funding account. Needed only for a balanced file. */
  offsetAccount: { routingNumber: string; accountNumber: string; accountType: AccountType } | null;
  /** Ask the bank. */
  lineEnding: "LF" | "CRLF";
  /** Entry description for contractor batches (10 characters at most). */
  contractorEntryDescription: string;
  referenceCode: string;
}

export interface NachaFileOptions {
  /** HHMM, 24-hour. */
  fileCreationTime: string;
  /** A-Z or 0-9; a different one for each file made on the same day. */
  fileIdModifier: string;
}

export interface NachaFileInput extends NachaFileOptions {
  batch: PaymentBatch;
  /** Approval, history and calendar. The file is refused while any blocking problem remains. */
  risk: Omit<RiskCheckInput, "batch">;
  originator: NachaOriginator;
  /** Which kinds of payment go in this file. Others stay in the batch untouched. */
  include: PaymentPurpose[];
  /** Payments taken back after the batch was approved, by key. They are never in the file. */
  leaveOut?: ReadonlySet<string>;
  /** Full destination details by accountId. Used to write the file; never returned. */
  accounts: Record<string, BankAccount>;
  agencies: Partial<Record<Agency, AgencyAchConfig>>;
  /** Taxpayer numbers by key (for example EIN). Used to write the file; never returned. */
  taxpayerIds: Record<string, string>;
  /** Agency values confirmed before this date are treated as unconfirmed. */
  agencyConfirmedOnOrAfter: IsoDate;
  /**
   * Null for normal next-day files. For same-day settlement, the bank's
   * per-payment limit and whatever the bank wants in the company descriptive
   * date field (blank if nothing).
   */
  sameDay: { perPaymentLimitCents: Cents; companyDescriptiveDate: string } | null;
}

export interface NachaSummaryLine {
  idempotencyKey: string | null;
  payeeName: string;
  accountLast4: string;
  amountCents: Cents;
  kind: "CREDIT" | "PRENOTE" | "OFFSET_DEBIT";
  /** Last seven digits of the trace number, for matching bank reports and returns. */
  traceSequence: string;
  /** Tax addenda with taxpayer numbers masked; null for other entries. */
  addenda: string | null;
}

export interface NachaSummaryBatch {
  batchNumber: number;
  standardEntryClass: "PPD" | "CCD";
  entryDescription: string;
  effectiveDate: IsoDate;
  creditCents: Cents;
  debitCents: Cents;
  lines: NachaSummaryLine[];
}

export interface NachaSummary {
  runId: string;
  fileSha256: string;
  batchHash: string | null;
  recordCount: number;
  blockCount: number;
  entryAndAddendaCount: number;
  totalCreditCents: Cents;
  totalDebitCents: Cents;
  balanced: boolean;
  sameDay: boolean;
  batches: NachaSummaryBatch[];
  /** Payments in the batch that are not in this file, with the reason. */
  leftOut: { idempotencyKey: string; payeeName: string; reason: string }[];
  /** The same facts as short lines a person can read before uploading. */
  text: string[];
}

export type NachaFileResult =
  | { ok: true; bytes: Uint8Array; fileName: string; summary: NachaSummary; warnings: PaymentProblem[] }
  | { ok: false; problems: PaymentProblem[] };

interface EntrySpec {
  key: string | null;
  transactionCode: string;
  routing: string;
  account: string;
  amountCents: Cents;
  idNumber: string;
  name: string;
  addenda: string | null;
  summaryKind: NachaSummaryLine["kind"];
  maskedAddenda: string | null;
}

interface BatchSpec {
  sec: "PPD" | "CCD";
  description: string;
  effectiveDate: IsoDate;
  descriptiveDate: string;
  entries: EntrySpec[];
}

function problem(code: PaymentProblemCode, message: string, key: string | null = null): PaymentProblem {
  return { code, blocking: true, idempotencyKey: key, message };
}

/** Upper-case ASCII with accents removed; anything else becomes a space. */
export function achText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 .,&'/-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const alpha = (value: string, length: number) => value.slice(0, length).padEnd(length, " ");
const numeric = (value: number, length: number) => {
  const text = String(value);
  if (!Number.isSafeInteger(value) || value < 0 || text.length > length) throw new Error("A number does not fit its field.");
  return text.padStart(length, "0");
};

function creditCode(type: AccountType, prenote: boolean): string {
  if (type === "SAVINGS") return prenote ? "33" : "32";
  return prenote ? "23" : "22";
}

function checkAccount(account: { routingNumber: string; accountNumber: string }, who: string, key: string | null): PaymentProblem[] {
  const out: PaymentProblem[] = [];
  if (!isValidRoutingNumber(account.routingNumber)) {
    out.push(problem("INVALID_ROUTING", `${who}: the routing number does not pass the check-digit test. Re-enter it.`, key));
  }
  if (!/^[A-Za-z0-9-]{1,17}$/.test(account.accountNumber)) {
    out.push(problem("INVALID_ACCOUNT", `${who}: the account number must be 1 to 17 letters or digits.`, key));
  }
  return out;
}

function checkOriginator(o: NachaOriginator, options: NachaFileOptions): PaymentProblem[] {
  const out: PaymentProblem[] = [];
  const bad = (message: string) => out.push(problem("INVALID_INPUT", message));
  if (!isValidRoutingNumber(o.immediateDestination)) bad("Bank setup: the bank's routing number is not valid.");
  if (!isValidRoutingNumber(o.odfiRouting)) bad("Bank setup: the originating bank routing number is not valid.");
  if (!/^[A-Z0-9 ]{9,10}$/.test(o.immediateOrigin)) bad("Bank setup: the immediate origin must be the 9 or 10 characters the bank assigned.");
  if (!/^[A-Z0-9 ]{1,10}$/.test(o.companyId)) bad("Bank setup: the company ID must be the 10 characters or fewer the bank assigned.");
  if (!achText(o.companyName)) bad("Bank setup: the company name is missing.");
  if (o.lineEnding !== "LF" && o.lineEnding !== "CRLF") bad("Bank setup: choose the line ending the bank asks for.");
  if (!/^([01]\d|2[0-3])[0-5]\d$/.test(options.fileCreationTime)) bad("The file time must be four digits, HHMM.");
  if (!/^[A-Z0-9]$/.test(options.fileIdModifier)) bad("The file ID modifier must be one letter or digit.");
  if (o.balanced) {
    if (!o.offsetAccount) bad("Bank setup: a balanced file needs the clinic's own funding account.");
    else out.push(...checkAccount(o.offsetAccount, "Clinic funding account", null));
  }
  return out;
}

function checkDescription(value: string, label: string): PaymentProblem[] {
  return /^[A-Z0-9 ]{1,10}$/.test(value) && value.trim() === value
    ? []
    : [problem("INVALID_INPUT", `${label}: the entry description must be 1 to 10 capital letters or digits.`)];
}

function render(
  o: NachaOriginator,
  options: NachaFileOptions,
  creationDate: IsoDate,
  batches: BatchSpec[],
): { text: string; summaryBatches: NachaSummaryBatch[]; recordCount: number; blockCount: number; entryAndAddendaCount: number; credit: Cents; debit: Cents; traces: Map<string, string> } {
  const odfi8 = o.odfiRouting.slice(0, 8);
  const records: string[] = [];
  const summaryBatches: NachaSummaryBatch[] = [];
  const traces = new Map<string, string>();
  records.push(
    "1" + "01" +
      alpha(" " + o.immediateDestination, 10) +
      (o.immediateOrigin.length === 9 ? " " + o.immediateOrigin : o.immediateOrigin) +
      yymmdd(creationDate) + options.fileCreationTime + options.fileIdModifier +
      "094" + "10" + "1" +
      alpha(achText(o.immediateDestinationName), 23) + alpha(achText(o.immediateOriginName), 23) + alpha(achText(o.referenceCode), 8),
  );

  let sequence = 0;
  let fileHash = 0;
  let fileCredit = 0;
  let fileDebit = 0;
  let fileEntryAddenda = 0;
  batches.forEach((b, index) => {
    const batchNumber = index + 1;
    const entries = [...b.entries];
    const credit = entries.reduce((a, e) => a + e.amountCents, 0);
    let debit = 0;
    if (o.balanced && o.offsetAccount && credit > 0) {
      debit = credit;
      entries.push({
        key: null,
        transactionCode: o.offsetAccount.accountType === "SAVINGS" ? "37" : "27",
        routing: o.offsetAccount.routingNumber,
        account: o.offsetAccount.accountNumber,
        amountCents: credit,
        idNumber: "",
        name: o.companyName,
        addenda: null,
        summaryKind: "OFFSET_DEBIT",
        maskedAddenda: null,
      });
    }
    const serviceClass = debit > 0 ? "200" : "220";
    records.push(
      "5" + serviceClass + alpha(achText(o.companyName), 16) + alpha(achText(o.companyDiscretionaryData), 20) +
        alpha(o.companyId, 10) + b.sec + alpha(b.description, 10) + alpha(b.descriptiveDate, 6) +
        yymmdd(b.effectiveDate) + "   " + "1" + odfi8 + numeric(batchNumber, 7),
    );
    let hash = 0;
    let count = 0;
    const lines: NachaSummaryLine[] = [];
    for (const e of entries) {
      sequence++;
      const trace = odfi8 + numeric(sequence, 7);
      hash += Number(e.routing.slice(0, 8));
      records.push(
        "6" + e.transactionCode + e.routing.slice(0, 8) + e.routing[8] + alpha(e.account, 17) + numeric(e.amountCents, 10) +
          alpha(e.idNumber, 15) + alpha(achText(e.name), 22) + "  " + (e.addenda ? "1" : "0") + trace,
      );
      count++;
      if (e.addenda) {
        records.push("7" + "05" + alpha(e.addenda, 80) + "0001" + numeric(sequence, 7));
        count++;
      }
      if (e.key) traces.set(e.key, numeric(sequence, 7));
      lines.push({
        idempotencyKey: e.key,
        payeeName: e.name,
        accountLast4: maskLast4(e.account),
        amountCents: e.amountCents,
        kind: e.summaryKind,
        traceSequence: numeric(sequence, 7),
        addenda: e.maskedAddenda,
      });
    }
    hash %= 10_000_000_000;
    records.push(
      "8" + serviceClass + numeric(count, 6) + numeric(hash, 10) + numeric(debit, 12) + numeric(credit, 12) +
        alpha(o.companyId, 10) + " ".repeat(19) + " ".repeat(6) + odfi8 + numeric(batchNumber, 7),
    );
    fileHash += hash;
    fileCredit += credit;
    fileDebit += debit;
    fileEntryAddenda += count;
    summaryBatches.push({ batchNumber, standardEntryClass: b.sec, entryDescription: b.description, effectiveDate: b.effectiveDate, creditCents: credit, debitCents: debit, lines });
  });

  const recordCount = records.length + 1;
  const blockCount = Math.ceil(recordCount / 10);
  records.push(
    "9" + numeric(batches.length, 6) + numeric(blockCount, 6) + numeric(fileEntryAddenda, 8) + numeric(fileHash % 10_000_000_000, 10) +
      numeric(fileDebit, 12) + numeric(fileCredit, 12) + " ".repeat(39),
  );
  while (records.length % 10 !== 0) records.push("9".repeat(94));
  for (const r of records) {
    if (r.length !== 94) throw new Error("Internal error: an ACH record is not 94 characters.");
  }
  const eol = o.lineEnding === "CRLF" ? "\r\n" : "\n";
  return { text: records.join(eol) + eol, summaryBatches, recordCount, blockCount, entryAndAddendaCount: fileEntryAddenda, credit: fileCredit, debit: fileDebit, traces };
}

function toBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 126 || (c < 32 && c !== 10 && c !== 13)) throw new Error("Internal error: a character outside plain ASCII reached the ACH file.");
    bytes[i] = c;
  }
  return bytes;
}

function summaryText(runLabel: string, s: Omit<NachaSummary, "text">): string[] {
  const out: string[] = [];
  const payments = s.batches.reduce((a, b) => a + b.lines.filter((l) => l.kind !== "OFFSET_DEBIT").length, 0);
  out.push(`${runLabel}: ${payments} ${payments === 1 ? "entry" : "entries"}, ${formatCents(s.totalCreditCents)} in credits.`);
  out.push(s.balanced ? `Balanced file: includes offsetting debits of ${formatCents(s.totalDebitCents)} to the clinic account.` : "Unbalanced file: the bank takes the total from the clinic account.");
  if (s.sameDay) out.push("Marked for same-day settlement. Upload before the bank's same-day cutoff.");
  for (const b of s.batches) {
    out.push(`Batch ${b.batchNumber}: ${b.standardEntryClass} "${b.entryDescription}", settles ${b.effectiveDate}, ${formatCents(b.creditCents)}.`);
    for (const l of b.lines) {
      const label = l.kind === "PRENOTE" ? "test entry, $0.00" : l.kind === "OFFSET_DEBIT" ? `debit ${formatCents(l.amountCents)}` : formatCents(l.amountCents);
      out.push(`  ${l.payeeName}, account ${l.accountLast4}: ${label}`);
      if (l.addenda) out.push(`    Tax details sent with it: ${l.addenda}`);
    }
  }
  for (const l of s.leftOut) out.push(`Not in this file: ${l.payeeName} (${l.reason}).`);
  out.push(`${s.recordCount} records in ${s.blockCount} ${s.blockCount === 1 ? "block" : "blocks"} of ten. File check value: ${s.fileSha256.slice(0, 12)}.`);
  return out;
}

function finish(
  runId: string,
  runLabel: string,
  batchHash: string | null,
  o: NachaOriginator,
  options: NachaFileOptions,
  today: IsoDate,
  specs: BatchSpec[],
  sameDay: boolean,
  leftOut: NachaSummary["leftOut"],
  warnings: PaymentProblem[],
): NachaFileResult {
  const r = render(o, options, today, specs);
  const bytes = toBytes(r.text);
  const core: Omit<NachaSummary, "text"> = {
    runId,
    fileSha256: sha256Hex(bytes),
    batchHash,
    recordCount: r.recordCount,
    blockCount: r.blockCount,
    entryAndAddendaCount: r.entryAndAddendaCount,
    totalCreditCents: r.credit,
    totalDebitCents: r.debit,
    balanced: r.debit > 0,
    sameDay,
    batches: r.summaryBatches,
    leftOut,
  };
  return {
    ok: true,
    bytes,
    fileName: `ach-${yymmdd(today)}-${options.fileIdModifier}.txt`,
    summary: { ...core, text: summaryText(runLabel, core) },
    warnings,
  };
}

/**
 * Builds the ACH file for an approved batch. Refuses (returns problems, no
 * bytes) while any blocking risk problem, bad bank detail or unconfirmed agency
 * value remains.
 */
export function buildNachaFile(input: NachaFileInput): NachaFileResult {
  const { batch, originator: o } = input;
  const today = input.risk.today;
  const risks = checkPaymentRisks({ ...input.risk, batch });
  const problems: PaymentProblem[] = [...blockingProblems(risks), ...checkOriginator(o, input)];
  const leftOut: NachaSummary["leftOut"] = [];
  const groups = new Map<string, BatchSpec>();
  const taxSpecs: BatchSpec[] = [];
  const descriptiveDate = input.sameDay ? input.sameDay.companyDescriptiveDate : "";
  if (input.sameDay && (!/^[A-Z0-9 ]{0,6}$/.test(descriptiveDate) || !Number.isSafeInteger(input.sameDay.perPaymentLimitCents) || input.sameDay.perPaymentLimitCents <= 0)) {
    problems.push(problem("INVALID_INPUT", "Same-day setup: the limit or descriptive date is not valid."));
  }
  if (input.include.includes("CONTRACTOR") && batch.items.some((i) => i.purpose === "CONTRACTOR" && i.method === "ACH")) {
    problems.push(...checkDescription(o.contractorEntryDescription, "Contractor payments"));
    if (o.contractorEntryDescription === PAYROLL_ENTRY_DESCRIPTION) {
      problems.push(problem("INVALID_INPUT", "Contractor payments must not use the PAYROLL description; that is for wages only."));
    }
  }

  const checkTiming = (item: PaymentItem) => {
    if (!isIsoDate(item.effectiveDate) || !isIsoDate(today)) return;
    if (input.sameDay) {
      if (item.effectiveDate !== today) problems.push(problem("SAME_DAY_NOT_ALLOWED", `${item.payeeName}: a same-day file can only hold payments dated today.`, item.idempotencyKey));
      else if (item.amountCents > input.sameDay.perPaymentLimitCents) problems.push(problem("SAME_DAY_NOT_ALLOWED", `${item.payeeName}: ${formatCents(item.amountCents)} is over the same-day limit.`, item.idempotencyKey));
    } else if (item.effectiveDate === today) {
      problems.push(problem("SAME_DAY_NOT_ALLOWED", `${item.payeeName}: the payment is dated today. Choose same-day sending or a later date.`, item.idempotencyKey));
    }
  };

  // Payments abroad are never domestic ACH entries. They are not in `items`
  // at all; they are listed here only so the summary says where they went.
  for (const t of batch.internationalTransfers ?? []) {
    leftOut.push({ idempotencyKey: t.idempotencyKey, payeeName: t.payeeName, reason: "sent abroad through the transfer service, never in a direct deposit file" });
  }

  for (const item of batch.items) {
    if (input.leaveOut?.has(item.idempotencyKey)) continue;
    if (!input.include.includes(item.purpose)) {
      leftOut.push({ idempotencyKey: item.idempotencyKey, payeeName: item.payeeName, reason: "not selected for this file" });
      continue;
    }
    if (item.method !== "ACH") {
      leftOut.push({ idempotencyKey: item.idempotencyKey, payeeName: item.payeeName, reason: item.method === "CHECK" ? "paid by check" : "paid on the agency site" });
      continue;
    }
    if (item.status === "CANCELLED") {
      leftOut.push({ idempotencyKey: item.idempotencyKey, payeeName: item.payeeName, reason: "cancelled" });
      continue;
    }
    if (!Number.isSafeInteger(item.amountCents) || item.amountCents <= 0 || item.amountCents > MAX_ENTRY_CENTS) {
      problems.push(problem("AMOUNT_OUT_OF_RANGE", `${item.payeeName}: the amount cannot be sent in one ACH entry.`, item.idempotencyKey));
      continue;
    }
    checkTiming(item);
    const idNumber = item.idempotencyKey.replace(/^p1-/, "").slice(0, 15).toUpperCase();

    if (item.purpose === "TAX") {
      const tax = item.tax;
      const agencyName = AGENCY_NAMES[item.payeeId as Agency] ?? item.payeeName;
      const config = tax ? input.agencies[tax.agency] : undefined;
      const configProblems = checkAgencyAchConfig(config, agencyName, { today, confirmedOnOrAfter: input.agencyConfirmedOnOrAfter });
      if (!tax || !config || configProblems.length > 0) {
        problems.push(...configProblems.map((p) => ({ ...p, idempotencyKey: item.idempotencyKey })));
        if (!tax) problems.push(problem("INVALID_INPUT", `${agencyName}: the tax details are missing from this payment.`, item.idempotencyKey));
        continue;
      }
      const account = { routingNumber: config.routingNumber.value, accountNumber: config.accountNumber.value };
      const accountProblems = checkAccount(account, agencyName, item.idempotencyKey);
      const descriptionProblems = checkDescription(config.companyEntryDescription.value, agencyName);
      const taxpayerId = input.taxpayerIds[config.identificationKey.value];
      const txp = buildTxp({
        layout: config.txpLayout.value,
        taxTypeCode: config.taxTypeCode.value,
        taxpayerIds: input.taxpayerIds,
        taxPeriodEnd: tax.taxPeriodEnd,
        amountCents: item.amountCents,
        lines: tax.lines,
      });
      if (!taxpayerId || !/^[A-Z0-9-]{1,15}$/.test(taxpayerId)) {
        problems.push(problem("TXP_INVALID", `${agencyName}: the taxpayer number for this payment was not supplied.`, item.idempotencyKey));
      }
      if (!txp.ok) problems.push(...txp.errors.map((e) => problem("TXP_INVALID", `${agencyName}: ${e}`, item.idempotencyKey)));
      problems.push(...accountProblems, ...descriptionProblems);
      if (!txp.ok || !taxpayerId || accountProblems.length > 0 || descriptionProblems.length > 0) continue;
      taxSpecs.push({
        sec: "CCD",
        description: config.companyEntryDescription.value,
        effectiveDate: item.effectiveDate,
        descriptiveDate,
        entries: [{
          key: item.idempotencyKey,
          transactionCode: creditCode(config.accountType.value, false),
          routing: account.routingNumber,
          account: account.accountNumber,
          amountCents: item.amountCents,
          idNumber: taxpayerId,
          name: config.receivingName.value,
          addenda: txp.text,
          summaryKind: "CREDIT",
          maskedAddenda: maskTxp(txp.text, input.taxpayerIds),
        }],
      });
      continue;
    }

    const account = item.accountId ? input.accounts[item.accountId] : undefined;
    if (!account) {
      problems.push(problem("MISSING_ACCOUNT", `${item.payeeName}: bank details were not supplied for the account ending ${item.accountLast4 ?? "?"}.`, item.idempotencyKey));
      continue;
    }
    const accountProblems = checkAccount(account, item.payeeName, item.idempotencyKey);
    if (item.accountLast4 && !account.accountNumber.endsWith(item.accountLast4)) {
      accountProblems.push(problem("INVALID_ACCOUNT", `${item.payeeName}: the bank details supplied do not match the approved account ending ${item.accountLast4}.`, item.idempotencyKey));
    }
    if (accountProblems.length > 0) {
      problems.push(...accountProblems);
      continue;
    }
    const payroll = item.purpose === "NET_PAY";
    const sec = payroll || account.holder === "CONSUMER" ? "PPD" : "CCD";
    const description = payroll ? PAYROLL_ENTRY_DESCRIPTION : o.contractorEntryDescription;
    const groupKey = `${sec}|${description}|${item.effectiveDate}`;
    if (!groups.has(groupKey)) groups.set(groupKey, { sec, description, effectiveDate: item.effectiveDate, descriptiveDate, entries: [] });
    groups.get(groupKey)!.entries.push({
      key: item.idempotencyKey,
      transactionCode: creditCode(account.accountType, false),
      routing: account.routingNumber,
      account: account.accountNumber,
      amountCents: item.amountCents,
      idNumber,
      name: item.payeeName,
      addenda: null,
      summaryKind: "CREDIT",
      maskedAddenda: null,
    });
  }

  const specs = [...groups.values(), ...taxSpecs];
  if (problems.length === 0 && specs.length === 0) problems.push(problem("NOTHING_TO_SEND", "No payments in this batch go in a direct deposit file."));
  if (problems.length > 0) return { ok: false, problems };
  return finish(batch.runId, `ACH file for run ${batch.runId}`, batch.hash, o, input, today, specs, input.sameDay !== null, leftOut, risks.filter((p) => !p.blocking));
}

export interface PrenotePayee {
  /** Short reference written to the entry (15 characters at most). Not a tax or bank number. */
  reference: string;
  displayName: string;
  account: BankAccount;
}

export interface NachaPrenoteInput extends NachaFileOptions {
  /** A label for the summary, for example "prenote-2027-01". */
  runId: string;
  originator: NachaOriginator;
  today: IsoDate;
  effectiveDate: IsoDate;
  calendar: BankCalendar;
  payees: PrenotePayee[];
}

/**
 * Builds a file of zero-dollar test entries (prenotes) to check new accounts
 * before real money is sent. Live entries should wait the banking days the bank
 * states after the prenote settles.
 */
export function buildNachaPrenoteFile(input: NachaPrenoteInput): NachaFileResult {
  const o: NachaOriginator = { ...input.originator, balanced: false, offsetAccount: null };
  const problems = checkOriginator(o, input);
  if (!isIsoDate(input.today) || !isIsoDate(input.effectiveDate)) problems.push(problem("INVALID_INPUT", "A date is not valid."));
  else if (input.effectiveDate <= input.today) problems.push(problem("DATE_IN_PAST", "The test entries must be dated after today."));
  else {
    const answer = bankingDay(input.effectiveDate, input.calendar);
    if (answer === "NO") problems.push(problem("DATE_NOT_BUSINESS_DAY", `${input.effectiveDate} is a weekend or bank holiday.`));
    if (answer === "UNKNOWN") problems.push(problem("CALENDAR_NOT_COVERED", `The bank holiday list does not cover ${input.effectiveDate}.`));
  }
  if (input.payees.length === 0) problems.push(problem("NOTHING_TO_SEND", "No accounts were chosen to test."));
  const ppd: BatchSpec = { sec: "PPD", description: PAYROLL_ENTRY_DESCRIPTION, effectiveDate: input.effectiveDate, descriptiveDate: "", entries: [] };
  const ccd: BatchSpec = { sec: "CCD", description: o.contractorEntryDescription, effectiveDate: input.effectiveDate, descriptiveDate: "", entries: [] };
  for (const p of input.payees) {
    const accountProblems = checkAccount(p.account, p.displayName, null);
    if (!/^[A-Z0-9-]{1,15}$/.test(p.reference)) accountProblems.push(problem("INVALID_INPUT", `${p.displayName}: the reference must be 1 to 15 capital letters or digits.`));
    problems.push(...accountProblems);
    if (accountProblems.length > 0) continue;
    (p.account.holder === "CONSUMER" ? ppd : ccd).entries.push({
      key: null,
      transactionCode: creditCode(p.account.accountType, true),
      routing: p.account.routingNumber,
      account: p.account.accountNumber,
      amountCents: 0,
      idNumber: p.reference,
      name: p.displayName,
      addenda: null,
      summaryKind: "PRENOTE",
      maskedAddenda: null,
    });
  }
  if (ccd.entries.length > 0) problems.push(...checkDescription(o.contractorEntryDescription, "Business account tests"));
  if (problems.length > 0) return { ok: false, problems };
  const specs = [ppd, ccd].filter((b) => b.entries.length > 0);
  return finish(input.runId, `Account test file ${input.runId}`, null, o, input, input.today, specs, false, [], []);
}
