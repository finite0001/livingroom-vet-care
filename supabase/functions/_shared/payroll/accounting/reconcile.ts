// Reconciliation helpers. Pure.
// - Net pay clearing must be zero after a run and its payments.
// - Each agency's liability: what was accrued against what was deposited.
// - Tie-out: journal totals against paycheck totals, to the cent.

import type { Agency, Cents, Liability, Paystub, TaxCode, TaxDeposit } from "../contract.ts";
import { AGENCY_OF } from "../contract.ts";
import { quarterOf, monthOf, sumCents } from "./money.ts";
import type { JournalEntry } from "./types.ts";

export interface ClearingBalance {
  creditedCents: Cents; // net pay owed, from pay runs
  debitedCents: Cents; // net pay paid, from bank debits
  balanceCents: Cents; // credited - debited; zero when everyone is paid
  isZero: boolean;
}

/** Net debit (debits minus credits) across lines whose role passes the test. */
export function netDebit(entries: JournalEntry[], test: (role: string) => boolean): Cents {
  let total = 0;
  for (const entry of entries) {
    for (const line of entry.lines) if (test(line.role)) total += line.debitCents - line.creditCents;
  }
  return total;
}

/** Balance of one account by its name: debits minus credits. */
export function accountBalance(entries: JournalEntry[], accountName: string): Cents {
  let total = 0;
  for (const entry of entries) {
    for (const line of entry.lines) if (line.account.name === accountName) total += line.debitCents - line.creditCents;
  }
  return total;
}

/** The clearing account after the given entries (a run, its payments, any reversals). */
export function clearingBalance(entries: JournalEntry[]): ClearingBalance {
  let credited = 0;
  let debited = 0;
  for (const entry of entries) {
    for (const line of entry.lines) {
      if (line.role !== "NET_PAY_CLEARING") continue;
      credited += line.creditCents;
      debited += line.debitCents;
    }
  }
  return { creditedCents: credited, debitedCents: debited, balanceCents: credited - debited, isZero: credited === debited };
}

export type PeriodKind = "MONTH" | "QUARTER";

export interface LiabilityStatusRow {
  agency: Agency;
  period: string;
  accruedCents: Cents;
  depositedCents: Cents;
  /** accrued - deposited. Above zero: still owed. Below zero: overpaid. */
  outstandingCents: Cents;
  byCode: { code: TaxCode; accruedCents: Cents; depositedCents: Cents }[];
  depositIds: string[];
}

function depositPeriod(period: string, kind: PeriodKind): string {
  const month = /^(\d{4})-(\d{2})$/.exec(period);
  if (kind === "QUARTER" && month) return quarterOf(`${period}-01`);
  return period;
}

/**
 * Accrued against deposited, per agency and period. Liabilities fall in the
 * period of their payday. Deposits fall in the period they say they pay.
 */
export function liabilityStatus(liabilities: Liability[], deposits: TaxDeposit[], kind: PeriodKind): LiabilityStatusRow[] {
  const rows = new Map<string, LiabilityStatusRow>();
  const rowFor = (agency: Agency, period: string): LiabilityStatusRow => {
    const key = `${agency}|${period}`;
    let row = rows.get(key);
    if (!row) {
      row = { agency, period, accruedCents: 0, depositedCents: 0, outstandingCents: 0, byCode: [], depositIds: [] };
      rows.set(key, row);
    }
    return row;
  };
  const codeFor = (row: LiabilityStatusRow, code: TaxCode) => {
    let found = row.byCode.find((item) => item.code === code);
    if (!found) {
      found = { code, accruedCents: 0, depositedCents: 0 };
      row.byCode.push(found);
    }
    return found;
  };
  for (const liability of liabilities) {
    const row = rowFor(liability.agency, kind === "MONTH" ? monthOf(liability.payday) : quarterOf(liability.payday));
    row.accruedCents += liability.cents;
    for (const line of liability.lines) codeFor(row, line.code).accruedCents += line.cents;
  }
  for (const deposit of deposits) {
    const row = rowFor(deposit.agency, depositPeriod(deposit.period, kind));
    row.depositedCents += deposit.cents;
    row.depositIds.push(deposit.depositId);
    for (const line of deposit.lines) codeFor(row, line.code).depositedCents += line.cents;
  }
  const out = [...rows.values()];
  for (const row of out) {
    row.outstandingCents = row.accruedCents - row.depositedCents;
    row.byCode.sort((a, b) => a.code.localeCompare(b.code));
  }
  return out.sort((a, b) => a.period.localeCompare(b.period) || a.agency.localeCompare(b.agency));
}

export interface TieOutRow {
  label: string;
  stubCents: Cents;
  journalCents: Cents;
  differenceCents: Cents;
}

export interface TieOutReport {
  docNumber: string;
  rows: TieOutRow[];
  ok: boolean;
}

/**
 * Compares one pay-run journal to the paychecks behind it. Pass the run's
 * liabilities too and each agency's amount is checked as well.
 */
export function tieOut(stubs: Paystub[], entry: JournalEntry, liabilities: Liability[] = []): TieOutReport {
  const one = [entry];
  const starts = (prefix: string) => (role: string) => role.startsWith(prefix);
  const employeeTaxes = sumCents(stubs.flatMap((stub) => stub.employeeTaxes.map((line) => line.cents)));
  const employerTaxes = sumCents(stubs.flatMap((stub) => stub.employerTaxes.map((line) => line.cents)));
  const deductions = (garnishment: boolean) =>
    sumCents(
      stubs.flatMap((stub) =>
        stub.deductions.filter((item) => (item.kind === "GARNISHMENT") === garnishment).map((item) => item.cents)),
    );
  const pairs: [string, Cents, Cents][] = [
    ["Gross wages", sumCents(stubs.map((stub) => stub.grossCents)), netDebit(one, starts("WAGES:"))],
    ["Employer taxes", employerTaxes, netDebit(one, starts("EMPLOYER_TAX_EXPENSE:"))],
    ["Reimbursements", sumCents(stubs.map((stub) => stub.reimbursementCents)), netDebit(one, (role) => role === "REIMBURSEMENTS")],
    ["Taxes owed (employee and employer)", employeeTaxes + employerTaxes, -netDebit(one, starts("TAX_LIABILITY:"))],
    ["Deductions owed", deductions(false), -netDebit(one, starts("DEDUCTIONS_PAYABLE:"))],
    ["Garnishments owed", deductions(true), -netDebit(one, (role) => role === "GARNISHMENTS_PAYABLE")],
    ["Net pay", sumCents(stubs.map((stub) => stub.netCents)), -netDebit(one, (role) => role === "NET_PAY_CLEARING")],
  ];
  const rows: TieOutRow[] = pairs.map(([label, stubCents, journalCents]) => ({
    label,
    stubCents,
    journalCents,
    differenceCents: journalCents - stubCents,
  }));
  const agencies = [...new Set(liabilities.map((item) => item.agency))].sort();
  for (const agency of agencies) {
    const owed = sumCents(liabilities.filter((item) => item.agency === agency).map((item) => item.cents));
    const journal = -netDebit(one, (role) => role.startsWith("TAX_LIABILITY:") && AGENCY_OF[role.split(":")[1] as TaxCode] === agency);
    rows.push({ label: `Owed to ${agency}`, stubCents: owed, journalCents: journal, differenceCents: journal - owed });
  }
  return { docNumber: entry.docNumber, rows, ok: rows.every((row) => row.differenceCents === 0) };
}
