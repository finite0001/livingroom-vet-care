// Final pay for someone leaving. Colorado sets the deadline by who ended the
// job, and earned vacation must be paid out (see rules.ts for sources).

import type { Cents, EarningLine, EmployerTaxSettings, IsoDate, PriorRegularPay } from "../contract.ts";
import type { BankCalendar } from "../payments/calendar.ts";
import { mulDivRound } from "../tax/index.ts";
import { runRulesFor } from "./rules.ts";
import type { PaymentSpeed, RunPlan, StaffForRun } from "./types.ts";
import { earliestPayday, emptyPlan, engineOptions, enteredGarnishment, finish, hasGarnishment, isDate, isWholeCents, money, paydayProblems, pickDeductions, problem, sum, yearNotReady } from "./util.ts";

export type SeparationKind =
  /** Fired or laid off: the employer ended the job. */
  | "EMPLOYER_ENDED"
  /** Quit or resigned. */
  | "EMPLOYEE_ENDED";

export interface FinalPayInput {
  person: StaffForRun;
  separation: SeparationKind;
  lastDayWorked: IsoDate;
  today: IsoDate;
  /** The next regular payday on or after the last day worked. */
  nextRegularPayday: IsoDate;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  /** Wages earned and not yet paid. */
  unpaidEarnings: EarningLine[];
  /** Earned, unused vacation under the clinic's policy. Null when the clinic has no vacation policy. */
  vacation: { hours: number; hourlyRateCents: Cents } | null;
  /** Approved expenses not yet paid back. */
  reimbursementCents: Cents;
  employer: EmployerTaxSettings;
  payday?: IsoDate | null;
  paymentSpeed: PaymentSpeed;
  bankCalendar: BankCalendar;
  /** Regular deductions come out of final wages unless switched off. */
  applyBenefits?: boolean;
  applyOtherDeductions?: boolean;
  garnishmentCents?: Cents | null;
  /** Needed only when the unpaid earnings are a bonus with no regular wages. */
  lastRegularPay?: PriorRegularPay | null;
}

export interface FinalPayPlan extends RunPlan {
  /** The last day the pay may reach the person. */
  dueBy: IsoDate;
  dueRule: string;
  vacationPayoutCents: Cents;
  /** True when only a check handed over today meets the deadline. */
  payByCheckToday: boolean;
}

export function planFinalPay(input: FinalPayInput): FinalPayPlan {
  const p = input.person;
  const benefits = input.applyBenefits ?? true;
  const otherDeductions = input.applyOtherDeductions ?? true;
  const plan: FinalPayPlan = {
    ...emptyPlan("FINAL_PAY", `Final pay for ${p.label}`, {
      payrollTaxes: true,
      fitMethod: "REGULAR",
      benefits,
      otherDeductions,
      summary: "Final wages and the vacation payout are taxed together as one paycheck. Reimbursements are added on top, untaxed.",
    }),
    dueBy: input.lastDayWorked,
    dueRule: "",
    vacationPayoutCents: 0,
    payByCheckToday: false,
  };
  plan.periodStart = input.periodStart;
  plan.periodEnd = input.periodEnd;
  plan.steps = [
    "Say whether the clinic ended the job or the person quit, and their last day.",
    "Check the unpaid hours, unused vacation and any unpaid expenses.",
    "Pay by the deadline shown. If the bank is too slow, hand over a check.",
    "Give the person the unemployment notice.",
  ];
  plan.questions = [
    { id: "separation", ask: "Who ended the job?", choices: [{ value: "EMPLOYER_ENDED", label: "The clinic (fired or laid off)" }, { value: "EMPLOYEE_ENDED", label: "The person (quit or resigned)" }], defaultValue: null, help: "This sets the deadline for final pay." },
    { id: "lastDayWorked", ask: "What was their last day?", choices: null, defaultValue: null, help: "Pay is figured through this day." },
    { id: "vacationHours", ask: "How many hours of earned, unused vacation do they have?", choices: null, defaultValue: null, help: "Earned vacation must be paid out. Unused sick leave is not paid out." },
    { id: "reimbursement", ask: "Any approved expenses not yet paid back?", choices: null, defaultValue: "0", help: "Added to the final pay, untaxed." },
  ];
  if (!isDate(input.lastDayWorked) || !isDate(input.today) || !isDate(input.nextRegularPayday)) {
    plan.blocks.push(problem("BAD_DATES", "A date is missing or not valid.", "Check the last day and the next payday.", p.staffId));
    return finish(plan);
  }
  const when = paydayProblems(input.payday ?? null, input.today, input.paymentSpeed, input.bankCalendar);
  // The payday's year decides, as for every run. Final pay worked out in December can be paid in January.
  const ruleDay = when.payday !== null && isDate(when.payday) ? when.payday : input.nextRegularPayday;
  const notReady = yearNotReady(ruleDay);
  if (notReady) {
    plan.payday = when.payday;
    if (input.separation === "EMPLOYEE_ENDED") plan.dueBy = input.nextRegularPayday;
    plan.blocks.push({ ...notReady, fix: `${notReady.fix} Do not hold final pay for this: ask the CPA to work it out by hand today.` });
    return finish(plan);
  }
  const rules = runRulesFor(ruleDay);
  const fp = rules.colorado.finalPay;

  if (input.separation === "EMPLOYER_ENDED") {
    plan.dueBy = input.lastDayWorked;
    plan.dueRule = `Colorado: when the clinic ends the job, final pay is due right away. If payroll is closed at that moment, it is due within ${fp.hoursAfterPayrollNextOpens} hours of payroll's next workday starting (${fp.hoursAfterPayrollNextOpensOffSite} hours if payroll is done off site).`;
  } else {
    plan.dueBy = input.nextRegularPayday;
    plan.dueRule = "Colorado: when the person quits, final pay is due on the next regular payday.";
  }

  let vacationCents = 0;
  if (input.vacation) {
    const v = input.vacation;
    if (!(v.hours >= 0) || !Number.isFinite(v.hours) || !isWholeCents(v.hourlyRateCents) || v.hourlyRateCents < 0) {
      plan.blocks.push(problem("BAD_AMOUNT", "The vacation hours or rate are not valid.", "Enter them again.", p.staffId));
    } else {
      // Hours to the thousandth, times the rate, nearest cent, half up.
      vacationCents = mulDivRound(Math.round(v.hours * 1000), v.hourlyRateCents, 1000);
    }
  }
  plan.vacationPayoutCents = vacationCents;
  if (!isWholeCents(input.reimbursementCents) || input.reimbursementCents < 0) {
    plan.blocks.push(problem("BAD_AMOUNT", "The reimbursement amount is not valid.", "Enter it again.", p.staffId));
  }
  const earnings: EarningLine[] = input.unpaidEarnings.map((e) => ({ ...e }));
  if (vacationCents > 0) earnings.push({ kind: "PTO", hours: input.vacation!.hours, cents: vacationCents, rateCents: input.vacation!.hourlyRateCents });
  const gross = sum(earnings.map((e) => e.cents));
  if (gross === 0 && input.reimbursementCents === 0) {
    plan.warnings.push(problem("NOTHING_OWED", `${p.label} has no unpaid wages, vacation or expenses.`, "Check the hours through their last day before closing this out.", p.staffId));
  }

  plan.blocks.push(...when.blocks);
  plan.payday = when.payday;
  if (plan.blocks.length > 0 || plan.payday === null) return finish(plan);
  const payday = plan.payday;
  if (payday > plan.dueBy) {
    const checkToday = earliestPayday(input.today, { method: "CHECK" }, input.bankCalendar)!;
    if (checkToday < payday) {
      plan.payByCheckToday = true;
      plan.blocks.push(problem(
        "MISSES_DEADLINE",
        input.paymentSpeed.method === "ACH" ? `Final pay is due by ${plan.dueBy}, and a bank deposit would not arrive until ${payday}.` : `Final pay is due by ${plan.dueBy}, before the payday of ${payday}.`,
        `Pay by check, hand it over today, and use ${checkToday} as the payday.`,
        p.staffId,
      ));
      return finish(plan);
    }
    plan.warnings.push(problem(
      "ALREADY_LATE",
      `Final pay was due by ${plan.dueBy}. It is late, and Colorado can add penalties for late final pay.`,
      "Pay today and tell the CPA.",
      p.staffId,
    ));
  }

  const deductions = pickDeductions(p.regularDeductions, benefits, otherDeductions);
  if (hasGarnishment(p.regularDeductions)) {
    if (input.garnishmentCents === undefined || input.garnishmentCents === null) {
      plan.warnings.push(problem("GARNISHMENT_NOT_SET", `${p.label} has a garnishment order. Nothing is being taken for it on final pay.`, "Read the order, enter the amount to take, and tell the agency the person has left.", p.staffId));
    } else if (!isWholeCents(input.garnishmentCents) || input.garnishmentCents < 0) {
      plan.blocks.push(problem("BAD_AMOUNT", "The garnishment amount is not valid.", "Enter it again.", p.staffId));
      return finish(plan);
    } else if (input.garnishmentCents > 0) {
      deductions.push(enteredGarnishment(p.regularDeductions, input.garnishmentCents));
    }
  }
  const engine = engineOptions({ person: p, earnings, method: "AGGREGATE", flatAllowed: false, lastRegularPay: input.lastRegularPay ?? null });
  if ("problem" in engine) {
    plan.blocks.push(engine.problem);
    return finish(plan);
  }
  plan.payInputs.push({
    input: {
      staffId: p.staffId,
      payday,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      earnings,
      deductions,
      reimbursementCents: input.reimbursementCents,
      yearToDate: { ...p.yearToDate },
      profile: p.profile,
      employer: input.employer,
      supplemental: engine.supplemental,
      denverOpt: p.denverOpt ?? null,
    },
    options: engine.options,
    fitMethod: engine.fitMethod,
    note: vacationCents > 0 ? `Final wages plus ${money(vacationCents)} of earned vacation.` : "Final wages.",
  });
  if (input.vacation === null) {
    plan.warnings.push(problem("NO_VACATION_ENTERED", "No vacation payout was entered.", "If the clinic gives paid vacation, enter the earned, unused hours. They must be paid out.", p.staffId));
  }

  plan.afterwards = [
    { kind: "PAY_STAFF", what: `Pay ${p.label} by ${plan.dueBy}. The check may be given at the clinic or mailed to their last known address.`, dueBy: plan.dueBy, forms: [], source: fp.source.name },
    { kind: "NOTICE", what: `Give ${p.label} the unemployment notice at separation, on paper or by email.`, dueBy: input.lastDayWorked, forms: [fp.separationNotice.form], source: fp.separationNotice.source.name },
    { kind: "RECORD_ONLY", what: `Keep their unused sick leave balance on record. It is not paid out, and it comes back if they are rehired within ${fp.sickLeaveReinstatedIfRehiredWithinMonths} months.`, dueBy: null, forms: [], source: fp.sickLeaveSource.name },
    { kind: "TAX_DEPOSIT", what: "This payday adds to the taxes owed. Check whether a deposit is due sooner because of it.", dueBy: null, forms: [], source: null },
    { kind: "JOURNAL_ENTRY", what: "Post one journal entry for this run to the books.", dueBy: null, forms: [], source: null },
    { kind: "FILING", what: "These wages go on the quarter's Form 941 and Colorado reports, and on the person's Form W-2.", dueBy: null, forms: ["Form 941", "Form W-2"], source: null },
  ];
  return finish(plan);
}
