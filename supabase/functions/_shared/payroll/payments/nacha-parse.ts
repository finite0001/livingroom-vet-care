// Reads a Nacha (ACH) file back and checks its structure and arithmetic.
// Used by tests and as a last check before a person uploads a file. Error
// messages give line numbers only; they never repeat an account number.

import type { Cents } from "../contract.ts";
import { isValidRoutingNumber, maskLast4 } from "./util.ts";

export interface ParsedAchEntry {
  line: number;
  transactionCode: string;
  kind: "CREDIT" | "DEBIT" | "PRENOTE" | "OTHER";
  /** First eight digits plus check digit, as written. */
  routingValid: boolean;
  accountLast4: string;
  amountCents: Cents;
  identificationNumberLast4: string;
  name: string;
  addendaIndicator: string;
  traceSequence: string;
  /**
   * Payment-related information, trailing blanks removed. Null when there is no
   * addenda record. Unless full details were asked for, the first TXP field and
   * any nine-digit field (taxpayer numbers) are masked to their last four.
   */
  addenda: string | null;
  /** Present only when the caller asked for full details. */
  routingNumber?: string;
  accountNumber?: string;
  identificationNumber?: string;
}

export interface ParsedAchBatch {
  line: number;
  serviceClassCode: string;
  companyName: string;
  /** Masked to its last four unless full details were asked for (it often holds the EIN). */
  companyId: string;
  standardEntryClass: string;
  entryDescription: string;
  descriptiveDate: string;
  /** YYMMDD as written. */
  effectiveEntryDate: string;
  batchNumber: number;
  entries: ParsedAchEntry[];
  control: { entryAddendaCount: number; entryHash: number; debitCents: Cents; creditCents: Cents } | null;
}

export interface ParsedAchFile {
  header: { fileCreationDate: string; fileCreationTime: string; fileIdModifier: string; destinationName: string; originName: string } | null;
  batches: ParsedAchBatch[];
  control: { batchCount: number; blockCount: number; entryAddendaCount: number; entryHash: number; debitCents: Cents; creditCents: Cents } | null;
  recordCount: number;
  paddingRecords: number;
}

export interface ParseNachaOptions {
  /** Return full routing, account and identification numbers. Off by default; never log the result when on. */
  includeFullNumbers?: boolean;
  /** Fail any PPD credit batch whose entry description is not PAYROLL. */
  requirePayrollDescription?: boolean;
}

export interface ParseNachaResult {
  ok: boolean;
  errors: string[];
  file: ParsedAchFile;
}

const CREDIT_CODES = ["22", "32", "42", "52"];
const DEBIT_CODES = ["27", "37", "47", "55"];
const PRENOTE_CODES = ["23", "33", "28", "38"];

function maskAddenda(addenda: string): string {
  const hide = (v: string) => "X".repeat(Math.max(v.length - 4, 0)) + (v.length > 4 ? v.slice(-4) : "");
  const end = addenda.endsWith("\\") ? "\\" : "";
  const fields = (end ? addenda.slice(0, -1) : addenda).split("*");
  return fields.map((f, n) => ((fields[0] === "TXP" && n === 1) || /^\d{9}$/.test(f) ? hide(f) : f)).join("*") + end;
}

export function parseNachaFile(input: Uint8Array | string, options: ParseNachaOptions = {}): ParseNachaResult {
  const errors: string[] = [];
  let text = "";
  if (typeof input === "string") text = input;
  else for (const b of input) text += String.fromCharCode(b);
  if (/[^\x20-\x7e\r\n]/.test(text)) errors.push("The file has characters outside plain ASCII.");

  let lines = text.split(/\r\n|\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines = lines.slice(0, -1);
  if (lines.length === 1 && lines[0].length > 94 && lines[0].length % 94 === 0) {
    lines = lines[0].match(/.{94}/g) ?? [];
  }
  const file: ParsedAchFile = { header: null, batches: [], control: null, recordCount: lines.length, paddingRecords: 0 };
  if (lines.length === 0) return { ok: false, errors: ["The file is empty."], file };
  if (lines.length % 10 !== 0) errors.push(`The file has ${lines.length} records; it must be a multiple of 10.`);

  const int = (s: string, line: number, label: string): number => {
    if (!/^\d+$/.test(s)) {
      errors.push(`Line ${line}: ${label} is not a number.`);
      return 0;
    }
    return Number(s);
  };

  let batch: ParsedAchBatch | null = null;
  let batchCompanyId = "";
  let lastEntry: ParsedAchEntry | null = null;
  let lastTrace = -1;
  let odfi = "";
  let sawFileControl = false;
  let hashSum = 0;

  lines.forEach((raw, index) => {
    const n = index + 1;
    if (raw.length !== 94) {
      errors.push(`Line ${n}: the record is ${raw.length} characters, not 94.`);
      return;
    }
    const type = raw[0];
    if (sawFileControl) {
      if (raw !== "9".repeat(94)) errors.push(`Line ${n}: only padding records of 9s may follow the file control record.`);
      else file.paddingRecords++;
      return;
    }
    if (index === 0 && type !== "1") errors.push("Line 1: the file must start with a file header record.");

    if (type === "1") {
      if (index !== 0) errors.push(`Line ${n}: a second file header was found.`);
      if (raw.slice(1, 3) !== "01") errors.push(`Line ${n}: the priority code must be 01.`);
      if (raw.slice(34, 37) !== "094" || raw.slice(37, 39) !== "10" || raw[39] !== "1") errors.push(`Line ${n}: record size, blocking factor or format code is wrong.`);
      if (!isValidRoutingNumber(raw.slice(4, 13))) errors.push(`Line ${n}: the immediate destination fails the routing check digit.`);
      if (!/^\d{6}$/.test(raw.slice(23, 29))) errors.push(`Line ${n}: the file creation date is not YYMMDD.`);
      if (!/^[A-Z0-9]$/.test(raw[33])) errors.push(`Line ${n}: the file ID modifier must be A-Z or 0-9.`);
      file.header = { fileCreationDate: raw.slice(23, 29), fileCreationTime: raw.slice(29, 33), fileIdModifier: raw[33], destinationName: raw.slice(40, 63).trimEnd(), originName: raw.slice(63, 86).trimEnd() };
    } else if (type === "5") {
      if (batch) errors.push(`Line ${n}: a batch started before the last one was closed.`);
      odfi = raw.slice(79, 87);
      batchCompanyId = raw.slice(40, 50).trimEnd();
      batch = {
        line: n,
        serviceClassCode: raw.slice(1, 4),
        companyName: raw.slice(4, 20).trimEnd(),
        companyId: options.includeFullNumbers ? raw.slice(40, 50).trimEnd() : maskLast4(raw.slice(40, 50).trimEnd()),
        standardEntryClass: raw.slice(50, 53),
        entryDescription: raw.slice(53, 63).trimEnd(),
        descriptiveDate: raw.slice(63, 69).trimEnd(),
        effectiveEntryDate: raw.slice(69, 75),
        batchNumber: int(raw.slice(87, 94), n, "the batch number"),
        entries: [],
        control: null,
      };
      if (!["200", "220", "225"].includes(batch.serviceClassCode)) errors.push(`Line ${n}: the service class code is not 200, 220 or 225.`);
      if (!/^\d{6}$/.test(batch.effectiveEntryDate)) errors.push(`Line ${n}: the effective entry date is not YYMMDD.`);
      if (raw[78] !== "1") errors.push(`Line ${n}: the originator status code must be 1.`);
      if (!batch.companyName || !batchCompanyId || !batch.entryDescription) errors.push(`Line ${n}: company name, company ID or entry description is blank.`);
      if (batch.batchNumber !== file.batches.length + 1) errors.push(`Line ${n}: batch numbers must count up from 1.`);
      lastEntry = null;
    } else if (type === "6") {
      if (!batch) {
        errors.push(`Line ${n}: an entry was found outside a batch.`);
        return;
      }
      if (lastEntry && lastEntry.addendaIndicator === "1" && lastEntry.addenda === null) errors.push(`Line ${lastEntry.line}: the entry says an addenda record follows, but none does.`);
      const code = raw.slice(1, 3);
      const routing = raw.slice(3, 12);
      const account = raw.slice(12, 29).trimEnd();
      const id = raw.slice(39, 54).trimEnd();
      const entry: ParsedAchEntry = {
        line: n,
        transactionCode: code,
        kind: CREDIT_CODES.includes(code) ? "CREDIT" : DEBIT_CODES.includes(code) ? "DEBIT" : PRENOTE_CODES.includes(code) ? "PRENOTE" : "OTHER",
        routingValid: isValidRoutingNumber(routing),
        accountLast4: maskLast4(account),
        amountCents: int(raw.slice(29, 39), n, "the amount"),
        identificationNumberLast4: id ? maskLast4(id) : "",
        name: raw.slice(54, 76).trimEnd(),
        addendaIndicator: raw[78],
        traceSequence: raw.slice(87, 94),
        addenda: null,
      };
      if (options.includeFullNumbers) {
        entry.routingNumber = routing;
        entry.accountNumber = account;
        entry.identificationNumber = id;
      }
      if (entry.kind === "OTHER") errors.push(`Line ${n}: transaction code ${code} is not one this checker allows.`);
      if (!entry.routingValid) errors.push(`Line ${n}: the routing number fails the check-digit test.`);
      if (!account) errors.push(`Line ${n}: the account number is blank.`);
      if (!entry.name) errors.push(`Line ${n}: the receiver name is blank.`);
      if (entry.kind === "PRENOTE" && entry.amountCents !== 0) errors.push(`Line ${n}: a prenote must be for zero dollars.`);
      if ((entry.kind === "CREDIT" || entry.kind === "DEBIT") && entry.amountCents === 0) errors.push(`Line ${n}: a live entry cannot be for zero dollars.`);
      if (!"01".includes(entry.addendaIndicator)) errors.push(`Line ${n}: the addenda indicator must be 0 or 1.`);
      if (raw.slice(79, 87) !== odfi) errors.push(`Line ${n}: the trace number does not start with the batch's originating bank.`);
      const trace = int(entry.traceSequence, n, "the trace number");
      if (trace <= lastTrace) errors.push(`Line ${n}: trace numbers must go up through the file.`);
      lastTrace = trace;
      if (batch.serviceClassCode === "220" && entry.kind === "DEBIT") errors.push(`Line ${n}: a debit is in a credits-only batch.`);
      if (batch.serviceClassCode === "225" && entry.kind !== "DEBIT") errors.push(`Line ${n}: a credit is in a debits-only batch.`);
      batch.entries.push(entry);
      lastEntry = entry;
    } else if (type === "7") {
      if (!batch || !lastEntry) {
        errors.push(`Line ${n}: an addenda record has no entry before it.`);
        return;
      }
      if (lastEntry.addenda !== null) errors.push(`Line ${n}: PPD and CCD entries may carry only one addenda record.`);
      if (lastEntry.addendaIndicator !== "1") errors.push(`Line ${n}: an addenda record follows an entry whose indicator is 0.`);
      if (raw.slice(1, 3) !== "05") errors.push(`Line ${n}: the addenda type code must be 05.`);
      if (raw.slice(83, 87) !== "0001") errors.push(`Line ${n}: the addenda sequence number must be 0001.`);
      if (raw.slice(87, 94) !== lastEntry.traceSequence) errors.push(`Line ${n}: the addenda does not point at the entry before it.`);
      const info = raw.slice(3, 83).trimEnd();
      lastEntry.addenda = options.includeFullNumbers ? info : maskAddenda(info);
      if (!info) errors.push(`Line ${n}: the addenda record is blank.`);
    } else if (type === "8") {
      if (!batch) {
        errors.push(`Line ${n}: a batch control record has no batch.`);
        return;
      }
      if (lastEntry && lastEntry.addendaIndicator === "1" && lastEntry.addenda === null) errors.push(`Line ${lastEntry.line}: the entry says an addenda record follows, but none does.`);
      const control = {
        entryAddendaCount: int(raw.slice(4, 10), n, "the entry count"),
        entryHash: int(raw.slice(10, 20), n, "the entry hash"),
        debitCents: int(raw.slice(20, 32), n, "the debit total"),
        creditCents: int(raw.slice(32, 44), n, "the credit total"),
      };
      batch.control = control;
      const count = batch.entries.reduce((a, e) => a + 1 + (e.addenda !== null ? 1 : 0), 0);
      const hash = lines.slice(batch.line, index).filter((l) => l[0] === "6" && l.length === 94).reduce((a, l) => a + (Number(l.slice(3, 11)) || 0), 0) % 10_000_000_000;
      const debit = batch.entries.filter((e) => e.kind === "DEBIT").reduce((a, e) => a + e.amountCents, 0);
      const credit = batch.entries.filter((e) => e.kind === "CREDIT").reduce((a, e) => a + e.amountCents, 0);
      hashSum += control.entryHash;
      if (batch.entries.length === 0) errors.push(`Line ${n}: the batch has no entries.`);
      if (control.entryAddendaCount !== count) errors.push(`Line ${n}: the batch entry count is ${control.entryAddendaCount}, but ${count} records were found.`);
      if (control.entryHash !== hash) errors.push(`Line ${n}: the batch entry hash does not match its entries.`);
      if (control.debitCents !== debit) errors.push(`Line ${n}: the batch debit total does not match its entries.`);
      if (control.creditCents !== credit) errors.push(`Line ${n}: the batch credit total does not match its entries.`);
      if (raw.slice(1, 4) !== batch.serviceClassCode) errors.push(`Line ${n}: the service class code differs from the batch header.`);
      if (raw.slice(44, 54).trimEnd() !== batchCompanyId) errors.push(`Line ${n}: the company ID differs from the batch header.`);
      if (raw.slice(79, 87) !== odfi) errors.push(`Line ${n}: the originating bank differs from the batch header.`);
      if (int(raw.slice(87, 94), n, "the batch number") !== batch.batchNumber) errors.push(`Line ${n}: the batch number differs from the batch header.`);
      if (!["PPD", "CCD"].includes(batch.standardEntryClass)) errors.push(`Line ${batch.line}: only PPD and CCD batches are expected.`);
      if (options.requirePayrollDescription && batch.standardEntryClass === "PPD" && credit > 0 && batch.entryDescription !== "PAYROLL") {
        errors.push(`Line ${batch.line}: a PPD pay batch must use the entry description PAYROLL.`);
      }
      file.batches.push(batch);
      batch = null;
      lastEntry = null;
    } else if (type === "9") {
      if (batch) errors.push(`Line ${n}: the file ended inside a batch.`);
      sawFileControl = true;
      const control = {
        batchCount: int(raw.slice(1, 7), n, "the batch count"),
        blockCount: int(raw.slice(7, 13), n, "the block count"),
        entryAddendaCount: int(raw.slice(13, 21), n, "the entry count"),
        entryHash: int(raw.slice(21, 31), n, "the entry hash"),
        debitCents: int(raw.slice(31, 43), n, "the debit total"),
        creditCents: int(raw.slice(43, 55), n, "the credit total"),
      };
      file.control = control;
      const sum = (f: (b: ParsedAchBatch) => number) => file.batches.reduce((a, b) => a + f(b), 0);
      if (control.batchCount !== file.batches.length) errors.push(`Line ${n}: the file batch count does not match.`);
      if (control.blockCount !== Math.ceil(n / 10)) errors.push(`Line ${n}: the block count does not match the number of records.`);
      if (control.entryAddendaCount !== sum((b) => b.control?.entryAddendaCount ?? 0)) errors.push(`Line ${n}: the file entry count does not match its batches.`);
      if (control.entryHash !== hashSum % 10_000_000_000) errors.push(`Line ${n}: the file entry hash does not match its batches.`);
      if (control.debitCents !== sum((b) => b.control?.debitCents ?? 0)) errors.push(`Line ${n}: the file debit total does not match its batches.`);
      if (control.creditCents !== sum((b) => b.control?.creditCents ?? 0)) errors.push(`Line ${n}: the file credit total does not match its batches.`);
      if (raw.slice(55) !== " ".repeat(39)) errors.push(`Line ${n}: the reserved area must be blank.`);
    } else {
      errors.push(`Line ${n}: unknown record type.`);
    }
  });

  if (!file.header) errors.push("The file header record is missing.");
  if (!sawFileControl) errors.push("The file control record is missing.");
  if (file.batches.length === 0) errors.push("The file has no batches.");
  return { ok: errors.length === 0, errors, file };
}
