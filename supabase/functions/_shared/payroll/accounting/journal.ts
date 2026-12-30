// Journal builders. Pure: the same input always gives the same entry,
// the same document number and the same idempotency key.
//
// One balanced entry per pay run. One entry per bank line for each tax
// deposit, net pay debit and remittance, so each matches one bank-feed line
// and the clearing account returns to zero.
// Corrections are a reversal plus a replacement, never an edit.

import type { Agency, Cents, ContractorPayment, InternationalTransfer, IsoDate, NetPayDebit, Paystub, Remittance, TaxCode, TaxDeposit } from "../contract.ts";
import { AGENCY_OF, TAX_CODES } from "../contract.ts";
import {
  ALL_STAFF_GROUP,
  deductionRole,
  EMPLOYER_TAX_CODES,
  resolveAccounts,
  roleLabel,
  TAX_LABEL,
  wagesRole,
} from "./mapping.ts";
import { assertCents, assertIsoDate, sumCents } from "./money.ts";
import type {
  AccountMapping,
  EmployerTaxCode,
  EntryKind,
  Grouping,
  JournalEntry,
  JournalLine,
  PostingRole,
} from "./types.ts";
import { PostingBlockedError } from "./types.ts";

export const DOC_NUMBER_MAX = 21;
export const IDEMPOTENCY_KEY_MAX = 50;
export const MAX_REPLACEMENTS = 9;

export const AGENCY_LABEL: Record<Agency, string> = {
  IRS_941: "IRS (income tax, Social Security, Medicare)",
  IRS_940: "IRS (federal unemployment)",
  CO_DOR: "State revenue department (withholding)",
  CO_UI: "State unemployment insurance",
  CO_FAMLI: "State family leave program",
  IRS_945: "IRS (backup withholding)",
  DENVER_OPT: "City occupational privilege tax office",
};

/** The contract's order, so a journal's lines never depend on paycheck order. */
const TAX_ORDER: readonly TaxCode[] = TAX_CODES;

const PREFIX: Record<EntryKind, string> = { PAY_RUN: "PR", TAX_DEPOSIT: "TD", NET_PAY: "NP", REMITTANCE: "RM", CONTRACTOR_PAYMENT: "CP", CONTRACTOR_RUN: "CR" };

export interface EntryOptions {
  /** 1 (default) for the first posting. 2 and up make a replacement: "-R1", "-R2". */
  version?: number;
}

function alnum(id: string, what: string): string {
  const clean = String(id ?? "").replace(/[^A-Za-z0-9]/g, "");
  if (clean === "") throw new PostingBlockedError("BAD_ID", `${what} has no id.`);
  return clean;
}

/** Document number and idempotency key. Derived only from kind, id, date and version. */
export function stampFor(
  kind: EntryKind,
  id: string,
  date: IsoDate,
  version = 1,
): { docNumber: string; idempotencyKey: string; replaces: string | null } {
  assertIsoDate(date, "The entry date");
  if (!Number.isInteger(version) || version < 1 || version > MAX_REPLACEMENTS + 1) {
    throw new PostingBlockedError(
      "TOO_MANY_REPLACEMENTS",
      `An entry can be replaced at most ${MAX_REPLACEMENTS} times. Ask the accountant how to correct this one.`,
    );
  }
  const clean = alnum(id, "The record");
  const base = `${PREFIX[kind]}-${date.slice(2).replace(/-/g, "")}-${clean.slice(-6).toUpperCase()}`;
  const docNumber = version === 1 ? base : `${base}-R${version - 1}`;
  const replaces = version === 1 ? null : version === 2 ? base : `${base}-R${version - 2}`;
  const idempotencyKey = `${PREFIX[kind]}-${clean}-v${version}`;
  if (idempotencyKey.length > IDEMPOTENCY_KEY_MAX - 4) {
    throw new PostingBlockedError("ID_TOO_LONG", "The record id is too long to make a safe request id.");
  }
  return { docNumber, idempotencyKey, replaces };
}

export function entryTotals(entry: JournalEntry): { debitCents: Cents; creditCents: Cents } {
  return {
    debitCents: sumCents(entry.lines.map((line) => line.debitCents)),
    creditCents: sumCents(entry.lines.map((line) => line.creditCents)),
  };
}

/** Blocks unless debits equal credits to the cent and every line is one-sided. */
export function assertBalanced(entry: JournalEntry): void {
  if (entry.lines.length < 2) {
    throw new PostingBlockedError("EMPTY_ENTRY", `Entry ${entry.docNumber} has nothing to post.`);
  }
  for (const line of entry.lines) {
    assertCents(line.debitCents, "A debit");
    assertCents(line.creditCents, "A credit");
    const oneSided = (line.debitCents > 0 && line.creditCents === 0) || (line.creditCents > 0 && line.debitCents === 0);
    if (!oneSided) {
      throw new PostingBlockedError("BAD_LINE", `Entry ${entry.docNumber} has a line that is not a single debit or credit.`);
    }
  }
  const { debitCents, creditCents } = entryTotals(entry);
  if (debitCents !== creditCents) {
    throw new PostingBlockedError(
      "NOT_BALANCED",
      `Entry ${entry.docNumber} does not balance. Debits and credits differ by ${Math.abs(debitCents - creditCents)} cents.`,
    );
  }
  if (entry.docNumber.length > DOC_NUMBER_MAX || entry.idempotencyKey.length > IDEMPOTENCY_KEY_MAX) {
    throw new PostingBlockedError("ID_TOO_LONG", `Entry ${entry.docNumber} has a number that is too long.`);
  }
}

/** Signed amounts by role. Positive is a debit, negative a credit. */
class Ledger {
  amounts = new Map<PostingRole, Cents>();
  order: PostingRole[] = [];
  add(role: PostingRole, debitCents: Cents): void {
    assertCents(debitCents, "An amount");
    if (!this.amounts.has(role)) this.order.push(role);
    this.amounts.set(role, (this.amounts.get(role) ?? 0) + debitCents);
  }
  roles(): PostingRole[] {
    return this.order.filter((role) => this.amounts.get(role) !== 0);
  }
}

function linesFrom(ledger: Ledger, mapping: AccountMapping, describe: (role: PostingRole) => string): JournalLine[] {
  const roles = ledger.roles();
  const accounts = resolveAccounts(mapping, roles);
  return roles.map((role) => {
    const amount = ledger.amounts.get(role) ?? 0;
    return {
      role,
      account: { ...accounts.get(role)! },
      debitCents: amount > 0 ? amount : 0,
      creditCents: amount < 0 ? -amount : 0,
      description: describe(role),
    };
  });
}

function checkStub(stub: Paystub): void {
  const earnings = sumCents(stub.earnings.map((line) => line.cents));
  const taxes = sumCents(stub.employeeTaxes.map((line) => line.cents));
  const deductions = sumCents(stub.deductions.map((line) => line.cents));
  if (earnings !== stub.grossCents) {
    throw new PostingBlockedError("STUB_DOES_NOT_ADD_UP", `Paycheck ${stub.stubId}: earnings do not add up to gross pay.`);
  }
  if (stub.grossCents - taxes - deductions + stub.reimbursementCents !== stub.netCents) {
    throw new PostingBlockedError("STUB_DOES_NOT_ADD_UP", `Paycheck ${stub.stubId}: gross pay to net pay does not add up.`);
  }
}

/** The run id, payday and period shared by a set of paychecks. Blocks on a mix. */
export function runOf(stubs: Paystub[]): { runId: string; payday: IsoDate; periodStart: IsoDate; periodEnd: IsoDate } {
  if (stubs.length === 0) throw new PostingBlockedError("EMPTY_RUN", "This pay run has no paychecks.");
  const { runId, payday } = stubs[0];
  const seen = new Set<string>();
  for (const stub of stubs) {
    if (stub.runId !== runId || stub.payday !== payday) {
      throw new PostingBlockedError("MIXED_RUN", "These paychecks are not all from one pay run and payday.");
    }
    if (seen.has(stub.stubId)) {
      throw new PostingBlockedError("DUPLICATE_STUB", `Paycheck ${stub.stubId} is listed twice.`);
    }
    seen.add(stub.stubId);
  }
  const starts = stubs.map((stub) => stub.periodStart).sort();
  const ends = stubs.map((stub) => stub.periodEnd).sort();
  return { runId, payday, periodStart: starts[0], periodEnd: ends[ends.length - 1] };
}

/**
 * One balanced journal for one pay run.
 * Debits: gross wages (by staff group if asked), employer taxes, reimbursements.
 * Credits: each tax owed, deductions and garnishments owed, net pay clearing.
 */
export function journalForRun(
  stubs: Paystub[],
  mapping: AccountMapping,
  grouping: Grouping = { mode: "NONE" },
  options: EntryOptions = {},
): JournalEntry {
  const run = runOf(stubs);
  const wages = new Map<string, Cents>();
  const ledger = new Ledger();
  const employerExpense = new Map<TaxCode, Cents>();
  const owed = new Map<TaxCode, Cents>();
  const ungrouped: string[] = [];
  let reimbursements = 0;
  let net = 0;
  const payables = new Ledger();

  for (const stub of stubs) {
    checkStub(stub);
    let group = ALL_STAFF_GROUP;
    if (grouping.mode === "BY_STAFF_GROUP") {
      const named = grouping.groupOf[stub.staffId];
      if (typeof named !== "string" || named.trim() === "") ungrouped.push(stub.stubId);
      else group = named;
    }
    wages.set(group, (wages.get(group) ?? 0) + stub.grossCents);
    for (const tax of stub.employeeTaxes) owed.set(tax.code, (owed.get(tax.code) ?? 0) + tax.cents);
    for (const tax of stub.employerTaxes) {
      if (!EMPLOYER_TAX_CODES.includes(tax.code as EmployerTaxCode)) {
        throw new PostingBlockedError("BAD_EMPLOYER_TAX", `Paycheck ${stub.stubId}: ${tax.code} is not an employer tax.`);
      }
      employerExpense.set(tax.code, (employerExpense.get(tax.code) ?? 0) + tax.cents);
      owed.set(tax.code, (owed.get(tax.code) ?? 0) + tax.cents);
    }
    for (const deduction of stub.deductions) payables.add(deductionRole(deduction.kind), -deduction.cents);
    reimbursements += stub.reimbursementCents;
    net += stub.netCents;
  }
  if (ungrouped.length > 0) {
    throw new PostingBlockedError(
      "NO_STAFF_GROUP",
      `Cannot post yet. ${ungrouped.length} paycheck(s) belong to staff with no staff group: ${ungrouped.join(", ")}.`,
    );
  }

  for (const group of [...wages.keys()].sort()) ledger.add(wagesRole(group), wages.get(group)!);
  for (const code of TAX_ORDER) {
    if (employerExpense.has(code)) ledger.add(`EMPLOYER_TAX_EXPENSE:${code as EmployerTaxCode}`, employerExpense.get(code)!);
  }
  ledger.add("REIMBURSEMENTS", reimbursements);
  for (const code of TAX_ORDER) {
    if (owed.has(code)) ledger.add(`TAX_LIABILITY:${code}`, -owed.get(code)!);
  }
  for (const role of [...payables.order].sort()) ledger.add(role, payables.amounts.get(role)!);
  ledger.add("NET_PAY_CLEARING", -net);

  const stamp = stampFor("PAY_RUN", run.runId, run.payday, options.version ?? 1);
  const entry: JournalEntry = {
    kind: "PAY_RUN",
    ...stamp,
    date: run.payday,
    memo:
      `Pay run, payday ${run.payday}, period ${run.periodStart} to ${run.periodEnd}, ` +
      `${stubs.length} paycheck(s). Run id ${run.runId}.`,
    sourceType: "pay_run",
    sourceId: run.runId,
    version: options.version ?? 1,
    mappingVersion: mapping.version,
    reverses: null,
    lines: linesFrom(ledger, mapping, (role) => `Payday ${run.payday}: ${roleLabel(role)}`),
  };
  assertBalanced(entry);
  return entry;
}

/** One entry for one tax deposit: clears the liability, one credit to the bank. */
export function entryForDeposit(deposit: TaxDeposit, mapping: AccountMapping, options: EntryOptions = {}): JournalEntry {
  if (deposit.cents <= 0) throw new PostingBlockedError("BAD_AMOUNT", "A tax deposit must be more than zero.");
  if (sumCents(deposit.lines.map((line) => line.cents)) !== deposit.cents) {
    throw new PostingBlockedError("DEPOSIT_DOES_NOT_ADD_UP", `Deposit ${deposit.depositId}: the parts do not add up to the total.`);
  }
  const ledger = new Ledger();
  for (const line of deposit.lines) {
    if (AGENCY_OF[line.code] !== deposit.agency) {
      throw new PostingBlockedError("WRONG_AGENCY", `Deposit ${deposit.depositId}: ${line.code} is not paid to this agency.`);
    }
    ledger.add(`TAX_LIABILITY:${line.code}`, line.cents);
  }
  ledger.add("BANK", -deposit.cents);
  const confirmation = deposit.confirmationNumber ? ` Confirmation ${deposit.confirmationNumber}.` : "";
  const entry: JournalEntry = {
    kind: "TAX_DEPOSIT",
    ...stampFor("TAX_DEPOSIT", deposit.depositId, deposit.settlementDate, options.version ?? 1),
    date: deposit.settlementDate,
    memo: `Tax deposit to ${AGENCY_LABEL[deposit.agency]} for ${deposit.period}.${confirmation} Deposit id ${deposit.depositId}.`,
    sourceType: "tax_deposit",
    sourceId: deposit.depositId,
    version: options.version ?? 1,
    mappingVersion: mapping.version,
    reverses: null,
    lines: linesFrom(ledger, mapping, (role) =>
      role === "BANK"
        ? `Tax deposit for ${deposit.period}`
        : `Deposit for ${deposit.period}: ${TAX_LABEL[role.split(":")[1] as TaxCode]}`),
  };
  assertBalanced(entry);
  return entry;
}

function twoLineEntry(
  kind: EntryKind,
  sourceType: JournalEntry["sourceType"],
  id: string,
  date: IsoDate,
  cents: Cents,
  debitRole: PostingRole,
  memo: string,
  mapping: AccountMapping,
  options: EntryOptions,
): JournalEntry {
  if (cents <= 0) throw new PostingBlockedError("BAD_AMOUNT", "A payment must be more than zero.");
  const ledger = new Ledger();
  ledger.add(debitRole, cents);
  ledger.add("BANK", -cents);
  const entry: JournalEntry = {
    kind,
    ...stampFor(kind, id, date, options.version ?? 1),
    date,
    memo,
    sourceType,
    sourceId: id,
    version: options.version ?? 1,
    mappingVersion: mapping.version,
    reverses: null,
    lines: linesFrom(ledger, mapping, (role) => (role === "BANK" ? memo.split(".")[0] : roleLabel(role))),
  };
  assertBalanced(entry);
  return entry;
}

/** One entry for one bank debit that pays net pay. Brings clearing back toward zero. */
export function entryForNetPayDebit(debit: NetPayDebit, mapping: AccountMapping, options: EntryOptions = {}): JournalEntry {
  const reference = debit.reference ? ` Reference ${debit.reference}.` : "";
  return twoLineEntry(
    "NET_PAY",
    "bank_debit",
    debit.bankDebitId,
    debit.date,
    debit.cents,
    "NET_PAY_CLEARING",
    `Net pay paid ${debit.date}.${reference} Run id ${debit.runId}.`,
    mapping,
    options,
  );
}

/** One entry for money sent on to a third party, such as a garnishment. */
export function entryForRemittance(remittance: Remittance, mapping: AccountMapping, options: EntryOptions = {}): JournalEntry {
  const reference = remittance.reference ? ` Reference ${remittance.reference}.` : "";
  const role = deductionRole(remittance.deductionKind);
  return twoLineEntry(
    "REMITTANCE",
    "remittance",
    remittance.remittanceId,
    remittance.date,
    remittance.cents,
    role,
    `${roleLabel(role)} paid ${remittance.date}.${reference}`,
    mapping,
    options,
  );
}

/**
 * One entry for one payment to a contractor. One bank line.
 * Debit: contractor expense for everything billed (`grossCents`).
 * Credits: backup withholding owed to the IRS (`backupWithholdingCents`, if
 * any) and the bank for what the contractor receives (`netCents`).
 *
 * The bank is credited directly, as for a tax deposit or a remittance: each
 * contractor payment is its own bank line, so there is nothing to hold in the
 * net pay clearing account, which stays for paychecks only. The backup
 * withholding stays owed until a deposit to the IRS_945 agency clears it.
 *
 * A payment by card or payment app does not leave the bank account on the
 * payment date, so it is blocked here: the accountant records it through the
 * card's own account.
 */
export function entryForContractorPayment(payment: ContractorPayment, mapping: AccountMapping, options: EntryOptions = {}): JournalEntry {
  for (const [what, cents] of [["The amount billed", payment.grossCents], ["The backup withholding", payment.backupWithholdingCents], ["The amount paid", payment.netCents]] as const) {
    assertCents(cents, what);
    if (cents < 0) throw new PostingBlockedError("BAD_AMOUNT", `Contractor payment ${payment.paymentId}: ${what.toLowerCase()} cannot be below zero.`);
  }
  if (payment.grossCents <= 0) throw new PostingBlockedError("BAD_AMOUNT", "A contractor payment must be more than zero.");
  if (payment.grossCents - payment.backupWithholdingCents !== payment.netCents) {
    throw new PostingBlockedError(
      "PAYMENT_DOES_NOT_ADD_UP",
      `Contractor payment ${payment.paymentId}: the amount billed less backup withholding does not equal the amount paid.`,
    );
  }
  if (payment.method === "CARD_OR_PAYMENT_APP") {
    throw new PostingBlockedError(
      "NOT_A_BANK_PAYMENT",
      `Contractor payment ${payment.paymentId} was made by card or payment app, so it did not come out of the bank account. Ask the accountant to record it through the card's account.`,
    );
  }
  const ledger = new Ledger();
  ledger.add("CONTRACTOR_EXPENSE", payment.grossCents);
  ledger.add("TAX_LIABILITY:BACKUP_WH", -payment.backupWithholdingCents);
  ledger.add("BANK", -payment.netCents);
  const withheld = payment.backupWithholdingCents > 0 ? " Backup withholding was taken." : "";
  const entry: JournalEntry = {
    kind: "CONTRACTOR_PAYMENT",
    ...stampFor("CONTRACTOR_PAYMENT", payment.paymentId, payment.paidOn, options.version ?? 1),
    date: payment.paidOn,
    memo: `Contractor payment paid ${payment.paidOn}.${withheld} Payment id ${payment.paymentId}.`,
    sourceType: "contractor_payment",
    sourceId: payment.paymentId,
    version: options.version ?? 1,
    mappingVersion: mapping.version,
    reverses: null,
    lines: linesFrom(ledger, mapping, (role) => `Contractor payment ${payment.paidOn}: ${roleLabel(role)}`),
  };
  assertBalanced(entry);
  return entry;
}

export interface ContractorRun {
  runId: string;
  payday: IsoDate;
  payments: Pick<ContractorPayment, "paymentId" | "contractorId" | "grossCents" | "backupWithholdingCents" | "netCents" | "method">[];
  internationalTransfers: Pick<InternationalTransfer, "paymentId" | "contractorId" | "amountMinorUnits" | "currency">[];
}

/**
 * One balanced entry for one contractor pay run, so a run has one posting.
 * Debit: contractor expense for everything billed. Credits: backup
 * withholding owed to the IRS, and the bank. The bank part is split the way
 * it leaves the account: one line for the bank file, one for each check and
 * one for each transfer abroad, so each matches the bank feed.
 *
 * Payments by card or payment app are left out and named in `notes` by
 * count: they are recorded through the card's own account.
 */
export function entryForContractorRun(run: ContractorRun, mapping: AccountMapping, options: EntryOptions = {}): { entry: JournalEntry; notes: string[] } {
  const seen = new Set<string>();
  const once = (id: string) => {
    if (seen.has(id)) throw new PostingBlockedError("DUPLICATE_PAYMENT", `Contractor payment ${id} is listed twice.`);
    seen.add(id);
  };
  const expense: Cents[] = [];
  const withheld: Cents[] = [];
  const bankFile: Cents[] = [];
  const checks: Cents[] = [];
  const abroad: Cents[] = [];
  let elsewhere = 0;
  for (const p of run.payments) {
    once(p.paymentId);
    for (const [what, cents] of [["The amount billed", p.grossCents], ["The backup withholding", p.backupWithholdingCents], ["The amount paid", p.netCents]] as const) {
      assertCents(cents, what);
      if (cents < 0) throw new PostingBlockedError("BAD_AMOUNT", `Contractor payment ${p.paymentId}: ${what.toLowerCase()} cannot be below zero.`);
    }
    if (p.grossCents - p.backupWithholdingCents !== p.netCents) {
      throw new PostingBlockedError("PAYMENT_DOES_NOT_ADD_UP", `Contractor payment ${p.paymentId}: the amount billed less backup withholding does not equal the amount paid.`);
    }
    if (p.method === "CARD_OR_PAYMENT_APP") {
      if (p.backupWithholdingCents > 0) throw new PostingBlockedError("NOT_A_BANK_PAYMENT", `Contractor payment ${p.paymentId} was made by card or payment app but has backup withholding. Ask the accountant how to record it.`);
      elsewhere++;
      continue;
    }
    expense.push(p.grossCents);
    withheld.push(p.backupWithholdingCents);
    (p.method === "ACH" ? bankFile : p.method === "CHECK" ? checks : abroad).push(p.netCents);
  }
  // A transfer listed beside its own payment is the same money.
  const listed = new Set(run.payments.filter((p) => p.method === "INTERNATIONAL_TRANSFER").map((p) => p.contractorId));
  for (const t of run.internationalTransfers) {
    if (listed.has(t.contractorId)) continue;
    once(t.paymentId);
    if (t.currency !== "USD") {
      throw new PostingBlockedError("NOT_IN_DOLLARS", `Contractor payment ${t.paymentId} is in ${t.currency}. What it cost in dollars is only known from the bank, so ask the accountant to record this run.`);
    }
    assertCents(t.amountMinorUnits, "The amount sent");
    if (t.amountMinorUnits <= 0) throw new PostingBlockedError("BAD_AMOUNT", "A contractor payment must be more than zero.");
    expense.push(t.amountMinorUnits);
    abroad.push(t.amountMinorUnits);
  }
  if (expense.length === 0) {
    throw new PostingBlockedError("NOT_A_BANK_PAYMENT", "Everything in this run was paid by card or payment app, so nothing left the bank account. Record it through the card's account.");
  }

  const ledger = new Ledger();
  ledger.add("CONTRACTOR_EXPENSE", sumCents(expense));
  ledger.add("TAX_LIABILITY:BACKUP_WH", -sumCents(withheld));
  const bank = [
    ...[sumCents(bankFile)].map((cents) => ({ cents, what: "direct deposit file" })),
    ...checks.map((cents) => ({ cents, what: "check" })),
    ...abroad.map((cents) => ({ cents, what: "transfer abroad" })),
  ].filter((b) => b.cents !== 0);
  const about = `Contractors paid ${run.payday}`;
  const account = resolveAccounts(mapping, ["BANK"]).get("BANK")!;
  const entry: JournalEntry = {
    kind: "CONTRACTOR_RUN",
    ...stampFor("CONTRACTOR_RUN", run.runId, run.payday, options.version ?? 1),
    date: run.payday,
    memo: `Contractor pay run, paid ${run.payday}, ${expense.length} payment(s). Run id ${run.runId}.`,
    sourceType: "contractor_run",
    sourceId: run.runId,
    version: options.version ?? 1,
    mappingVersion: mapping.version,
    reverses: null,
    lines: [
      ...linesFrom(ledger, mapping, (role) => `${about}: ${roleLabel(role)}`),
      ...bank.map((b): JournalLine => ({ role: "BANK", account: { ...account }, debitCents: 0, creditCents: b.cents, description: `${about}: ${b.what}` })),
    ],
  };
  assertBalanced(entry);
  const notes = elsewhere > 0 ? [`${elsewhere} payment(s) by card or payment app are not in this entry. Record them through the card's account.`] : [];
  if (abroad.length > 0) notes.push("Any fee the bank or service charged for a transfer abroad is not in this entry.");
  return { entry, notes };
}

/**
 * The entry for contractor payments that never went out: the same lines a run
 * of only those payments would have, turned around, as the correction's own posting.
 */
export function entryForCanceledContractorPayments(run: ContractorRun, mapping: AccountMapping, options: EntryOptions = {}): { entry: JournalEntry; notes: string[] } {
  const { entry: paid, notes } = entryForContractorRun(run, mapping, options);
  const entry: JournalEntry = {
    ...paid,
    memo: `Contractor payments of ${run.payday} that never went out, ${run.payments.length + run.internationalTransfers.length} payment(s). Run id ${run.runId}.`,
    lines: paid.lines.map((l) => ({ ...l, debitCents: l.creditCents, creditCents: l.debitCents, description: `Never went out: ${l.description}` })),
  };
  assertBalanced(entry);
  return { entry, notes };
}

/**
 * The entry that cancels another: same lines, debits and credits swapped.
 * Post this, then post a replacement (version 2 and up). Never edit.
 */
export function reversalOf(entry: JournalEntry, date: IsoDate = entry.date): JournalEntry {
  if (entry.reverses !== null) {
    throw new PostingBlockedError("ALREADY_A_REVERSAL", `Entry ${entry.docNumber} is a reversal. Post a replacement instead.`);
  }
  assertIsoDate(date, "The reversal date");
  assertBalanced(entry);
  const reversal: JournalEntry = {
    ...entry,
    docNumber: `${entry.docNumber}-V`,
    idempotencyKey: `${entry.idempotencyKey}-rev`,
    date,
    memo: `Reversal of ${entry.docNumber}. ${entry.memo}`,
    reverses: entry.docNumber,
    replaces: null,
    lines: entry.lines.map((line) => ({
      ...line,
      account: { ...line.account },
      debitCents: line.creditCents,
      creditCents: line.debitCents,
      description: `Reversal: ${line.description}`,
    })),
  };
  assertBalanced(reversal);
  return reversal;
}
