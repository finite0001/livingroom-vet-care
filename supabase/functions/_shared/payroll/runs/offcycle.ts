// An off-cycle run: pay outside the regular schedule. The person picks a
// reason, who to pay, the work period and a payday; everything else has a
// default they can change.

import type { Cents, EarningLine, EmployerTaxSettings, IsoDate, PriorRegularPay } from "../contract.ts";
import type { BankCalendar } from "../payments/calendar.ts";
import { addDays } from "../schedule/dates.ts";
import { runRulesFor } from "./rules.ts";
import type { AfterTask, AppliedRules, PaymentSpeed, PlannedPay, Problem, Question, RunPlan, StaffForRun, WorkPeriod } from "./types.ts";
import { emptyPlan, engineOptions, enteredGarnishment, finish, hasGarnishment, isDate, isWholeCents, paydayProblems, pickDeductions, problem, sum, yearNotReady } from "./util.ts";

export type OffCycleReason = "FIX_MISTAKE" | "EXTRA_PAY" | "OTHER";
export type OtherPayType = "REIMBURSEMENT" | "ADVANCE" | "MISSED_WAGES";

export const OFF_CYCLE_REASONS: { value: OffCycleReason; label: string; help: string }[] = [
  { value: "FIX_MISTAKE", label: "Fix a mistake", help: "Someone was paid too little and needs the rest now." },
  { value: "EXTRA_PAY", label: "Extra pay", help: "A bonus or commission, apart from regular pay." },
  { value: "OTHER", label: "Other", help: "A reimbursement, an advance, or regular wages that were missed." },
];

export interface OffCycleDefaults {
  benefits: boolean;
  otherDeductions: boolean;
  payrollTaxes: boolean;
  fitMethod: "REGULAR" | "AGGREGATE" | "NONE";
  why: string;
}

/** The starting answers for each reason. The person can change the two deduction switches. */
export function offCycleDefaults(reason: OffCycleReason, otherType: OtherPayType | null): OffCycleDefaults {
  if (reason === "EXTRA_PAY") {
    return { benefits: false, otherDeductions: false, payrollTaxes: true, fitMethod: "AGGREGATE", why: "Extra pay is taxed together with the last regular paycheck, and regular deductions are left off so a bonus is not cut twice." };
  }
  if (reason === "FIX_MISTAKE") {
    return { benefits: false, otherDeductions: false, payrollTaxes: true, fitMethod: "REGULAR", why: "The regular paycheck already took this period's deductions, so they are left off the make-up pay." };
  }
  if (otherType === "REIMBURSEMENT") {
    return { benefits: false, otherDeductions: false, payrollTaxes: false, fitMethod: "NONE", why: "A reimbursement pays back money the person spent for the clinic. It is not wages, so nothing is taken out." };
  }
  if (otherType === "ADVANCE") {
    return { benefits: false, otherDeductions: false, payrollTaxes: true, fitMethod: "REGULAR", why: "An advance is wages paid early, so taxes are taken now. Deductions wait for the regular paycheck." };
  }
  return { benefits: true, otherDeductions: true, payrollTaxes: true, fitMethod: "REGULAR", why: "Missed regular wages are paid just as the regular paycheck would have been, deductions included." };
}

export interface OffCyclePerson extends StaffForRun {
  /** Wages to pay. Empty for a reimbursement. */
  earnings: EarningLine[];
  reimbursementCents: Cents;
  /**
   * Garnishment to take from this payment, entered by a person who has read
   * the order. Regular garnishment amounts are never copied onto off-cycle pay.
   */
  garnishmentCents?: Cents | null;
  /**
   * The person's most recent regular paycheck, for taxing a bonus together
   * with it. Needed when the pay is a BONUS line with no regular wages. If
   * other bonuses were already paid in the same pay period, include them
   * (see PriorRegularPay).
   */
  lastRegularPay?: PriorRegularPay | null;
}

export interface OffCycleInput {
  reason: OffCycleReason;
  /** Needed when the reason is OTHER. */
  otherType?: OtherPayType | null;
  /** The run and the paychecks that were short, at least one a person. Needed when the reason is FIX_MISTAKE. */
  fixes?: { runId: string; stubIds: string[] } | null;
  /** Optional name for the run. */
  name?: string | null;
  people: OffCyclePerson[];
  workPeriod: WorkPeriod;
  /** Today's date, passed in. */
  today: IsoDate;
  /** Null means "as soon as possible". */
  payday?: IsoDate | null;
  paymentSpeed: PaymentSpeed;
  bankCalendar: BankCalendar;
  employer: EmployerTaxSettings;
  /** Leave a switch out to use the default for the reason. */
  applyBenefits?: boolean;
  applyOtherDeductions?: boolean;
  /** For an advance: true when the person signed an agreement to have it taken from later pay. */
  advanceAgreementSigned?: boolean;
}

export interface OffCyclePlan extends RunPlan {
  reason: OffCycleReason;
  otherType: OtherPayType | null;
  earliestPayday: IsoDate | null;
  defaults: OffCycleDefaults;
}

/** How far ahead a custom work period may end. */
export const CUSTOM_PERIOD_MAX_DAYS_AHEAD = 365;

const REASON_NAME: Record<string, string> = {
  FIX_MISTAKE: "Make-up pay",
  EXTRA_PAY: "Extra pay",
  REIMBURSEMENT: "Reimbursement",
  ADVANCE: "Pay advance",
  MISSED_WAGES: "Missed wages",
};

export function workPeriodProblems(period: WorkPeriod, today: IsoDate): Problem[] {
  if (!isDate(period.periodStart) || !isDate(period.periodEnd)) {
    return [problem("BAD_PERIOD", "The work period dates are not valid.", "Pick the dates again.")];
  }
  if (period.periodEnd < period.periodStart) {
    return [problem("BAD_PERIOD", "The work period ends before it starts.", "Swap the dates.")];
  }
  if (!period.regular && period.periodEnd > addDays(today, CUSTOM_PERIOD_MAX_DAYS_AHEAD)) {
    return [problem("PERIOD_TOO_FAR_AHEAD", "The work period ends more than a year from today.", "Pick an end date within a year.")];
  }
  return [];
}

export function planOffCycleRun(input: OffCycleInput): OffCyclePlan {
  const otherType = input.reason === "OTHER" ? input.otherType ?? null : null;
  const defaults = offCycleDefaults(input.reason, otherType);
  const wages = defaults.payrollTaxes;
  const benefits = wages ? input.applyBenefits ?? defaults.benefits : false;
  const otherDeductions = wages ? input.applyOtherDeductions ?? defaults.otherDeductions : false;
  const applies: AppliedRules = {
    payrollTaxes: wages,
    fitMethod: defaults.fitMethod,
    benefits,
    otherDeductions,
    summary: defaults.why,
  };
  const label = REASON_NAME[otherType ?? input.reason] ?? "Extra payday";
  const name = (input.name ?? "").trim() || `${label} for ${input.workPeriod.periodStart} to ${input.workPeriod.periodEnd}`;
  const plan: OffCyclePlan = {
    ...emptyPlan("OFF_CYCLE", name, applies),
    reason: input.reason,
    otherType,
    earliestPayday: null,
    defaults,
  };
  plan.periodStart = input.workPeriod.periodStart;
  plan.periodEnd = input.workPeriod.periodEnd;
  plan.steps = [
    "Pick the reason.",
    "Pick who to pay and how much.",
    "Pick the work period it is for.",
    "Pick the payday. The earliest possible day is filled in.",
    "Check the totals, then approve.",
  ];
  plan.questions = offCycleQuestions(input.reason, otherType, defaults);

  if (input.reason === "OTHER" && otherType === null) {
    plan.blocks.push(problem("NO_TYPE", "Say what kind of pay this is.", "Pick reimbursement, advance, or missed wages."));
  }
  if (input.reason === "FIX_MISTAKE" && !(input.fixes?.runId && input.fixes.stubIds.length > 0)) {
    plan.blocks.push(problem("NO_ORIGINAL_PAYCHECK", "The paycheck this makes up for is not named.", "Pick the paycheck that was short, or start from Fix a payroll mistake."));
  }
  plan.blocks.push(...workPeriodProblems(input.workPeriod, input.today));

  const when = paydayProblems(input.payday ?? null, input.today, input.paymentSpeed, input.bankCalendar);
  plan.blocks.push(...when.blocks);
  plan.payday = when.payday;
  plan.earliestPayday = when.earliest;
  if (plan.blocks.length > 0 || plan.payday === null) return finish(plan);
  const payday = plan.payday;
  const notReady = yearNotReady(payday);
  if (notReady) {
    plan.blocks.push(notReady);
    return finish(plan);
  }

  if (input.people.length === 0) {
    plan.blocks.push(problem("NOBODY_TO_PAY", "Nobody was picked.", "Pick at least one person."));
  }
  const seen = new Set<string>();
  for (const p of input.people) {
    if (seen.has(p.staffId)) {
      plan.blocks.push(problem("LISTED_TWICE", `${p.label} is listed twice.`, "Remove the extra line.", p.staffId));
      continue;
    }
    seen.add(p.staffId);
    const gross = sum(p.earnings.map((e) => e.cents));
    if (!isWholeCents(p.reimbursementCents) || p.reimbursementCents < 0 || p.earnings.some((e) => !isWholeCents(e.cents))) {
      plan.blocks.push(problem("BAD_AMOUNT", `${p.label}: an amount is not valid.`, "Enter the amounts again.", p.staffId));
      continue;
    }
    if (!wages && gross !== 0) {
      plan.blocks.push(problem("WAGES_ON_REIMBURSEMENT", `${p.label}: a reimbursement run cannot include wages.`, "Take the wages off, or pick a different reason.", p.staffId));
      continue;
    }
    if (gross <= 0 && p.reimbursementCents === 0) {
      plan.blocks.push(problem("NOTHING_TO_PAY", `${p.label} has nothing to pay on this run.`, "Enter an amount or take them off.", p.staffId));
      continue;
    }
    const deductions = pickDeductions(p.regularDeductions, benefits, otherDeductions);
    if (wages && hasGarnishment(p.regularDeductions)) {
      if (p.garnishmentCents === undefined || p.garnishmentCents === null) {
        plan.warnings.push(problem(
          "GARNISHMENT_NOT_SET",
          `${p.label} has a garnishment order. Nothing is being taken for it on this payment.`,
          "Read the order. Most orders cover all pay, so enter the amount to take from this payment, or enter 0 if it does not apply.",
          p.staffId,
        ));
      } else if (!isWholeCents(p.garnishmentCents) || p.garnishmentCents < 0) {
        plan.blocks.push(problem("BAD_AMOUNT", `${p.label}: the garnishment amount is not valid.`, "Enter it again.", p.staffId));
        continue;
      } else if (p.garnishmentCents > 0) {
        deductions.push(enteredGarnishment(p.regularDeductions, p.garnishmentCents));
      }
    }
    const engine = engineOptions({ person: p, earnings: p.earnings, method: "AGGREGATE", flatAllowed: false, lastRegularPay: p.lastRegularPay ?? null });
    if ("problem" in engine) {
      plan.blocks.push(engine.problem);
      continue;
    }
    const planned: PlannedPay = {
      input: {
        staffId: p.staffId,
        payday,
        periodStart: input.workPeriod.periodStart,
        periodEnd: input.workPeriod.periodEnd,
        earnings: p.earnings.map((e) => ({ ...e })),
        deductions,
        reimbursementCents: p.reimbursementCents,
        yearToDate: { ...p.yearToDate },
        profile: p.profile,
        employer: input.employer,
        supplemental: engine.supplemental,
        denverOpt: p.denverOpt ?? null,
      },
      options: engine.options,
      fitMethod: engine.fitMethod,
      note: defaults.why,
    };
    plan.payInputs.push(planned);
  }

  if (otherType === "ADVANCE") {
    const rules = runRulesFor(payday);
    if (input.advanceAgreementSigned !== true) {
      plan.blocks.push(problem(
        "ADVANCE_NEEDS_AGREEMENT",
        "An advance can be taken back from later pay only with a signed written agreement.",
        "Have the person sign an agreement that says how much comes out of which paychecks, then tick the box.",
      ));
    }
    plan.warnings.push(problem(
      "ADVANCE_PAYBACK",
      "The advance is taxed now. When it is taken back, lower that paycheck's wages by the same amount in the same calendar year, and never below minimum wage.",
      "Ask the CPA before carrying an advance past December 31.",
    ));
    plan.afterwards.push({
      kind: "CPA_REVIEW",
      what: "Tell the CPA an advance was paid and when it will be taken back.",
      dueBy: null,
      forms: [],
      source: rules.colorado.deductions.source.name,
    });
  }
  plan.afterwards.push(...offCycleAfterwards(payday, wages));
  return finish(plan);
}

function offCycleAfterwards(payday: IsoDate, wages: boolean): AfterTask[] {
  const tasks: AfterTask[] = [
    { kind: "PAY_STAFF", what: "Send each person's pay on the payday chosen.", dueBy: payday, forms: [], source: null },
    { kind: "JOURNAL_ENTRY", what: "Post one journal entry for this run to the books.", dueBy: null, forms: [], source: null },
  ];
  if (wages) {
    tasks.push(
      { kind: "TAX_DEPOSIT", what: "This payday adds to the taxes owed. Check whether a deposit is due sooner because of it.", dueBy: null, forms: [], source: null },
      { kind: "FILING", what: "These wages go on the quarter's Form 941 and Colorado reports for the payday's quarter.", dueBy: null, forms: ["Form 941"], source: null },
    );
  }
  return tasks;
}

function offCycleQuestions(reason: OffCycleReason, otherType: OtherPayType | null, defaults: OffCycleDefaults): Question[] {
  const yesNo = [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }];
  const questions: Question[] = [
    { id: "reason", ask: "Why are you running this payroll?", choices: OFF_CYCLE_REASONS.map((r) => ({ value: r.value, label: r.label })), defaultValue: reason, help: "This sets sensible starting answers for the rest." },
  ];
  if (reason === "OTHER") {
    questions.push({
      id: "otherType",
      ask: "What kind of pay is it?",
      choices: [
        { value: "MISSED_WAGES", label: "Regular wages that were missed" },
        { value: "REIMBURSEMENT", label: "A reimbursement" },
        { value: "ADVANCE", label: "An advance on future pay" },
      ],
      defaultValue: otherType,
      help: "Reimbursements are not taxed. Missed wages and advances are.",
    });
  }
  questions.push(
    { id: "people", ask: "Who are you paying, and how much?", choices: null, defaultValue: null, help: "Pick one or more people and enter each amount." },
    { id: "workPeriod", ask: "Which work period is this for?", choices: [{ value: "regular", label: "A regular pay period" }, { value: "custom", label: "Other dates" }], defaultValue: "regular", help: "Other dates can end up to a year from today." },
    { id: "payday", ask: "When should they be paid?", choices: null, defaultValue: null, help: "The earliest day the money can arrive is filled in for you." },
    { id: "name", ask: "Name this run (optional)", choices: null, defaultValue: "", help: "Shown in the pay history so it is easy to find later." },
  );
  if (defaults.payrollTaxes) {
    questions.push(
      { id: "applyBenefits", ask: "Take retirement and health deductions from this pay?", choices: yesNo, defaultValue: defaults.benefits ? "yes" : "no", help: defaults.why },
      { id: "applyOtherDeductions", ask: "Take the person's other regular deductions from this pay?", choices: yesNo, defaultValue: defaults.otherDeductions ? "yes" : "no", help: "Garnishments are never copied. If someone has one, you will be asked for the amount." },
    );
  }
  return questions;
}
