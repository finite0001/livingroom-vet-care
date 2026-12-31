// Report data for the accountant. Pure: these return rows, not files.
// The payroll register is per-person detail and stays in the app; it is
// keyed by staff id and never holds an SSN or bank number.

import type { Cents, DeductionKind, EarningKind, IsoDate, Liability, Paystub, TaxCode } from "../contract.ts";
import { OVERTIME_PREMIUM_KINDS } from "../contract.ts";
import type { StaffPayrollInfo, TaxDeposit } from "../contract.ts";
import { sumCents } from "./money.ts";
import type { LiabilityStatusRow, PeriodKind } from "./reconcile.ts";
import { liabilityStatus } from "./reconcile.ts";
import type { JournalEntry } from "./types.ts";
import { PostingBlockedError } from "./types.ts";

export interface RegisterRow {
  runId: string;
  stubId: string;
  staffId: string;
  payday: IsoDate;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  hours: number;
  earnings: Partial<Record<EarningKind, Cents>>;
  grossCents: Cents;
  employeeTaxes: Partial<Record<TaxCode, Cents>>;
  employeeTaxCents: Cents;
  deductions: Partial<Record<DeductionKind, Cents>>;
  deductionCents: Cents;
  reimbursementCents: Cents;
  netCents: Cents;
  employerTaxes: Partial<Record<TaxCode, Cents>>;
  employerTaxCents: Cents;
  tablesVersion: string;
}

export interface PayrollRegister {
  rows: RegisterRow[];
  totals: Omit<RegisterRow, "runId" | "stubId" | "staffId" | "payday" | "periodStart" | "periodEnd" | "tablesVersion">;
}

function addInto<K extends string>(target: Partial<Record<K, Cents>>, key: K, cents: Cents): void {
  target[key] = (target[key] ?? 0) + cents;
}

/** Gross to net for every paycheck, with totals. */
export function payrollRegister(stubs: Paystub[]): PayrollRegister {
  const totals: PayrollRegister["totals"] = {
    hours: 0, earnings: {}, grossCents: 0, employeeTaxes: {}, employeeTaxCents: 0, deductions: {},
    deductionCents: 0, reimbursementCents: 0, netCents: 0, employerTaxes: {}, employerTaxCents: 0,
  };
  const ordered = [...stubs].sort(
    (a, b) => a.payday.localeCompare(b.payday) || a.staffId.localeCompare(b.staffId) || a.stubId.localeCompare(b.stubId),
  );
  const rows = ordered.map((stub) => {
    const row: RegisterRow = {
      runId: stub.runId, stubId: stub.stubId, staffId: stub.staffId, payday: stub.payday,
      periodStart: stub.periodStart, periodEnd: stub.periodEnd,
      hours: 0, earnings: {}, grossCents: stub.grossCents, employeeTaxes: {}, employeeTaxCents: 0,
      deductions: {}, deductionCents: 0, reimbursementCents: stub.reimbursementCents, netCents: stub.netCents,
      employerTaxes: {}, employerTaxCents: 0, tablesVersion: stub.tablesVersion,
    };
    for (const line of stub.earnings) {
      // Overtime hours are counted once, on the base line.
      if (!OVERTIME_PREMIUM_KINDS.includes(line.kind)) row.hours += line.hours ?? 0;
      addInto(row.earnings, line.kind, line.cents);
      addInto(totals.earnings, line.kind, line.cents);
    }
    for (const line of stub.employeeTaxes) {
      addInto(row.employeeTaxes, line.code, line.cents);
      addInto(totals.employeeTaxes, line.code, line.cents);
      row.employeeTaxCents += line.cents;
    }
    for (const line of stub.employerTaxes) {
      addInto(row.employerTaxes, line.code, line.cents);
      addInto(totals.employerTaxes, line.code, line.cents);
      row.employerTaxCents += line.cents;
    }
    for (const line of stub.deductions) {
      addInto(row.deductions, line.kind, line.cents);
      addInto(totals.deductions, line.kind, line.cents);
      row.deductionCents += line.cents;
    }
    totals.hours += row.hours;
    totals.grossCents += row.grossCents;
    totals.employeeTaxCents += row.employeeTaxCents;
    totals.deductionCents += row.deductionCents;
    totals.reimbursementCents += row.reimbursementCents;
    totals.netCents += row.netCents;
    totals.employerTaxCents += row.employerTaxCents;
    return row;
  });
  return { rows, totals };
}

export interface TaxLiabilityReport {
  periodKind: PeriodKind;
  rows: LiabilityStatusRow[];
  accruedCents: Cents;
  depositedCents: Cents;
  outstandingCents: Cents;
}

/** Tax owed and paid, by agency and period. */
export function taxLiabilityReport(liabilities: Liability[], deposits: TaxDeposit[], periodKind: PeriodKind): TaxLiabilityReport {
  const rows = liabilityStatus(liabilities, deposits, periodKind);
  const accruedCents = sumCents(rows.map((row) => row.accruedCents));
  const depositedCents = sumCents(rows.map((row) => row.depositedCents));
  return { periodKind, rows, accruedCents, depositedCents, outstandingCents: accruedCents - depositedCents };
}

export interface GlDetailRow {
  account: string;
  accountType: string;
  date: IsoDate;
  docNumber: string;
  description: string;
  debitCents: Cents;
  creditCents: Cents;
  /** Running debits minus credits for this account, in date order. */
  balanceCents: Cents;
}

/** Every journal line, grouped by account, with a running balance. */
export function generalLedgerDetail(entries: JournalEntry[]): GlDetailRow[] {
  const rows: GlDetailRow[] = [];
  for (const entry of entries) {
    for (const line of entry.lines) {
      rows.push({
        account: line.account.name, accountType: line.account.type, date: entry.date, docNumber: entry.docNumber,
        description: line.description, debitCents: line.debitCents, creditCents: line.creditCents, balanceCents: 0,
      });
    }
  }
  rows.sort((a, b) => a.account.localeCompare(b.account) || a.date.localeCompare(b.date) || a.docNumber.localeCompare(b.docNumber));
  let account: string | null = null;
  let balance = 0;
  for (const row of rows) {
    if (row.account !== account) {
      account = row.account;
      balance = 0;
    }
    balance += row.debitCents - row.creditCents;
    row.balanceCents = balance;
  }
  return rows;
}

/** Workers' compensation settings. All of it is configuration. */
export interface WorkersCompConfig {
  /** Job class code for each staff id. */
  classOf: Record<string, string>;
  /** A label for each class code. Codes come from the insurance policy. */
  classLabels: Record<string, string>;
  /**
   * Earning kinds left out of reportable pay. The usual rule leaves out the
   * overtime premium (the extra half) and keeps the straight-time part.
   */
  excludedEarningKinds: EarningKind[];
  /** True once the accountant or insurer has confirmed the rule above. */
  ruleConfirmed: boolean;
}

/** Both overtime premium kinds: the federal one and the Colorado-only one. */
export const DEFAULT_WORKERS_COMP_EXCLUSIONS: EarningKind[] = [...OVERTIME_PREMIUM_KINDS];

/** The job class for each staff id, from the contract's staff records. People with no class are left out, and so block the report. */
export function workersCompClassOf(staff: StaffPayrollInfo[]): Record<string, string> {
  const classOf: Record<string, string> = {};
  for (const person of staff) if (person.workersCompClass) classOf[person.staffId] = person.workersCompClass;
  return classOf;
}

export interface WorkersCompRow {
  classCode: string;
  classLabel: string;
  staffCount: number;
  grossCents: Cents;
  overtimePremiumCents: Cents;
  excludedCents: Cents;
  /** Gross pay less the excluded kinds. Reimbursements are never included. */
  reportableCents: Cents;
}

export interface WorkersCompReport {
  from: IsoDate;
  to: IsoDate;
  rows: WorkersCompRow[];
  totals: Omit<WorkersCompRow, "classCode" | "classLabel">;
  needsConfirmation: boolean;
  notes: string[];
}

/** Pay by job class for the workers' compensation audit. */
export function workersCompReport(stubs: Paystub[], config: WorkersCompConfig): WorkersCompReport {
  const unclassified = [...new Set(stubs.filter((stub) => !config.classOf[stub.staffId]).map((stub) => stub.staffId))];
  if (unclassified.length > 0) {
    throw new PostingBlockedError(
      "NO_JOB_CLASS",
      `Cannot build the report yet. ${unclassified.length} staff member(s) have no job class: ${unclassified.sort().join(", ")}.`,
    );
  }
  const byClass = new Map<string, WorkersCompRow & { staff: Set<string> }>();
  for (const stub of stubs) {
    const code = config.classOf[stub.staffId];
    let row = byClass.get(code);
    if (!row) {
      row = {
        classCode: code, classLabel: config.classLabels[code] ?? "", staffCount: 0, grossCents: 0,
        overtimePremiumCents: 0, excludedCents: 0, reportableCents: 0, staff: new Set(),
      };
      byClass.set(code, row);
    }
    row.staff.add(stub.staffId);
    for (const line of stub.earnings) {
      row.grossCents += line.cents;
      if (OVERTIME_PREMIUM_KINDS.includes(line.kind)) row.overtimePremiumCents += line.cents;
      if (config.excludedEarningKinds.includes(line.kind)) row.excludedCents += line.cents;
    }
  }
  const rows: WorkersCompRow[] = [...byClass.values()]
    .sort((a, b) => a.classCode.localeCompare(b.classCode))
    .map(({ staff, ...row }) => ({ ...row, staffCount: staff.size, reportableCents: row.grossCents - row.excludedCents }));
  const dates = stubs.map((stub) => stub.payday).sort();
  const excluded = config.excludedEarningKinds.length > 0 ? config.excludedEarningKinds.join(", ") : "nothing";
  const notes = [
    `Left out of reportable pay: ${excluded}. Reimbursements are not pay and are not included.`,
    "Pre-tax deductions do not lower reportable pay.",
  ];
  if (!config.ruleConfirmed) {
    notes.push("Not confirmed yet. The accountant or insurer must confirm the class codes and what is left out before this is used.");
  }
  return {
    from: dates[0] ?? "",
    to: dates[dates.length - 1] ?? "",
    rows,
    totals: {
      staffCount: new Set(stubs.map((stub) => stub.staffId)).size,
      grossCents: sumCents(rows.map((row) => row.grossCents)),
      overtimePremiumCents: sumCents(rows.map((row) => row.overtimePremiumCents)),
      excludedCents: sumCents(rows.map((row) => row.excludedCents)),
      reportableCents: sumCents(rows.map((row) => row.reportableCents)),
    },
    needsConfirmation: !config.ruleConfirmed,
    notes,
  };
}
