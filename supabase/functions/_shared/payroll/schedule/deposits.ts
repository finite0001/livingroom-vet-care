// Deposit calendar: turns liabilities into payment tasks with due dates.

import type {
  Agency, Cents, DepositRule, DepositTask, DepositTaskStatus, FederalDepositSchedule, IsoDate, Liability,
  PaymentConfirmation, TaxAmount,
} from "../contract.ts";
import {
  addDays, firstDayOfMonth, formatDate, formatMoney, isoDate, lastDayOfMonth, maxDate, minDate,
  monthName, monthOf, nextMonth, quarterEnd, quarterOf, quarterStart, toEpochDay, weekday, yearOf,
} from "./dates.ts";
import type { Quarter } from "./dates.ts";
import { addBusinessDays, nextBusinessDay, previousBusinessDay } from "./holidays.ts";
import type { CalendarId } from "./holidays.ts";
import { depositRulesFor, form945ScheduleFromLookback } from "./rules.ts";
import type { EmployerDepositSettings } from "./types.ts";

export interface DepositCalendarInput {
  liabilities: Liability[];
  employer: EmployerDepositSettings;
  /** Payments already made, matched to tasks by taskId. */
  payments: PaymentConfirmation[];
  today: IsoDate;
}

export interface DepositCalendar {
  tasks: DepositTask[];
  /** Set when the $100,000 rule turned a monthly depositor into a semiweekly one. */
  federalScheduleChange: { becameSemiweeklyOn: IsoDate; message: string } | null;
  /** Years with backup withholding but no Form 945 lookback amount. Their deposits have no dates and no tasks. */
  needsForm945Lookback: { year: number; message: string }[];
  notes: string[];
}

type Line = TaxAmount;

interface Draft {
  agency: Agency;
  rule: DepositRule;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  periodLabel: string;
  dueDate: IsoDate;
  lines: Line[];
  how?: string;
  notes: string[];
}

function addLines(into: Line[], lines: Line[]): void {
  for (const l of lines) {
    const hit = into.find((x) => x.code === l.code);
    if (hit) hit.cents += l.cents;
    else into.push({ code: l.code, cents: l.cents });
  }
}

function total(lines: Line[]): Cents {
  return lines.reduce((s, l) => s + l.cents, 0);
}

function quarterLabel(year: number, q: Quarter): string {
  const names = ["January to March", "April to June", "July to September", "October to December"];
  return `${names[q - 1]} ${year}`;
}

function monthLabel(year: number, month: number): string {
  return `${monthName(month)} ${year}`;
}

function rangeLabel(start: IsoDate, end: IsoDate): string {
  return start === end ? formatDate(start) : `${formatDate(start)} to ${formatDate(end)}`;
}

/** Last day of the month after the quarter. */
function monthAfterQuarterEnd(year: number, q: Quarter): IsoDate {
  const n = nextMonth(year, q * 3);
  return lastDayOfMonth(n.year, n.month);
}

interface Day { payday: IsoDate; lines: Line[]; cents: Cents }

function byPayday(liabilities: Liability[], agency: Agency): Day[] {
  const map = new Map<IsoDate, Line[]>();
  for (const l of liabilities) {
    if (l.agency !== agency) continue;
    toEpochDay(l.payday);
    if (!map.has(l.payday)) map.set(l.payday, []);
    addLines(map.get(l.payday)!, l.lines);
  }
  return [...map.keys()].sort().map((payday) => {
    const lines = map.get(payday)!;
    return { payday, lines, cents: total(lines) };
  });
}

// ---------- Federal Form 941 taxes ----------

/** The semiweekly deposit period a payday falls in: Wednesday to Friday, or Saturday to Tuesday. */
export function semiweeklyPeriod(payday: IsoDate): { start: IsoDate; end: IsoDate } {
  const w = weekday(payday);
  if (w >= 3 && w <= 5) {
    const start = addDays(payday, -(w - 3));
    return { start, end: addDays(start, 2) };
  }
  const sinceSaturday = (w + 1) % 7; // Sat 0, Sun 1, Mon 2, Tue 3
  const start = addDays(payday, -sinceSaturday);
  return { start, end: addDays(start, 3) };
}

/**
 * The $100,000 next-day rule (IRS Publication 15 (2027), section 11). Tax builds up within one deposit
 * period: a calendar month, or a Wednesday-Friday or Saturday-Tuesday period, even one that crosses into a
 * new quarter. On the day the total reaches the amount it is due the next business day, counting starts
 * again, and a monthly depositor becomes a semiweekly one. Give it the paydays in order.
 */
export function nextDayRule(schedule: FederalDepositSchedule): {
  schedule: () => FederalDepositSchedule;
  /** True when this payday's tax brings the period's total to `triggerCents` or more. */
  reached: (payday: IsoDate, cents: Cents, triggerCents: Cents) => boolean;
  /** A new calendar year can start on another schedule. What built up in an open period still counts. */
  switchTo: (schedule: FederalDepositSchedule) => void;
} {
  let mode = schedule;
  let period = "";
  let built = 0;
  return {
    schedule: () => mode,
    switchTo: (next) => {
      mode = next;
    },
    reached: (payday, cents, triggerCents) => {
      const now = mode === "MONTHLY" ? firstDayOfMonth(yearOf(payday), monthOf(payday)) : semiweeklyPeriod(payday).start;
      if (now !== period) built = 0;
      period = now;
      built += cents;
      if (built < triggerCents) return false;
      built = 0;
      mode = "SEMIWEEKLY";
      return true;
    },
  };
}

interface Bucket {
  rule: "MONTHLY" | "SEMIWEEKLY";
  boundsStart: IsoDate;
  boundsEnd: IsoDate;
  dueDate: IsoDate;
  label: string;
  lines: Line[];
  firstPayday: IsoDate;
  lastPayday: IsoDate;
  /** First day of the whole deposit period, which can lie in the return period before. */
  period: IsoDate;
}

/** The monthly, semiweekly and next-day rules. A deposit never mixes two return periods. */
function federalDeposits(
  agency: "IRS_941" | "IRS_945",
  days: Day[],
  rule: ReturnType<typeof nextDayRule>,
  returnPeriod: (payday: IsoDate) => { start: IsoDate; end: IsoDate },
  startYear: (year: number) => void = () => {},
): { drafts: Draft[]; change: DepositCalendar["federalScheduleChange"] } {
  const drafts: Draft[] = [];
  const open = new Map<string, Bucket>();
  let lastYear = 0;
  let change: DepositCalendar["federalScheduleChange"] = null;

  for (const day of days) {
    if (day.cents === 0) continue;
    const year = yearOf(day.payday);
    const rules = depositRulesFor(year).federal;
    if (year !== lastYear) startYear(year);
    lastYear = year;
    let key: string;
    let fresh: Bucket;
    const mode = rule.schedule();
    if (mode === "MONTHLY") {
      const month = monthOf(day.payday);
      const n = nextMonth(year, month);
      key = `M:${year}-${month}`;
      fresh = {
        rule: "MONTHLY",
        boundsStart: firstDayOfMonth(year, month),
        boundsEnd: lastDayOfMonth(year, month),
        dueDate: nextBusinessDay(isoDate(n.year, n.month, rules.monthlyDueDay), ["IRS"]),
        label: monthLabel(year, month),
        lines: [],
        firstPayday: day.payday,
        lastPayday: day.payday,
        period: firstDayOfMonth(year, month),
      };
    } else {
      const p = semiweeklyPeriod(day.payday);
      // A period that crosses the end of a return period is split into two deposits.
      const covers = returnPeriod(day.payday);
      const start = maxDate(p.start, covers.start);
      const end = minDate(p.end, covers.end);
      key = `S:${start}`;
      fresh = {
        rule: "SEMIWEEKLY",
        boundsStart: start,
        boundsEnd: end,
        dueDate: addBusinessDays(p.end, rules.semiweeklyBusinessDaysAfterPeriod, ["IRS"]),
        label: `paydays ${rangeLabel(start, end)}`,
        lines: [],
        firstPayday: day.payday,
        lastPayday: day.payday,
        period: p.start,
      };
    }
    let bucket = open.get(key);
    if (!bucket) {
      bucket = fresh;
      open.set(key, bucket);
    }
    bucket.lastPayday = day.payday;
    addLines(bucket.lines, day.lines);

    if (rule.reached(day.payday, day.cents, rules.nextDayTriggerCents)) {
      // Everything built up in this period is due, with one deposit for each return period it falls in.
      for (const [k, b] of [...open]) {
        if (b.rule !== bucket.rule || b.period !== bucket.period) continue;
        drafts.push({
          agency,
          rule: "NEXT_DAY",
          periodStart: b.firstPayday,
          periodEnd: b.lastPayday,
          periodLabel: `paydays ${rangeLabel(b.firstPayday, b.lastPayday)}`,
          dueDate: nextBusinessDay(addDays(day.payday, 1), ["IRS"]),
          lines: b.lines,
          notes: [
            `${formatMoney(rules.nextDayTriggerCents)} or more built up in one deposit period, so this must be deposited the next business day.`,
          ],
        });
        open.delete(k);
      }
      if (mode === "MONTHLY") {
        const on = addDays(day.payday, 1);
        change = {
          becameSemiweeklyOn: on,
          message:
            `The $100,000 rule was met on ${formatDate(day.payday)}. From ${formatDate(on)} the employer is a semiweekly depositor for the rest of ${year} and all of ${year + 1}. Update the employer settings.`,
        };
      }
    }
  }

  for (const b of open.values()) {
    drafts.push({
      agency,
      rule: b.rule,
      periodStart: b.boundsStart,
      periodEnd: b.boundsEnd,
      periodLabel: b.label,
      dueDate: b.dueDate,
      lines: b.lines,
      notes: [],
    });
  }

  return { drafts, change };
}

function federal941(days: Day[], employer: EmployerDepositSettings): ReturnType<typeof federalDeposits> {
  const made = federalDeposits("IRS_941", days, nextDayRule(employer.federalDepositSchedule), (d) => {
    const q = quarterOf(d);
    return { start: quarterStart(yearOf(d), q), end: quarterEnd(yearOf(d), q) };
  });
  return { drafts: applyPayWithReturn(made.drafts, days, employer), change: made.change };
}

/**
 * Backup withholding (Form 945). Sources: Instructions for Form 945 (2026), https://www.irs.gov/instructions/i945,
 * and Publication 15 (2027), section 11, https://www.irs.gov/publications/p15. A monthly depositor who meets the
 * $100,000 rule is semiweekly for the rest of that year and all of the next. A year with no lookback amount gets
 * no dates.
 */
function federal945(days: Day[], employer: EmployerDepositSettings): { drafts: Draft[]; missing: DepositCalendar["needsForm945Lookback"] } {
  const lookback = (year: number) => employer.form945LookbackCents?.[year];
  const missing: number[] = [];
  const rule = nextDayRule("MONTHLY");
  let started: { year: number; monthly: boolean } | null = null;
  const { drafts } = federalDeposits("IRS_945", days, rule, (d) => ({ start: isoDate(yearOf(d), 1, 1), end: isoDate(yearOf(d), 12, 31) }), (year) => {
    const tripped = started !== null && started.year === year - 1 && started.monthly && rule.schedule() === "SEMIWEEKLY";
    const cents = lookback(year);
    if (cents === undefined) missing.push(year);
    const next = tripped ? "SEMIWEEKLY" : form945ScheduleFromLookback(year, cents ?? 0);
    rule.switchTo(next);
    started = { year, monthly: next === "MONTHLY" };
  });
  const yearTotals = new Map<number, Cents>();
  for (const d of days) yearTotals.set(yearOf(d.payday), (yearTotals.get(yearOf(d.payday)) ?? 0) + d.cents);
  const needs = missing.map((year) => ({
    year,
    message:
      `Backup withholding of ${formatMoney(yearTotals.get(year)!)} from ${year} is owed to the IRS, but its due dates cannot be worked out. Enter the total tax from the ${depositRulesFor(year).form945.lookbackYear} Form 945, or zero if none was filed.`,
  }));
  const dated = drafts.filter((d) => !missing.includes(yearOf(d.periodEnd)));
  for (const d of dated) {
    const { payWithReturnUnderCents: limit } = depositRulesFor(yearOf(d.periodEnd)).form945;
    if (yearTotals.get(yearOf(d.periodEnd))! < limit) {
      d.notes.push(`If this tax stays under ${formatMoney(limit)} for the whole year, it may be paid with Form 945 instead. Paying on this date is always safe.`);
    }
  }
  return { drafts: dated, missing: needs };
}

/** Under-$2,500 rule: optionally pay the quarter's tax with Form 941 instead of depositing. */
function applyPayWithReturn(drafts: Draft[], days: Day[], employer: EmployerDepositSettings): Draft[] {
  if (!employer.payFederalWithReturnWhenUnderLimit || days.length === 0) return drafts;
  const qKey = (d: IsoDate) => yearOf(d) * 4 + (quarterOf(d) - 1);
  const totals = new Map<number, Cents>();
  for (const d of days) totals.set(qKey(d.payday), (totals.get(qKey(d.payday)) ?? 0) + d.cents);
  const firstKey = Math.min(...totals.keys());

  const out: Draft[] = [];
  const quarters = new Map<number, Draft[]>();
  for (const d of drafts) {
    const k = qKey(d.periodEnd);
    if (!quarters.has(k)) quarters.set(k, []);
    quarters.get(k)!.push(d);
  }
  for (const [k, list] of quarters) {
    const year = Math.floor(k / 4);
    const q = ((k % 4) + 1) as Quarter;
    const limit = depositRulesFor(year).federal.payWithReturnUnderCents;
    const thisQuarter = totals.get(k) ?? 0;
    const prior = k - 1 >= firstKey ? (totals.get(k - 1) ?? 0) : (employer.priorQuarter941TaxCents ?? null);
    const small = thisQuarter < limit || (prior !== null && prior < limit);
    if (!small || list.some((d) => d.rule === "NEXT_DAY")) {
      out.push(...list);
      continue;
    }
    const lines: Line[] = [];
    for (const d of list) addLines(lines, d.lines);
    out.push({
      agency: "IRS_941",
      rule: "PAY_WITH_RETURN",
      periodStart: quarterStart(year, q),
      periodEnd: quarterEnd(year, q),
      periodLabel: quarterLabel(year, q),
      dueDate: nextBusinessDay(monthAfterQuarterEnd(year, q), ["IRS"]),
      lines,
      how: "Pay with Form 941 when you file it on time (EFTPS, or a check with Form 941-V)",
      notes: [
        `Form 941 tax for this quarter or the one before is under ${formatMoney(limit)}, so it may be paid with the return. If the quarter might reach ${formatMoney(limit)}, deposit on the normal schedule instead.`,
      ],
    });
  }
  return out;
}

// ---------- Federal unemployment (FUTA) ----------

function futa(days: Day[], employer: EmployerDepositSettings): Draft[] {
  const drafts: Draft[] = [];
  const years = [...new Set(days.map((d) => yearOf(d.payday)))].sort();
  years.forEach((year, index) => {
    const limit = depositRulesFor(year).federal.futaDepositOverCents;
    let carry: Line[] = [];
    let carryStart: IsoDate | null = null;
    const carriedIn = index === 0 ? (employer.futaCarriedInCents ?? 0) : 0;
    if (carriedIn > 0) {
      carry = [{ code: "FUTA", cents: carriedIn }];
      carryStart = quarterStart(year, 1);
    }
    for (const q of [1, 2, 3, 4] as Quarter[]) {
      const inQuarter = days.filter((d) => yearOf(d.payday) === year && quarterOf(d.payday) === q && d.cents !== 0);
      for (const d of inQuarter) addLines(carry, d.lines);
      if (inQuarter.length > 0 && carryStart === null) carryStart = quarterStart(year, q);
      const owed = total(carry);
      if (owed <= 0 || carryStart === null) continue;
      const due = nextBusinessDay(monthAfterQuarterEnd(year, q), ["IRS"]);
      const label = carryStart === quarterStart(year, q)
        ? quarterLabel(year, q)
        : `${rangeLabel(carryStart, quarterEnd(year, q))}`;
      if (owed > limit) {
        drafts.push({
          agency: "IRS_940",
          rule: "QUARTERLY",
          periodStart: carryStart,
          periodEnd: quarterEnd(year, q),
          periodLabel: label,
          dueDate: due,
          lines: carry,
          notes: [`Unemployment (FUTA) tax not yet deposited is over ${formatMoney(limit)}, so a deposit is required.`],
        });
        carry = [];
        carryStart = null;
      } else if (q === 4) {
        drafts.push({
          agency: "IRS_940",
          rule: "PAY_WITH_RETURN",
          periodStart: carryStart,
          periodEnd: quarterEnd(year, 4),
          periodLabel: label,
          dueDate: due,
          lines: carry,
          how: "Pay with Form 940, or deposit it through EFTPS",
          notes: [`${formatMoney(limit)} or less for the year may be paid with Form 940 instead of deposited.`],
        });
      }
      // Otherwise the small balance carries into the next quarter.
    }
  });
  return drafts;
}

// ---------- Colorado ----------

function coloradoWithholding(days: Day[], employer: EmployerDepositSettings): Draft[] {
  const groups = new Map<string, Draft>();
  for (const day of days) {
    if (day.cents === 0) continue;
    const year = yearOf(day.payday);
    const co = depositRulesFor(year).colorado;
    const cal: CalendarId[] = ["COLORADO"];
    let key: string;
    let draft: Draft;
    const base = { agency: "CO_DOR" as const, lines: [] as Line[], notes: [] as string[] };
    if (employer.coloradoWithholdingFrequency === "QUARTERLY") {
      const q = quarterOf(day.payday);
      key = `Q:${year}-${q}`;
      draft = {
        ...base, rule: "QUARTERLY",
        periodStart: quarterStart(year, q), periodEnd: quarterEnd(year, q),
        periodLabel: quarterLabel(year, q),
        dueDate: nextBusinessDay(monthAfterQuarterEnd(year, q), cal),
      };
    } else if (employer.coloradoWithholdingFrequency === "MONTHLY") {
      const month = monthOf(day.payday);
      const n = nextMonth(year, month);
      key = `M:${year}-${month}`;
      draft = {
        ...base, rule: "MONTHLY",
        periodStart: firstDayOfMonth(year, month), periodEnd: lastDayOfMonth(year, month),
        periodLabel: monthLabel(year, month),
        dueDate: nextBusinessDay(isoDate(n.year, n.month, co.monthlyDueDay), cal),
      };
    } else {
      // Saturday-to-Friday week; the last period of the year ends December 31.
      const friday = addDays(day.payday, (5 - weekday(day.payday) + 7) % 7);
      const start = maxDate(addDays(friday, -6), isoDate(year, 1, 1));
      const end = minDate(friday, isoDate(year, 12, 31));
      key = `W:${start}`;
      draft = {
        ...base, rule: "WEEKLY",
        periodStart: start, periodEnd: end,
        periodLabel: `paydays ${rangeLabel(start, end)}`,
        dueDate: addBusinessDays(end, co.weeklyBusinessDaysAfterFriday, cal),
      };
      if (end !== friday) {
        draft.notes.push("Last filing period of the year. Its due date is counted from December 31; check it against Revenue Online.");
      }
    }
    if (!groups.has(key)) groups.set(key, draft);
    addLines(groups.get(key)!.lines, day.lines);
  }
  const drafts = [...groups.values()];
  for (const d of drafts) {
    if (total(d.lines) % 100 !== 0) {
      d.notes.push("Colorado asks for withholding in whole dollars. This total has cents; check how the paychecks were rounded.");
    }
  }
  return drafts;
}

function coloradoQuarterly(days: Day[], agency: "CO_UI" | "CO_FAMLI"): Draft[] {
  const groups = new Map<string, Draft>();
  for (const day of days) {
    if (day.cents === 0) continue;
    const year = yearOf(day.payday);
    const q = quarterOf(day.payday);
    const key = `${year}-${q}`;
    if (!groups.has(key)) {
      const rule = depositRulesFor(year).colorado.weekendMovesLater[agency];
      const nominal = monthAfterQuarterEnd(year, q);
      const notes: string[] = [];
      let dueDate: IsoDate;
      if (rule === true) {
        dueDate = nextBusinessDay(nominal, ["COLORADO"]);
      } else {
        dueDate = previousBusinessDay(nominal, ["COLORADO", "BANK"]);
        if (dueDate !== nominal) {
          notes.push(
            `The official due date is ${formatDate(nominal)}, which is not a business day. Whether it moves later was not confirmed, so the business day before is used.`,
          );
        }
      }
      groups.set(key, {
        agency, rule: "QUARTERLY",
        periodStart: quarterStart(year, q), periodEnd: quarterEnd(year, q),
        periodLabel: quarterLabel(year, q), dueDate, lines: [], notes,
      });
    }
    addLines(groups.get(key)!.lines, day.lines);
  }
  return [...groups.values()];
}

// ---------- Denver occupational privilege tax (optional) ----------

function denverOpt(employer: EmployerDepositSettings): Draft[] {
  if (employer.denverOptEnabled !== true) return [];
  const s = employer.denverOpt;
  if (!s) throw new Error("Denver occupational privilege tax is switched on, but the Denver filing frequency and month counts were not given.");
  const groups = new Map<string, Draft>();
  for (const m of s.months) {
    const match = /^(\d{4})-(\d{2})$/.exec(m.month);
    if (!match) throw new Error(`Denver month must look like 2027-05, got "${m.month}".`);
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (!Number.isInteger(m.taxableEmployees) || m.taxableEmployees < 0) {
      throw new Error(`Denver taxable employee count for ${m.month} must be a whole number, zero or more.`);
    }
    const r = depositRulesFor(year).denverOpt;
    const employee = m.taxableEmployees * r.employeeMonthlyCents;
    // The business owes for each taxable employee, and at least one unit for any month with Denver activity.
    const businessUnits = m.activeInDenver || m.taxableEmployees > 0 ? Math.max(1, m.taxableEmployees) : 0;
    const business = businessUnits * r.businessMonthlyCents;
    if (employee + business === 0) continue;
    const notes = [r.note];
    if (m.taxableEmployees >= r.monthlyFilingFromLiablePeople && s.frequency !== "MONTHLY") {
      notes.push(`With ${r.monthlyFilingFromLiablePeople} or more liable people Denver requires monthly filing.`);
    }
    let key: string;
    let draft: Draft;
    if (s.frequency === "MONTHLY") {
      const n = nextMonth(year, month);
      key = `M:${m.month}`;
      draft = {
        agency: "DENVER_OPT", rule: "MONTHLY",
        periodStart: firstDayOfMonth(year, month), periodEnd: lastDayOfMonth(year, month),
        periodLabel: monthLabel(year, month),
        dueDate: nextBusinessDay(lastDayOfMonth(n.year, n.month), ["COLORADO"]),
        lines: [], notes,
      };
    } else {
      const q = (Math.floor((month - 1) / 3) + 1) as Quarter;
      key = `Q:${year}-${q}`;
      draft = {
        agency: "DENVER_OPT", rule: "QUARTERLY",
        periodStart: quarterStart(year, q), periodEnd: quarterEnd(year, q),
        periodLabel: quarterLabel(year, q),
        dueDate: nextBusinessDay(monthAfterQuarterEnd(year, q), ["COLORADO"]),
        lines: [], notes,
      };
    }
    if (!groups.has(key)) groups.set(key, draft);
    addLines(groups.get(key)!.lines, [
      { code: "DEN_OPT_EE", cents: employee },
      { code: "DEN_OPT_ER", cents: business },
    ]);
  }
  return [...groups.values()];
}

// ---------- Assembly ----------

function finish(
  draft: Draft,
  employer: EmployerDepositSettings,
  payments: PaymentConfirmation[],
  today: IsoDate,
): DepositTask {
  const channel = depositRulesFor(yearOf(draft.periodEnd)).payment[draft.agency];
  const lead = employer.leadBusinessDays?.[draft.agency] ?? channel.leadBusinessDays;
  if (!Number.isInteger(lead) || lead < 0) throw new Error(`Lead days for ${draft.agency} must be a whole number, zero or more.`);
  const settleOn = previousBusinessDay(draft.dueDate, ["BANK"]);
  const startBy = addBusinessDays(settleOn, -lead, ["BANK"]);
  const amountCents = total(draft.lines);
  const taskId = `${draft.agency}:${draft.rule}:${draft.periodStart}:${draft.periodEnd}`;
  const confirmations = payments.filter((p) => p.taskId === taskId);
  const paidCents = confirmations.reduce((s, p) => s + p.cents, 0);
  const remainingCents = Math.max(0, amountCents - paidCents);
  const amountFinal = today > draft.periodEnd;

  let status: DepositTaskStatus;
  if (remainingCents === 0) status = "PAID";
  else if (today > draft.dueDate) status = "OVERDUE";
  else if (today > startBy) status = "AT_RISK";
  else if (today === startBy) status = "START_NOW";
  else status = "UPCOMING";

  const how = draft.how ?? channel.how;
  const notes = [...draft.notes];
  if (employer.leadBusinessDays?.[draft.agency] === undefined) notes.push(channel.leadNote);
  if (!amountFinal) notes.push("This period is still open. The amount can grow with later paydays.");

  const what = `${formatMoney(remainingCents)} to ${channel.payTo} for ${draft.periodLabel}`;
  let instruction: string;
  if (status === "PAID") {
    instruction = `Paid: ${formatMoney(amountCents)} to ${channel.payTo} for ${draft.periodLabel}. Nothing to do.`;
  } else if (status === "OVERDUE") {
    instruction = `Overdue. Pay ${what} today. It was due ${formatDate(draft.dueDate)}. How: ${how}.`;
  } else if (status === "AT_RISK") {
    instruction = `Pay ${what} today. The normal start date (${formatDate(startBy)}) has passed and it is due ${formatDate(draft.dueDate)}. How: ${how}.`;
  } else {
    instruction = `Pay ${what}. Start the payment by ${formatDate(startBy)}. It is due ${formatDate(draft.dueDate)}. How: ${how}.`;
  }

  return {
    taskId, agency: draft.agency, rule: draft.rule, amountCents, lines: draft.lines,
    periodStart: draft.periodStart, periodEnd: draft.periodEnd, periodLabel: draft.periodLabel,
    dueDate: draft.dueDate, startBy, payTo: channel.payTo, how, amountFinal,
    paidCents, remainingCents, confirmations, status, instruction, notes,
  };
}

/** Every deposit the liabilities call for, with due dates, start-by dates and status. */
export function buildDepositCalendar(input: DepositCalendarInput): DepositCalendar {
  toEpochDay(input.today);
  for (const l of input.liabilities) {
    if (!Number.isInteger(l.cents) || l.cents !== l.lines.reduce((s, x) => s + x.cents, 0)) {
      throw new Error(`Liability for run ${l.runId} (${l.agency}) does not add up to its lines.`);
    }
  }
  const federal = federal941(byPayday(input.liabilities, "IRS_941"), input.employer);
  const backup = federal945(byPayday(input.liabilities, "IRS_945"), input.employer);
  const drafts: Draft[] = [
    ...federal.drafts,
    ...backup.drafts,
    ...futa(byPayday(input.liabilities, "IRS_940"), input.employer),
    ...coloradoWithholding(byPayday(input.liabilities, "CO_DOR"), input.employer),
    ...coloradoQuarterly(byPayday(input.liabilities, "CO_UI"), "CO_UI"),
    ...coloradoQuarterly(byPayday(input.liabilities, "CO_FAMLI"), "CO_FAMLI"),
    ...denverOpt(input.employer),
  ];
  const tasks = drafts
    .filter((d) => total(d.lines) > 0)
    .map((d) => finish(d, input.employer, input.payments, input.today))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.taskId.localeCompare(b.taskId));

  const known = new Set(tasks.map((t) => t.taskId));
  const notes: string[] = [];
  for (const p of input.payments) {
    if (!known.has(p.taskId)) notes.push(`A payment confirmation (${p.confirmationNumber}) does not match any task: ${p.taskId}.`);
  }
  if (federal.change) notes.push(federal.change.message);

  // Denver tasks are built from the month counts alone (only they know about
  // the business amount owed for a month with Denver work but no taxable
  // employee). Denver liabilities from paystubs are never added to a task, so
  // nothing is counted twice; they are only compared, and a difference is said.
  const denverOnStubs = input.liabilities.filter((l) => l.agency === "DENVER_OPT");
  if (denverOnStubs.length > 0) {
    if (input.employer.denverOptEnabled !== true) {
      notes.push("Paychecks carry Denver occupational privilege tax, but the Denver tax is switched off in the employer settings. No Denver payment task was made. Check the settings.");
    } else {
      for (const t of tasks.filter((x) => x.agency === "DENVER_OPT")) {
        const onStubs = denverOnStubs
          .filter((l) => l.payday >= t.periodStart && l.payday <= t.periodEnd)
          .reduce((sum, l) => sum + l.cents, 0);
        if (t.amountFinal && onStubs !== t.amountCents) {
          notes.push(
            `Denver tax for ${t.periodLabel}: the month counts give ${formatMoney(t.amountCents)} but the paychecks carry ${formatMoney(onStubs)}. The task uses the month counts. Check which is right before paying.`,
          );
        }
      }
    }
  }
  return { tasks, federalScheduleChange: federal.change, needsForm945Lookback: backup.missing, notes };
}

export interface DueList<T> {
  overdue: T[];
  /** Not yet overdue, and due or needing a start within the window. */
  dueSoon: T[];
}

/**
 * Everything unpaid or unfiled that is overdue, or is due (or must be started)
 * within the next `days` days. Works for deposit tasks and filing tasks.
 */
export function dueWithin<T extends { dueDate: IsoDate; status: string; startBy?: IsoDate }>(
  tasks: T[],
  today: IsoDate,
  days: number,
): DueList<T> {
  const horizon = addDays(today, days);
  const open = tasks.filter((t) => t.status !== "PAID" && t.status !== "FILED");
  const actBy = (t: T) => t.startBy ?? t.dueDate;
  const byDate = (a: T, b: T) => actBy(a).localeCompare(actBy(b)) || a.dueDate.localeCompare(b.dueDate);
  return {
    overdue: open.filter((t) => t.dueDate < today).sort(byDate),
    dueSoon: open.filter((t) => t.dueDate >= today && (t.dueDate <= horizon || actBy(t) <= horizon)).sort(byDate),
  };
}
