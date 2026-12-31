// Small helpers shared by the planners. Pure.

import type { Cents, Deduction, EarningLine, IsoDate, PayResult, Paystub, PriorRegularPay, SupplementalWithholding, TaxCode, TaxLine, YearToDate } from "../contract.ts";
import { coSuiTaxableWagesCents, EMPLOYEE_TAX_CODES, EMPLOYER_TAX_CODES } from "../contract.ts";
import { addBankingDays, bankingDay } from "../payments/calendar.ts";
import type { BankCalendar } from "../payments/calendar.ts";
import { formatMoney, toEpochDay } from "../schedule/dates.ts";
import type { CalculateOptions } from "../tax/index.ts";
import { hasRunRules } from "./rules.ts";
import type { AppliedRules, PaymentSpeed, PlannedPay, Problem, RunKind, RunPlan, StaffForRun } from "./types.ts";

export const money = formatMoney;

export function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

export function isWholeCents(v: unknown): v is Cents {
  return typeof v === "number" && Number.isSafeInteger(v);
}

export function isDate(v: unknown): v is IsoDate {
  if (typeof v !== "string") return false;
  try {
    toEpochDay(v);
    return true;
  } catch {
    return false;
  }
}

export function yearOfDate(date: IsoDate): number {
  return Number(date.slice(0, 4));
}

/** "2027-Q2" */
export function quarterKey(date: IsoDate): string {
  return `${date.slice(0, 4)}-Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;
}

export function problem(code: string, message: string, fix: string | null = null, about: string | null = null): Problem {
  return { code, message, fix, about };
}

/**
 * Nothing paid yet this year, with the taxes withheld so far not known (the
 * engine then rounds each paycheck on its own and says so). Use `zeroYtd()`
 * for a year that is known to start at zero on every tax.
 */
export const ZERO_YTD: YearToDate = {
  grossCents: 0,
  socialSecurityWagesCents: 0,
  medicareWagesCents: 0,
  futaWagesCents: 0,
  coSuiWagesCents: 0,
  coFamliWagesCents: 0,
  supplementalWagesCents: 0,
  taxCents: {},
};

/** Nothing paid yet this year, and every tax known to be zero. */
export function zeroYtd(): YearToDate {
  const taxCents: Partial<Record<TaxCode, Cents>> = {};
  for (const code of [...EMPLOYEE_TAX_CODES, ...EMPLOYER_TAX_CODES]) taxCents[code] = 0;
  return { ...ZERO_YTD, taxCents };
}

function wagesOn(lines: TaxLine[], code: TaxCode): Cents {
  return lines.find((l) => l.code === code)?.taxableWagesCents ?? 0;
}

/** Earning kinds the IRS treats as supplemental wages. The same list the tax engine uses. */
export function isSupplemental(e: EarningLine): boolean {
  return e.kind === "BONUS" || e.kind === "COMMISSION";
}

/** What one paycheck adds to the year-to-date totals: wages, and tax by code. A reversal adds negative amounts. */
export function ytdFrom(pay: Pick<PayResult, "grossCents" | "earnings" | "employeeTaxes" | "employerTaxes">): YearToDate {
  const taxCents: Partial<Record<TaxCode, Cents>> = {};
  for (const l of [...pay.employeeTaxes, ...pay.employerTaxes]) taxCents[l.code] = (taxCents[l.code] ?? 0) + l.cents;
  return {
    grossCents: pay.grossCents,
    socialSecurityWagesCents: wagesOn(pay.employeeTaxes, "SS_EE"),
    medicareWagesCents: wagesOn(pay.employeeTaxes, "MED_EE"),
    futaWagesCents: wagesOn(pay.employerTaxes, "FUTA"),
    coSuiWagesCents: coSuiTaxableWagesCents(pay.employerTaxes),
    coFamliWagesCents: wagesOn(pay.employeeTaxes, "CO_FAMLI_EE"),
    supplementalWagesCents: sum(pay.earnings.filter(isSupplemental).map((e) => e.cents)),
    taxCents,
  };
}

/**
 * `a` plus (or minus) `b`. What is not known stays not known: the bonus total
 * is null when either side's is, and a tax appears in the result only when
 * `a` has it (a tax missing from `b` counts as no change).
 */
export function addYtd(a: YearToDate, b: YearToDate, sign: 1 | -1 = 1): YearToDate {
  const taxCents: Partial<Record<TaxCode, Cents>> = {};
  for (const code of Object.keys(a.taxCents) as TaxCode[]) {
    taxCents[code] = (a.taxCents[code] ?? 0) + sign * (b.taxCents[code] ?? 0);
  }
  return {
    grossCents: a.grossCents + sign * b.grossCents,
    socialSecurityWagesCents: a.socialSecurityWagesCents + sign * b.socialSecurityWagesCents,
    medicareWagesCents: a.medicareWagesCents + sign * b.medicareWagesCents,
    futaWagesCents: a.futaWagesCents + sign * b.futaWagesCents,
    coSuiWagesCents: a.coSuiWagesCents + sign * b.coSuiWagesCents,
    coFamliWagesCents: a.coFamliWagesCents + sign * b.coFamliWagesCents,
    supplementalWagesCents: a.supplementalWagesCents === null || b.supplementalWagesCents === null ? null : a.supplementalWagesCents + sign * b.supplementalWagesCents,
    taxCents,
  };
}

export function sameYtd(a: YearToDate, b: YearToDate): boolean {
  const codes = (y: YearToDate) => (Object.keys(y.taxCents) as TaxCode[]).sort();
  return a.grossCents === b.grossCents
    && a.socialSecurityWagesCents === b.socialSecurityWagesCents
    && a.medicareWagesCents === b.medicareWagesCents
    && a.futaWagesCents === b.futaWagesCents
    && a.coSuiWagesCents === b.coSuiWagesCents
    && a.coFamliWagesCents === b.coFamliWagesCents
    && a.supplementalWagesCents === b.supplementalWagesCents
    && codes(a).join() === codes(b).join()
    && codes(a).every((c) => a.taxCents[c] === b.taxCents[c]);
}

/** Every money total on a set of paychecks, for comparing two histories to the cent. */
export interface PayTotals {
  grossCents: Cents;
  netCents: Cents;
  reimbursementCents: Cents;
  deductionsCents: Cents;
  taxCents: Record<string, Cents>;
  taxableWagesCents: Record<string, Cents>;
}

export function totalsOf(pays: PayResult[]): PayTotals {
  const out: PayTotals = { grossCents: 0, netCents: 0, reimbursementCents: 0, deductionsCents: 0, taxCents: {}, taxableWagesCents: {} };
  for (const p of pays) {
    out.grossCents += p.grossCents;
    out.netCents += p.netCents;
    out.reimbursementCents += p.reimbursementCents;
    out.deductionsCents += sum(p.deductions.map((d) => d.cents));
    for (const l of [...p.employeeTaxes, ...p.employerTaxes]) {
      out.taxCents[l.code] = (out.taxCents[l.code] ?? 0) + l.cents;
      out.taxableWagesCents[l.code] = (out.taxableWagesCents[l.code] ?? 0) + l.taxableWagesCents;
    }
  }
  return out;
}

/** True when two paychecks have the same money on every line. Ids and dates are not compared. */
export function sameMoney(a: PayResult, b: PayResult): boolean {
  return JSON.stringify(moneyShape(a)) === JSON.stringify(moneyShape(b));
}

function moneyShape(p: PayResult): unknown {
  const lines = (xs: TaxLine[]) => xs.map((l) => [l.code, l.taxableWagesCents, l.cents]);
  return [
    p.grossCents,
    p.netCents,
    p.reimbursementCents,
    p.earnings.map((e) => [e.kind, e.hours, e.cents]),
    p.deductions.map((d) => [d.kind, d.label, d.cents]),
    lines(p.employeeTaxes),
    lines(p.employerTaxes),
  ];
}

/** Banking days from `today` the money needs. Null when the bank calendar does not cover the dates. */
export function earliestPayday(today: IsoDate, speed: PaymentSpeed, calendar: BankCalendar): IsoDate | null {
  if (speed.method === "CHECK") return today;
  if (!Number.isInteger(speed.bankingDaysNeeded) || speed.bankingDaysNeeded < 0) {
    throw new Error("bankingDaysNeeded must be a whole number, zero or more.");
  }
  if (speed.bankingDaysNeeded === 0) {
    const answer = bankingDay(today, calendar);
    if (answer === "UNKNOWN") return null;
    return answer === "YES" ? today : addBankingDays(today, 1, calendar);
  }
  return addBankingDays(today, speed.bankingDaysNeeded, calendar);
}

/** Checks a chosen payday against the earliest one the payment speed allows. */
export function paydayProblems(
  payday: IsoDate | null,
  today: IsoDate,
  speed: PaymentSpeed,
  calendar: BankCalendar,
): { payday: IsoDate | null; earliest: IsoDate | null; blocks: Problem[] } {
  const earliest = earliestPayday(today, speed, calendar);
  const blocks: Problem[] = [];
  if (earliest === null) {
    blocks.push(problem("CALENDAR_NOT_COVERED", "The bank holiday calendar does not reach far enough to pick a payday.", "Add next year's bank holidays in settings."));
    return { payday, earliest, blocks };
  }
  const chosen = payday ?? earliest;
  if (!isDate(chosen)) {
    blocks.push(problem("BAD_PAYDAY", "The payday is not a real date.", "Pick a payday."));
  } else if (chosen < earliest) {
    blocks.push(problem(
      "PAYDAY_TOO_SOON",
      `The money cannot arrive by ${chosen}. The earliest payday is ${earliest}.`,
      speed.method === "ACH" ? `Pick ${earliest} or later, or pay by check.` : `Pick ${earliest} or later.`,
    ));
  } else if (speed.method === "ACH" && bankingDay(chosen, calendar) !== "YES") {
    blocks.push(problem("PAYDAY_NOT_BANKING_DAY", `${chosen} is not a banking day, so a bank payment cannot land then.`, "Pick a weekday that is not a bank holiday."));
  }
  return { payday: chosen, earliest, blocks };
}

/** The block for a payday in a year whose tax tables and rules are not in the app, or null. */
export function yearNotReady(payday: IsoDate): Problem | null {
  if (hasRunRules(payday)) return null;
  const year = payday.slice(0, 4);
  return problem("TAX_YEAR_NOT_READY", `The ${year} tax tables and pay rules have not been added yet.`, `Add and check the ${year} tables first.`);
}

/** Keeps a person's regular deductions by the two switches. Garnishments are never copied (see offcycle.ts). */
export function pickDeductions(regular: Deduction[], benefits: boolean, other: boolean): Deduction[] {
  return regular
    .filter((d) => {
      if (d.kind === "GARNISHMENT") return false;
      const isBenefit = d.kind === "RETIREMENT_PRETAX" || d.kind === "HEALTH_PRETAX";
      return isBenefit ? benefits : other;
    })
    .map((d) => ({ ...d, lowers: [...d.lowers] }));
}

/** The garnishment entered for one payment, held to the limit on the person's order. With several orders, the highest limit; one that states none lifts it. An order with no answer stays unanswered, so the tax engine refuses it. */
export function enteredGarnishment(regular: Deduction[], cents: number): Deduction {
  const orders = regular.filter((d) => d.kind === "GARNISHMENT");
  const answered = orders.length > 0 && orders.every((d) => d.noPercentageLimit === true || typeof d.maxDisposableBasisPoints === "number");
  const none = answered && orders.some((d) => d.noPercentageLimit === true);
  return {
    kind: "GARNISHMENT", label: "Garnishment", cents, lowers: [],
    ...(none ? { noPercentageLimit: true } : answered ? { maxDisposableBasisPoints: Math.max(...orders.map((d) => d.maxDisposableBasisPoints!)) } : {}),
    ...(orders.length === 1 && orders[0].payeeRef ? { payeeRef: orders[0].payeeRef } : {}),
  };
}

export function hasGarnishment(regular: Deduction[]): boolean {
  return regular.some((d) => d.kind === "GARNISHMENT");
}

export function emptyPlan(kind: RunKind, name: string, applies: AppliedRules): RunPlan {
  return {
    kind,
    name,
    ok: true,
    payday: null,
    periodStart: null,
    periodEnd: null,
    payInputs: [],
    applies,
    blocks: [],
    warnings: [],
    afterwards: [],
    steps: [],
    questions: [],
  };
}

export function finish<T extends RunPlan>(plan: T): T {
  plan.ok = plan.blocks.length === 0;
  return plan;
}

/** A reversal: the same paycheck with every amount negated, linked to the one it reverses. */
export function negateStub(stub: Paystub, ids: { stubId: string; runId: string }): Paystub {
  const neg = (lines: TaxLine[]): TaxLine[] => lines.map((l) => ({ code: l.code, taxableWagesCents: -l.taxableWagesCents, cents: -l.cents }));
  return {
    ...stub,
    stubId: ids.stubId,
    runId: ids.runId,
    earnings: stub.earnings.map((e) => ({ ...e, hours: e.hours === null ? null : -e.hours, cents: -e.cents })),
    grossCents: -stub.grossCents,
    deductions: stub.deductions.map((d) => ({ ...d, lowers: [...d.lowers], cents: -d.cents })),
    employeeTaxes: neg(stub.employeeTaxes),
    employerTaxes: neg(stub.employerTaxes),
    reimbursementCents: -stub.reimbursementCents,
    netCents: -stub.netCents,
    warnings: [`Reversal of the paycheck of ${stub.payday}.`],
  };
}

/**
 * The bonus method for one paycheck, as the tax engine's input takes it. The
 * engine owns every rate; this only chooses the method it requires:
 * - no bonus or commission line: nothing to choose;
 * - bonus with regular wages on the same check: one payment (or the flat rate);
 * - bonus alone: the flat rate when allowed, otherwise combined with the last
 *   regular paycheck, which must then be given.
 */
export function engineOptions(args: {
  person: Pick<StaffForRun, "staffId" | "label">;
  earnings: EarningLine[];
  method: "AGGREGATE" | "FLAT";
  /** True when income tax was withheld from this person's regular wages this calendar year or last. */
  flatAllowed: boolean;
  lastRegularPay: PriorRegularPay | null;
}): { supplemental: SupplementalWithholding | null; options: CalculateOptions; fitMethod: PlannedPay["fitMethod"] } | { problem: Problem } {
  const { person } = args;
  const options: CalculateOptions = {};
  const bonus = sum(args.earnings.filter(isSupplemental).map((e) => e.cents));
  if (bonus === 0) return { supplemental: null, options, fitMethod: "REGULAR" };
  const regular = sum(args.earnings.map((e) => e.cents)) - bonus;
  if (args.method === "FLAT") {
    if (!args.flatAllowed) {
      return { problem: problem(
        "FLAT_RATE_NOT_ALLOWED",
        `${person.label}: the flat rate cannot be used, because no federal income tax was taken from their regular wages this year or last.`,
        "Use the default: tax it together with regular pay.",
        person.staffId,
      ) };
    }
    return { supplemental: { method: "FLAT_RATE", incomeTaxWithheldFromRegularWages: true }, options, fitMethod: "FLAT_SUPPLEMENTAL" };
  }
  if (regular > 0) return { supplemental: { method: "AGGREGATE" }, options, fitMethod: "AGGREGATE" };
  if (!args.lastRegularPay) {
    return { problem: problem(
      "NO_REGULAR_PAY_TO_COMBINE",
      `${person.label} has no earlier regular paycheck to figure the tax on this extra pay with.`,
      "Pay it on their next regular paycheck instead.",
      person.staffId,
    ) };
  }
  return { supplemental: { method: "AGGREGATE", aggregateWith: { ...args.lastRegularPay } }, options, fitMethod: "AGGREGATE" };
}
