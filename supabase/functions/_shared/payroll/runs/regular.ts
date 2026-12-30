// The regular scheduled run (a thin wrapper, so every kind has the same
// shape) and skipping a scheduled run.

import type { Cents, EarningLine, EmployerTaxSettings, IsoDate } from "../contract.ts";
import { addDays } from "../schedule/dates.ts";
import { runRulesFor } from "./rules.ts";
import type { AppliedRules, RunPlan, StaffForRun } from "./types.ts";
import { emptyPlan, engineOptions, finish, isDate, isWholeCents, problem, sum, yearNotReady } from "./util.ts";

export interface RegularStaffPay extends StaffForRun {
  earnings: EarningLine[];
  reimbursementCents: Cents;
}

export interface RegularRunInput {
  periodStart: IsoDate;
  periodEnd: IsoDate;
  payday: IsoDate;
  employer: EmployerTaxSettings;
  staff: RegularStaffPay[];
}

const REGULAR_RULES: AppliedRules = {
  payrollTaxes: true,
  fitMethod: "REGULAR",
  benefits: true,
  otherDeductions: true,
  summary: "All taxes and every regular deduction apply, as on any normal paycheck.",
};

export function planRegularRun(input: RegularRunInput): RunPlan {
  const plan = emptyPlan("REGULAR", `Regular pay for ${input.periodStart} to ${input.periodEnd}`, REGULAR_RULES);
  plan.payday = input.payday;
  plan.periodStart = input.periodStart;
  plan.periodEnd = input.periodEnd;
  plan.steps = [
    "Check each person's hours and pay.",
    "Look at the totals and any warnings.",
    "Approve the run. Pay is sent on payday and the taxes are set aside.",
  ];

  if (!isDate(input.periodStart) || !isDate(input.periodEnd) || !isDate(input.payday) || input.periodEnd < input.periodStart) {
    plan.blocks.push(problem("BAD_DATES", "The pay period or payday is not a valid date.", "Check the pay schedule."));
    return finish(plan);
  }
  const notReady = yearNotReady(input.payday);
  if (notReady) {
    plan.blocks.push(notReady);
    return finish(plan);
  }
  const rules = runRulesFor(input.payday);
  if (input.payday < input.periodEnd) {
    plan.warnings.push(problem("PAYDAY_BEFORE_PERIOD_END", "Payday is before the pay period ends, so hours are being paid before they are all worked.", "Check the hours again after the period closes."));
  }
  const latest = addDays(input.periodEnd, rules.colorado.regularPay.paydayWithinDaysAfterPeriodEnd);
  if (input.payday > latest) {
    plan.warnings.push(problem(
      "PAYDAY_LATE",
      `Payday is more than ${rules.colorado.regularPay.paydayWithinDaysAfterPeriodEnd} days after the pay period closes. Colorado expects regular pay by ${latest} unless the clinic and the employee agreed otherwise.`,
      "Move the payday earlier if you can.",
    ));
  }
  if (input.staff.length === 0) {
    plan.blocks.push(problem("NOBODY_TO_PAY", "Nobody is on this pay run.", "Add at least one person, or skip the run."));
  }
  const seen = new Set<string>();
  for (const s of input.staff) {
    if (seen.has(s.staffId)) {
      plan.blocks.push(problem("LISTED_TWICE", `${s.label} is on this run twice.`, "Remove the extra line.", s.staffId));
      continue;
    }
    seen.add(s.staffId);
    if (!isWholeCents(s.reimbursementCents) || s.reimbursementCents < 0) {
      plan.blocks.push(problem("BAD_AMOUNT", `${s.label}: the reimbursement amount is not valid.`, "Enter it again.", s.staffId));
      continue;
    }
    if (sum(s.earnings.map((e) => e.cents)) === 0 && s.reimbursementCents === 0) {
      plan.warnings.push(problem("NO_PAY", `${s.label} has no pay this period.`, "Leave them off, or add their hours.", s.staffId));
    }
    const engine = engineOptions({ person: s, earnings: s.earnings, method: "AGGREGATE", flatAllowed: false, lastRegularPay: null });
    if ("problem" in engine) {
      plan.blocks.push(engine.problem);
      continue;
    }
    plan.payInputs.push({
      input: {
        staffId: s.staffId,
        payday: input.payday,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        earnings: s.earnings.map((e) => ({ ...e })),
        deductions: s.regularDeductions.map((d) => ({ ...d, lowers: [...d.lowers] })),
        reimbursementCents: s.reimbursementCents,
        yearToDate: { ...s.yearToDate },
        profile: s.profile,
        employer: input.employer,
        supplemental: engine.supplemental,
        denverOpt: s.denverOpt ?? null,
      },
      options: engine.options,
      fitMethod: engine.fitMethod,
      note: "Regular paycheck.",
    });
  }
  plan.afterwards = [
    { kind: "PAY_STAFF", what: "Send each person's net pay on payday.", dueBy: input.payday, forms: [], source: null },
    { kind: "TAX_DEPOSIT", what: "Set aside and deposit the taxes from this run on the clinic's deposit schedule.", dueBy: null, forms: [], source: null },
    { kind: "JOURNAL_ENTRY", what: "Post one journal entry for this run to the books.", dueBy: null, forms: [], source: null },
    { kind: "FILING", what: "This run's wages go on the quarter's Form 941 and Colorado reports.", dueBy: null, forms: ["Form 941"], source: null },
  ];
  return finish(plan);
}

// --- Skip a scheduled run -------------------------------------------------

export interface UnpaidWork {
  staffId: string;
  label: string;
  /** Hours worked in the period that have not been paid. */
  unpaidHours: number;
  /** Salary or other pay owed for the period that has not been paid. */
  unpaidCents: Cents;
}

export interface SkipRunInput {
  periodStart: IsoDate;
  periodEnd: IsoDate;
  payday: IsoDate;
  /** Why the run is being skipped, in the person's own words. Kept with the record. */
  reason: string;
  /** Everyone with time or salary in the period. */
  work: UnpaidWork[];
}

export interface SkipRecord {
  periodStart: IsoDate;
  periodEnd: IsoDate;
  payday: IsoDate;
  reason: string;
}

export interface SkipRunPlan extends RunPlan {
  /** What to store when the skip is confirmed. Null while blocked. */
  record: SkipRecord | null;
}

export function planSkipRun(input: SkipRunInput): SkipRunPlan {
  const plan: SkipRunPlan = {
    ...emptyPlan("SKIP", `Skip pay for ${input.periodStart} to ${input.periodEnd}`, {
      payrollTaxes: false,
      fitMethod: "NONE",
      benefits: false,
      otherDeductions: false,
      summary: "Nobody is paid, so no taxes or deductions are taken.",
    }),
    record: null,
  };
  plan.payday = input.payday;
  plan.periodStart = input.periodStart;
  plan.periodEnd = input.periodEnd;
  plan.steps = [
    "Say why this pay run is being skipped.",
    "Confirm. Nobody is paid and nothing is sent to the bank.",
  ];
  plan.questions = [{
    id: "reason",
    ask: "Why is this pay run being skipped?",
    choices: null,
    defaultValue: null,
    help: "A short note, for example: clinic not open yet. It is kept with the payroll records.",
  }];

  const reason = (input.reason ?? "").trim();
  if (reason === "") {
    plan.blocks.push(problem("NO_REASON", "A skipped run needs a reason.", "Type a short reason."));
  }
  for (const w of input.work) {
    if (w.unpaidHours > 0 || w.unpaidCents > 0) {
      plan.blocks.push(problem(
        "UNPAID_WORK",
        `${w.label} has unpaid work in this period, so the run cannot be skipped.`,
        "Run payroll for this period instead.",
        w.staffId,
      ));
    }
  }
  if (plan.blocks.length === 0) {
    plan.record = { periodStart: input.periodStart, periodEnd: input.periodEnd, payday: input.payday, reason };
    plan.afterwards = [{
      kind: "RECORD_ONLY",
      what: "Keep the skip and its reason with the payroll records. Check the filing calendar: returns can still be due in a period with no pay.",
      dueBy: null,
      forms: [],
      source: null,
    }];
  }
  return finish(plan);
}
