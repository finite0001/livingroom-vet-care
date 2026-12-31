// The one list of what to pay and file, worked out here so no screen has to.
//
// A correction may lower tax on one payday and raise it on another. Its rows are
// netted once, by run, agency and return period, as workforce.tax_credits() does
// (181600). A net below zero is that credit, and the ledger gives it; a net above
// zero is owed. Each credit is taken off once: first where it already made a
// payment smaller, then off the oldest payment still open in the same return period.

import type { Agency, DepositTask, FilingTask, Liability, PaymentConfirmation } from "../contract.ts";
import { AGENCY_NAMES, formatCents } from "../payments/index.ts";
import { supportedYears } from "../tax/index.ts";
import { buildDepositCalendar, buildFilingCalendar, formatDate } from "../schedule/index.ts";
import type { DueFiling, DuePayment, DueResponse } from "./api-types.ts";
import type { ContractorRow, EmployerRecord, LedgerRows, LiabilityRow, PayrollGateway, RecordedDeposit, RecordedFiling, StubRow } from "./db.ts";

/** The agency and short form name a filing is recorded under. */
const RECORD_AS: Record<string, { agency: string; form: string }> = {
  FORM_941: { agency: "IRS_941", form: "941" },
  FORM_940: { agency: "IRS_940", form: "940" },
  FORM_945: { agency: "IRS_945", form: "945" },
  CO_UI_REPORT: { agency: "CO_UI", form: "CO UI" },
  CO_FAMLI_REPORT: { agency: "CO_FAMLI", form: "CO FAMLI" },
  W2_EMPLOYEES: { agency: "SSA", form: "W2 EMPLOYEES" },
  W2_SSA: { agency: "SSA", form: "W2 SSA" },
  W2_COLORADO: { agency: "CO_DOR", form: "CO W2" },
  FORM_1099_NEC: { agency: "IRS_945", form: "1099-NEC" },
  DENVER_OPT_RETURN: { agency: "DENVER_OPT", form: "DENVER OPT" },
};
export const filingKind = (taskId: string) => taskId.slice(0, taskId.indexOf(":"));

export interface DueFacts {
  liabilities: LiabilityRow[];
  ledger: LedgerRows;
  employer: EmployerRecord;
  contractors: ContractorRow[];
  stubs: StubRow[];
}

/** Every return for one payday year, marked filed where a record stands. None before the first payday. */
export function filingTasks(year: number, facts: Pick<DueFacts, "employer" | "contractors"> & { paydays: string[]; filings: RecordedFiling[]; backupWithholding: boolean }, today: string): FilingTask[] {
  const paydays = [...facts.paydays].sort();
  const first = paydays.find((d) => d.startsWith(`${year}-`)) ?? (paydays.some((d) => d < `${year}-01-01`) ? `${year}-01-01` : null);
  if (!first) return [];
  const frequency = facts.employer.denverOptEnabled === true ? facts.employer.denverOptFrequency : null;
  const input = {
    year, firstPayday: first, today, // What each contractor was paid is known here for this year only, so an earlier year lists the return for anyone on file.
    hasContractors: facts.contractors.some((c) => c.active || c.paidThisYearCents > 0 || year !== Number(today.slice(0, 4))), hasBackupWithholding: facts.backupWithholding, denverOptEnabled: frequency !== null,
    ...(frequency ? { denverOpt: { frequency } } : {}),
  };
  const filed = buildFilingCalendar({ ...input, filed: [] }).flatMap((task) => {
    const record = facts.filings.find((f) => f.form === RECORD_AS[filingKind(task.taskId)].form && f.periodStart === task.periodStart && f.periodEnd === task.periodEnd);
    return record ? [{ taskId: task.taskId, filedOn: record.filedOn, confirmationNumber: record.confirmation }] : [];
  });
  return buildFilingCalendar({ ...input, filed });
}

/** Denver's head tax is worked out from how many people it was taken for in each month. */
function denverMonths(stubs: StubRow[]) {
  const months = new Map<string, Set<string>>();
  for (const { stub: s, superseded, corrected, role } of stubs) {
    if (superseded || corrected || role === "REVERSAL") continue;
    if (![...s.employeeTaxes, ...s.employerTaxes].some((t) => (t.code === "DEN_OPT_EE" || t.code === "DEN_OPT_ER") && t.cents > 0)) continue;
    const month = s.payday.slice(0, 7);
    months.set(month, (months.get(month) ?? new Set()).add(s.staffId));
  }
  return [...months].map(([month, people]) => ({ month, taxableEmployees: people.size, activeInDenver: true }));
}

/** Matches recorded payments to what they paid: the same period first, then one whose period covers it. No cent is used twice. */
function matchPayments(tasks: DepositTask[], deposits: RecordedDeposit[]): PaymentConfirmation[] {
  const left = new Map(deposits.map((d) => [d.id, d.amountCents]));
  const open = new Map(tasks.map((t) => [t.taskId, t.amountCents]));
  const out: PaymentConfirmation[] = [];
  const match = (fits: (d: RecordedDeposit, t: DepositTask) => boolean) => {
    for (const t of tasks) {
      for (const d of deposits) {
        const cents = d.agency === t.agency && fits(d, t) ? Math.min(left.get(d.id)!, open.get(t.taskId)!) : 0;
        if (cents <= 0) continue;
        left.set(d.id, left.get(d.id)! - cents);
        open.set(t.taskId, open.get(t.taskId)! - cents);
        out.push({ taskId: t.taskId, paidOn: d.paidOn, cents, confirmationNumber: d.confirmation });
      }
    }
  };
  match((d, t) => d.periodStart === t.periodStart && d.periodEnd === t.periodEnd);
  match((d, t) => d.periodStart <= t.periodStart && d.periodEnd >= t.periodEnd);
  return out;
}

type Counted = LiabilityRow & { liability: Liability };

/** Takes cents off a row: from the same taxes first, then from the largest others, so no line goes below zero. */
function lowered(row: Counted, cents: number, codes: Set<string>): Counted {
  let left = cents;
  const lines = row.liability.lines.map((l) => ({ ...l }));
  for (const l of [...lines].sort((a, b) => Number(codes.has(b.code)) - Number(codes.has(a.code)) || b.cents - a.cents)) {
    const take = Math.min(left, Math.max(0, l.cents));
    l.cents -= take;
    left -= take;
  }
  return { ...row, cents: row.cents - cents, liability: { ...row.liability, cents: row.cents - cents, lines } };
}

/** What is owed, before credits: each run's rows for one agency and return period, netted. */
function netOwed(rows: LiabilityRow[]): Counted[] {
  const groups = new Map<string, Counted[]>();
  for (const r of rows) {
    // Denver's amount is counted from the paystubs that stand, never from these rows.
    if (r.liability === null || (r.agency === "DENVER_OPT" && r.cents <= 0)) continue;
    const key = r.agency === "DENVER_OPT" ? r.id : `${r.runId} ${r.agency} ${r.returnPeriodEnd}`;
    groups.set(key, [...(groups.get(key) ?? []), r as Counted]);
  }
  return [...groups.values()].flatMap((group) => {
    const minus = group.filter((r) => r.cents < 0);
    const codes = new Set<string>(minus.flatMap((r) => r.liability.lines.filter((l) => l.cents < 0).map((l) => l.code)));
    let off = -minus.reduce((s, r) => s + r.cents, 0);
    return group.filter((r) => r.cents > 0).sort((a, b) => a.payday.localeCompare(b.payday)).map((r) => {
      const take = Math.min(off, r.cents);
      off -= take;
      return take > 0 ? lowered(r, take, codes) : r;
    }).filter((r) => r.cents > 0);
  });
}

/** Owed, but its due date cannot be worked out. `setup`: the clinic has to enter something first. */
interface Undated {
  agency: Agency;
  year: number;
  why: string;
  setup: boolean;
}

/** Tries each agency and payday year by itself, so one with no rules yet cannot hide the others. */
function undatedOf(owed: Counted[], employer: EmployerRecord, calendar: (liabilities: Liability[], year: number) => unknown): Undated[] {
  const groups = new Map<string, Counted[]>();
  for (const l of owed) {
    const key = `${l.agency} ${l.payday.slice(0, 4)}`;
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  return [...groups.values()].flatMap((rows): Undated[] => {
    const { agency, payday } = rows[0];
    const year = Number(payday.slice(0, 4));
    if ((agency === "IRS_941" && !employer.federalDepositSchedule) || (agency === "CO_DOR" && !employer.coloradoWithholdingFrequency)) {
      return [{ agency, year, setup: true, why: "Enter the tax payment schedules first." }];
    }
    try {
      calendar(rows.map((l) => l.liability), year);
      return [];
    } catch (error) {
      if (!(error instanceof Error) || error.constructor !== Error) throw error;
      return [{ agency, year, setup: false, why: error.message }];
    }
  });
}

export function buildDue(facts: DueFacts, today: string): DueResponse {
  const { employer, ledger } = facts;
  const problems: DueResponse["problems"] = [];
  const payments: DuePayment[] = [];
  const credits = ledger.credits.map((c) => ({ ...c, left: c.needsAmendedReturn ? c.usedCents : c.creditCents, applied: 0 }));
  const allOwed = netOwed(facts.liabilities);
  const calendarInput = (liabilities: Liability[], forYear: (year: number) => boolean) => ({
    liabilities, today,
    employer: {
      // A schedule nobody entered is only a stand-in here: the taxes that need it are left out below.
      federalDepositSchedule: employer.federalDepositSchedule ?? "MONTHLY", coloradoWithholdingFrequency: employer.coloradoWithholdingFrequency ?? "QUARTERLY", denverOptEnabled: employer.denverOptEnabled === true,
      form945LookbackCents: employer.form945LookbackCents,
      ...(employer.denverOptEnabled && employer.denverOptFrequency
        ? { denverOpt: { frequency: employer.denverOptFrequency, months: denverMonths(facts.stubs).filter((m) => forYear(Number(m.month.slice(0, 4)))) } } : {}),
    },
  });
  const undated = undatedOf(allOwed, employer, (rows, year) => buildDepositCalendar({ ...calendarInput(rows, (y) => rows[0].agency === "DENVER_OPT" && y === year), payments: [] }));
  const isUndated = (agency: string, year: number) => undated.some((u) => u.agency === agency && u.year === year);
  const owed = allOwed.filter((l) => !isUndated(l.agency, Number(l.payday.slice(0, 4))));
  if (undated.some((u) => u.setup)) problems.push({ message: "Needs setup: tax payment schedules. Payment dates cannot be worked out until they are entered.", setup: true });
  for (const u of undated) {
    const mine = (date: string) => date.startsWith(`${u.year}-`);
    let open = allOwed.filter((l) => l.agency === u.agency && mine(l.payday)).reduce((s, l) => s + l.cents, 0)
      - ledger.deposits.filter((d) => d.agency === u.agency && mine(d.periodEnd)).reduce((s, d) => s + d.amountCents, 0);
    for (const c of credits) {
      const cents = c.agency === u.agency && u.agency !== "DENVER_OPT" && mine(c.returnPeriodEnd) ? Math.min(c.left, Math.max(0, open)) : 0;
      c.left -= cents;
      c.applied += cents;
      open -= cents;
    }
    if (open > 0) problems.push({ message: `${formatCents(open)} is owed to ${AGENCY_NAMES[u.agency]} for paydays in ${u.year}. The due date cannot be shown yet. ${u.why}`, setup: u.setup });
  }

  if (owed.length > 0) {
    try {
      const input = calendarInput(owed.map((l) => l.liability), (y) => !isUndated("DENVER_OPT", y));
      const tasks = buildDepositCalendar({ ...input, payments: [] }).tasks;
      const paid = matchPayments(tasks, ledger.deposits);
      const covered = (t: DepositTask) => owed.filter((l) => l.agency === t.agency && l.payday >= t.periodStart && l.payday <= t.periodEnd);
      const byCredit: PaymentConfirmation[] = [];
      for (const t of [...tasks].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.periodStart.localeCompare(b.periodStart))) {
        // Denver's amount is counted from the paystubs that stand, so a correction is already in it.
        if (t.agency === "DENVER_OPT") continue;
        const returnPeriods = new Set(covered(t).map((l) => l.returnPeriodEnd));
        let open = t.amountCents - paid.filter((p) => p.taskId === t.taskId).reduce((s, p) => s + p.cents, 0);
        for (const c of credits) {
          const cents = c.agency === t.agency && returnPeriods.has(c.returnPeriodEnd) ? Math.min(c.left, open) : 0;
          if (cents <= 0) continue;
          c.left -= cents;
          c.applied += cents;
          open -= cents;
          byCredit.push({ taskId: t.taskId, paidOn: today, cents, confirmationNumber: "" });
        }
      }
      const sum = (list: PaymentConfirmation[], taskId: string) => list.filter((p) => p.taskId === taskId).reduce((s, p) => s + p.cents, 0);
      const calendar = buildDepositCalendar({ ...input, payments: [...paid, ...byCredit] });
      for (const t of calendar.tasks) {
        const creditCents = sum(byCredit, t.taskId);
        const amountCents = t.amountCents - creditCents;
        const done = t.status === "PAID";
        payments.push({
          type: "PAY", key: t.taskId, agency: t.agency, agencyName: AGENCY_NAMES[t.agency], periodStart: t.periodStart, periodEnd: t.periodEnd, periodLabel: t.periodLabel, dueDate: t.dueDate, startBy: t.startBy,
          status: t.status, done, beforeCreditsCents: t.amountCents, creditCents, amountCents, paidCents: sum(paid, t.taskId), outstandingCents: t.remainingCents, lines: t.lines, amountFinal: t.amountFinal,
          runIds: [...new Set(covered(t).map((l) => l.runId))], payTo: t.payTo, how: t.how,
          sentence: done
            ? `Paid ${AGENCY_NAMES[t.agency]} for ${t.periodLabel}: ${formatCents(amountCents)}${creditCents > 0 ? ` and ${formatCents(creditCents)} in credits` : ""}.`
            : `Pay ${formatCents(t.remainingCents)} to ${AGENCY_NAMES[t.agency]} for ${t.periodLabel} by ${formatDate(t.dueDate)}. Start by ${formatDate(t.startBy)}.`,
          notes: [...t.notes, ...(creditCents > 0 && !done ? [`${formatCents(creditCents)} less, because of an earlier correction.`] : [])],
        });
      }
      for (const { message } of calendar.needsForm945Lookback) problems.push({ message: `Needs setup: Form 945. ${message}`, setup: true });
      for (const message of calendar.notes) problems.push({ message, setup: false });
    } catch (error) {
      if (!(error instanceof Error) || error.constructor !== Error) throw error;
      problems.push({ message: error.message, setup: false });
    }
  }

  const filings: DueFiling[] = [];
  const paydays = facts.liabilities.filter((l) => l.liability !== null).map((l) => l.payday);
  const year = Number(today.slice(0, 4));
  for (const y of dueYears(today)) {
    // A later year is listed once it has a payday.
    if (y > year && !paydays.some((d) => d.startsWith(`${y}-`))) continue;
    try {
      for (const task of filingTasks(y, { ...facts, paydays, filings: ledger.filings, backupWithholding: owed.some((l) => l.agency === "IRS_945" && l.payday.startsWith(`${y}-`)) }, today)) {
        filings.push({
          type: "FILE", key: task.taskId, form: task.form, sendTo: task.sendTo, periodStart: task.periodStart, periodEnd: task.periodEnd, periodLabel: task.periodLabel, dueDate: task.dueDate, done: task.status === "FILED",
          sentence: `File ${task.form} with ${task.sendTo} for ${task.periodLabel} by ${formatDate(task.dueDate)}.`, recordAs: RECORD_AS[filingKind(task.taskId)], task,
        });
      }
    } catch (error) {
      if (!(error instanceof Error) || error.constructor !== Error) throw error;
      if (paydays.some((d) => d.startsWith(`${y}-`))) problems.push({ message: `The filing dates for ${y} are not in the app yet.`, setup: false });
    }
  }
  // From before last year, only what is still open.
  const current = (item: DuePayment | DueFiling) => !item.done || Number(item.periodEnd.slice(0, 4)) >= year - 1;
  return {
    kind: "DUE", today, payments: payments.filter(current), filings: filings.filter(current), problems,
    credits: credits.filter((c) => c.agency !== "DENVER_OPT" && c.creditCents > c.applied)
      .map((c) => ({ agency: c.agency as Agency, agencyName: AGENCY_NAMES[c.agency], returnPeriodEnd: c.returnPeriodEnd, leftCents: c.creditCents - c.applied, needsAmendedReturn: c.needsAmendedReturn })),
  };
}

/** Every year that can hold a paycheck. A payday approved in December can be in January, and an old amount stays owed. */
function dueYears(today: string): number[] {
  const year = Number(today.slice(0, 4));
  return [...new Set([...supportedYears(), year - 1, year, year + 1])].sort((a, b) => a - b);
}

export async function dueList(gateway: PayrollGateway, today: string): Promise<DueResponse> {
  const years = dueYears(today);
  const [employer, contractors, liabilities, ledgers] = await Promise.all([
    gateway.employer(), gateway.contractors(), Promise.all(years.map((y) => gateway.liabilities(y))), Promise.all(years.map((y) => gateway.ledgerRows(y))),
  ]);
  const stubs = employer.denverOptEnabled ? (await Promise.all(years.map((y) => gateway.stubsForYear(y)))).flat() : [];
  return buildDue({
    employer, contractors, stubs, liabilities: liabilities.flat(),
    ledger: { deposits: ledgers.flatMap((l) => l.deposits), filings: ledgers.flatMap((l) => l.filings), credits: ledgers.flatMap((l) => l.credits) },
  }, today);
}
