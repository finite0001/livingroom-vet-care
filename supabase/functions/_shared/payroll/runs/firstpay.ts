// First pay for a new hire who started part-way through a pay period.
// Hourly staff need nothing special: they are paid for the hours worked.
// Salaried staff get part of the period's salary, by a stated method.

import type { Cents, EarningLine, EmployerTaxSettings, IsoDate } from "../contract.ts";
import { addDays, toEpochDay, weekday } from "../schedule/dates.ts";
import { mulDivRound } from "../tax/index.ts";
import { runRulesFor } from "./rules.ts";
import type { RunPlan, StaffForRun } from "./types.ts";
import { emptyPlan, engineOptions, finish, isDate, isWholeCents, money, problem, yearNotReady } from "./util.ts";

/**
 * WORKDAYS: scheduled workdays from the start date to the period end,
 * divided by scheduled workdays in the whole period. CALENDAR_DAYS: the
 * same with every day counted. This is the clinic's pay policy, not a legal
 * value; the method used is written on the result.
 */
export type ProrationMethod = "WORKDAYS" | "CALENDAR_DAYS";

export interface Proration {
  method: ProrationMethod;
  daysPaid: number;
  daysInPeriod: number;
  cents: Cents;
  /** One sentence for the pay stub and the screen. */
  explain: string;
}

/** Part of one period's salary for someone who started on `firstDay`. Nearest cent, half up. */
export function prorateSalary(args: {
  periodSalaryCents: Cents;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  firstDay: IsoDate;
  method: ProrationMethod;
  /** Days of the week the person is scheduled, 0 = Sunday. Default Monday to Friday. */
  workWeekdays?: number[];
}): Proration {
  const { periodSalaryCents, periodStart, periodEnd, firstDay, method } = args;
  if (!isWholeCents(periodSalaryCents) || periodSalaryCents < 0) throw new Error("The salary for the period must be a whole number of cents, zero or more.");
  if (toEpochDay(periodEnd) < toEpochDay(periodStart)) throw new Error("The pay period ends before it starts.");
  if (firstDay > periodEnd) throw new Error("The start date is after this pay period.");
  const workdays = args.workWeekdays ?? [1, 2, 3, 4, 5];
  const counts = (d: IsoDate): boolean => method === "CALENDAR_DAYS" || workdays.includes(weekday(d));
  let daysInPeriod = 0;
  let daysPaid = 0;
  for (let d = periodStart; d <= periodEnd; d = addDays(d, 1)) {
    if (!counts(d)) continue;
    daysInPeriod++;
    if (d >= firstDay) daysPaid++;
  }
  if (daysInPeriod === 0) throw new Error("The pay period has no workdays to count.");
  const cents = mulDivRound(periodSalaryCents, daysPaid, daysInPeriod);
  const unit = method === "WORKDAYS" ? "workdays" : "days";
  return {
    method,
    daysPaid,
    daysInPeriod,
    cents,
    explain: `${daysPaid} of ${daysInPeriod} ${unit} in the period: ${money(periodSalaryCents)} x ${daysPaid} / ${daysInPeriod} = ${money(cents)}.`,
  };
}

export interface FirstPayInput {
  person: StaffForRun;
  startDate: IsoDate;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  payday: IsoDate;
  employer: EmployerTaxSettings;
  pay:
    | { kind: "SALARY"; periodSalaryCents: Cents; method?: ProrationMethod; workWeekdays?: number[] }
    | { kind: "HOURLY"; earnings: EarningLine[] };
  /** True when the Colorado new-hire report has already been sent. */
  newHireReported: boolean;
}

export interface FirstPayPlan extends RunPlan {
  proration: Proration | null;
}

export function planFirstPay(input: FirstPayInput): FirstPayPlan {
  const p = input.person;
  const plan: FirstPayPlan = {
    ...emptyPlan("FIRST_PAY", `First pay for ${p.label}`, {
      payrollTaxes: true,
      fitMethod: "REGULAR",
      benefits: true,
      otherDeductions: true,
      summary: "A normal paycheck with all taxes. Salaried staff are paid for the part of the period they worked.",
    }),
    proration: null,
  };
  plan.payday = input.payday;
  plan.periodStart = input.periodStart;
  plan.periodEnd = input.periodEnd;
  plan.steps = [
    "Check the start date.",
    "For salaried staff, check the part-period amount. For hourly staff, check the hours.",
    "Approve with the regular run, or on its own.",
    "Send the Colorado new-hire report if it has not gone yet.",
  ];
  plan.questions = [
    { id: "startDate", ask: "What was their first day of work?", choices: null, defaultValue: null, help: "Pay starts from this day." },
    { id: "method", ask: "How should a part period of salary be figured?", choices: [{ value: "WORKDAYS", label: "By workdays (usual)" }, { value: "CALENDAR_DAYS", label: "By calendar days" }], defaultValue: "WORKDAYS", help: "Only asked for salaried staff. Use the same method for everyone." },
  ];
  if (![input.startDate, input.periodStart, input.periodEnd, input.payday].every(isDate) || input.periodEnd < input.periodStart) {
    plan.blocks.push(problem("BAD_DATES", "A date is missing or not valid.", "Check the start date and the pay period.", p.staffId));
    return finish(plan);
  }
  const notReady = yearNotReady(input.payday);
  if (notReady) {
    plan.blocks.push(notReady);
    return finish(plan);
  }
  const rules = runRulesFor(input.payday);
  if (input.startDate > input.periodEnd) {
    plan.blocks.push(problem("NOT_STARTED", `${p.label} starts after this pay period ends.`, "Pay them in the period they start in.", p.staffId));
    return finish(plan);
  }

  let earnings: EarningLine[];
  if (input.pay.kind === "SALARY") {
    if (input.startDate <= input.periodStart) {
      earnings = [{ kind: "SALARY", hours: null, cents: input.pay.periodSalaryCents }];
    } else {
      plan.proration = prorateSalary({
        periodSalaryCents: input.pay.periodSalaryCents,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        firstDay: input.startDate,
        method: input.pay.method ?? "WORKDAYS",
        workWeekdays: input.pay.workWeekdays,
      });
      earnings = [{ kind: "SALARY", hours: null, cents: plan.proration.cents }];
      plan.warnings.push(problem("PRORATED", `${p.label} started part-way through the period. ${plan.proration.explain}`, null, p.staffId));
    }
  } else {
    earnings = input.pay.earnings.map((e) => ({ ...e }));
    if (earnings.length === 0) plan.blocks.push(problem("NO_HOURS", `${p.label} has no hours entered.`, "Enter the hours worked since their start date.", p.staffId));
  }
  if (p.regularDeductions.length > 0 && plan.proration) {
    plan.warnings.push(problem("FULL_DEDUCTIONS", "Regular deductions are taken in full from this part-period paycheck.", "Change them for this paycheck if the benefit starts later.", p.staffId));
  }
  const engine = engineOptions({ person: p, earnings, method: "AGGREGATE", flatAllowed: false, lastRegularPay: null });
  if ("problem" in engine) plan.blocks.push(engine.problem);
  if (plan.blocks.length > 0 || "problem" in engine) return finish(plan);

  plan.payInputs.push({
    input: {
      staffId: p.staffId,
      payday: input.payday,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      earnings,
      deductions: p.regularDeductions.map((d) => ({ ...d, lowers: [...d.lowers] })),
      reimbursementCents: 0,
      yearToDate: { ...p.yearToDate },
      profile: p.profile,
      employer: input.employer,
      supplemental: engine.supplemental,
      denverOpt: p.denverOpt ?? null,
    },
    options: engine.options,
    fitMethod: engine.fitMethod,
    note: plan.proration ? `First paycheck, part period. ${plan.proration.explain}` : "First paycheck.",
  });
  plan.afterwards = [
    { kind: "PAY_STAFF", what: `Pay ${p.label} on payday.`, dueBy: input.payday, forms: [], source: null },
    { kind: "TAX_DEPOSIT", what: "Set aside and deposit the taxes on the clinic's deposit schedule.", dueBy: null, forms: [], source: null },
    { kind: "JOURNAL_ENTRY", what: "Post the journal entry for the run this paycheck is on.", dueBy: null, forms: [], source: null },
  ];
  if (!input.newHireReported) {
    const nh = rules.colorado.newHire;
    plan.afterwards.push({
      kind: "NEW_HIRE_REPORT",
      what: `Report ${p.label} to the Colorado State Directory of New Hires within ${nh.daysToReport} days of their first day.`,
      dueBy: addDays(input.startDate, nh.daysToReport),
      forms: ["Colorado new-hire report"],
      source: nh.source.name,
    });
  }
  return finish(plan);
}
