// What the "More pay options" screens ask and what they freeze. The rules,
// steps and questions come from the planners in the shared runs module; this
// file only turns the answers into the request each planner reads.
import { availableRunKinds, mistakeOptions, type MenuContext, type RunKindOption } from "../../../../../supabase/functions/_shared/payroll/runs/menu.ts";
import { planExtraPayRun } from "../../../../../supabase/functions/_shared/payroll/runs/extra.ts";
import { planOffCycleRun } from "../../../../../supabase/functions/_shared/payroll/runs/offcycle.ts";
import { planFinalPay } from "../../../../../supabase/functions/_shared/payroll/runs/final.ts";
import { planFirstPay } from "../../../../../supabase/functions/_shared/payroll/runs/firstpay.ts";
import { planNonUsContractorPay, planUsContractorPay } from "../../../../../supabase/functions/_shared/payroll/runs/contractors.ts";
import { planExternalPay } from "../../../../../supabase/functions/_shared/payroll/runs/external.ts";
import { planSkipRun } from "../../../../../supabase/functions/_shared/payroll/runs/regular.ts";
import type { RunKind, RunPlan, Question } from "../../../../../supabase/functions/_shared/payroll/runs/types.ts";
import { bankCalendar } from "../../../../../supabase/functions/_shared/payroll/server/calendar.ts";
import { supportedYears } from "../../../../../supabase/functions/_shared/payroll/tax/index.ts";
import { hasRunRules, runRulesYears } from "../../../../../supabase/functions/_shared/payroll/runs/rules.ts";
import { toCents, todayInDenver } from "./model.ts";
import { plain } from "../words.ts";

export { availableRunKinds, hasRunRules, mistakeOptions };

/**
 * The date to judge pay options and setup by: today, or once this year has no tax tables (December before the first year in the
 * app), 1 January of the next year that does. The exact rules are then chosen by the payday the person picks.
 */
export function rulesDate(today = todayInDenver()): string {
  const year = Number(today.slice(0, 4));
  const next = supportedYears().filter((y) => y >= year && runRulesYears().includes(y)).sort((a, b) => a - b)[0];
  return next === undefined || next === year ? today : `${next}-01-01`;
}

interface EmployerFacts {
  needs_setup?: string[];
  settings?: Record<string, unknown> | null;
  co_sui_rates?: { component: string; effective_from: string; effective_to?: string | null }[];
}
/** `needs_setup` is worked out for today. For a later date, drop what is saved and in force by then. */
export function missingOn(employer: EmployerFacts, on: string, today = todayInDenver()): string[] {
  const needs = employer.needs_setup ?? [];
  if (on <= today) return needs;
  const s = employer.settings;
  const starts = typeof s?.effective_from === "string" ? s.effective_from : "";
  return needs.filter((code) => {
    const component = /^CO_SUI_(\w+)_RATE$/.exec(code)?.[1];
    if (component) return !employer.co_sui_rates?.some((r) => r.component === component && r.effective_from <= on && (!r.effective_to || r.effective_to >= on));
    const field = { FAMLI_EMPLOYER_SHARE: "famli_employer_share_paid", DENVER_OPT: "denver_opt_enabled", DENVER_OPT_FREQUENCY: "denver_opt_frequency" }[code] ?? code.toLowerCase();
    return !starts || starts > on || s?.[field] == null;
  });
}
export type { MenuContext, RunKind, RunKindOption, Question };

export const NO_LEAD_DAYS = "Needs setup: how many business days the bank needs before payday.";
/** `leadDays` is the bank's notice from payment setup. It is never guessed. */
export function paymentSpeed(method: string, leadDays: number | null = null) {
  if (method === "CHECK") return { method: "CHECK" } as const;
  if (leadDays == null) throw new Error(NO_LEAD_DAYS);
  return { method: "ACH", bankingDaysNeeded: leadDays } as const;
}

const SETUP_WORDS: Record<string, string> = {
  FEDERAL_DEPOSIT_SCHEDULE: "federal deposit schedule",
  PAY_PERIODS_PER_YEAR: "pay periods a year",
  FAMLI_EMPLOYER_SHARE: "Colorado family leave employer share",
  CO_WITHHOLDING_FREQUENCY: "Colorado withholding schedule",
  DENVER_OPT: "Denver tax answer",
  DENVER_OPT_FREQUENCY: "Denver tax schedule",
  EIN: "employer ID number",
  CO_WITHHOLDING_ACCOUNT: "Colorado withholding account",
  CO_UI_ACCOUNT: "Colorado unemployment account",
  CO_FAMLI_ACCOUNT: "Colorado family leave account",
  CO_SUI_BASE_RATE: "unemployment base rate",
  CO_SUI_SUPPORT_RATE: "unemployment support rate",
  CO_SUI_SOLVENCY_RATE: "extra unemployment rate (on your rate notice)",
};
export const setupWords = (codes: string[]) => codes.map((c) => SETUP_WORDS[c] ?? c.toLowerCase().replace(/_/g, " "));

export interface Period {
  id: string;
  starts_on: string;
  ends_on: string;
  payday?: string | null;
  submitted?: boolean;
}
export interface Contractor {
  contractor_id: string;
  name: string;
  outside_us: boolean;
  active: boolean;
  entity_type: string;
  tax_form: string | null;
  tin_status: string;
  gave_ssn: boolean;
  first_work_date: string | null;
  new_hire_reported: boolean;
  paid_this_year_cents: number;
  year_totals: { year: number; paid_cents: number; pending_cents: number; pending: { payday: string; reportableCents: number }[] }[];
  account: { accountId: string; last4: string; fingerprint: string } | null;
}

export function earliestPayday(method: string, today = todayInDenver(), leadDays: number | null = null): string {
  if (method !== "CHECK" && leadDays == null) return "";
  const plan = planUsContractorPay({
    contractor: blankUs, lines: [], paymentId: "x", destination: { method: "CHECK", account: null }, today, payday: null,
    paymentSpeed: paymentSpeed(method, leadDays), bankCalendar: bankCalendar(),
  });
  return plan.payday ?? today;
}

const blankUs = {
  contractorId: "", label: "", w9OnFile: false, tinStatus: "MISSING" as const, isCorporation: false, gaveSocialSecurityNumber: false,
  paidYearToDateCents: 0, firstWorkDate: null, newHireReported: false,
};
const noPeriod = { periodStart: "", periodEnd: "", regular: false };

/** The planner's own steps and questions for a kind, before anything is filled in. */
export function guide(kind: RunKind, options: { flatAllowed?: boolean; reason?: string; otherType?: string | null } = {}): { steps: string[]; questions: Question[] } {
  // Wording only: a fixed date inside the rule year keeps the answers independent of the day.
  const today = "2027-03-01";
  const calendar = bankCalendar();
  // Only the steps and questions are wanted here, so the number of days does not matter.
  const speed = paymentSpeed("ACH", 1);
  const person = { staffId: "", label: "", profile: null as never, yearToDate: null as never, regularDeductions: [] };
  const employer = null as never;
  const planners: Partial<Record<RunKind, () => RunPlan>> = {
    OFF_CYCLE: () =>
      planOffCycleRun({ reason: (options.reason ?? "OTHER") as never, otherType: (options.otherType ?? "MISSED_WAGES") as never, people: [], workPeriod: noPeriod, today, payday: null, paymentSpeed: speed, bankCalendar: calendar, employer }),
    EXTRA_PAY: () =>
      planExtraPayRun({
        payType: "BONUS", discretionary: true, workPeriod: { periodStart: today, periodEnd: today, regular: false }, today, payday: null, paymentSpeed: speed, bankCalendar: calendar, employer,
        // Amounts of zero stop the planner before any figuring; only the question list is wanted.
        people: options.flatAllowed ? [{ ...person, amount: { kind: "GROSS", cents: 0 }, lastRegularPay: null, incomeTaxWithheldFromRegularWagesThisOrLastYear: true, earnsOvertime: false }] : [],
      }),
    FINAL_PAY: () =>
      planFinalPay({ person, separation: "EMPLOYEE_ENDED", lastDayWorked: "", nextRegularPayday: "", periodStart: "", periodEnd: "", unpaidEarnings: [], vacation: null, reimbursementCents: 0, today, paymentSpeed: speed, bankCalendar: calendar, employer, lastRegularPay: null }),
    FIRST_PAY: () => planFirstPay({ person, startDate: "", periodStart: "", periodEnd: "", payday: "", employer, pay: { kind: "HOURLY", earnings: [] }, newHireReported: false }),
    US_CONTRACTOR: () =>
      planUsContractorPay({ contractor: blankUs, lines: [], paymentId: "x", destination: { method: "CHECK", account: null }, today, payday: "", paymentSpeed: speed, bankCalendar: calendar }),
    NON_US_CONTRACTOR: () =>
      planNonUsContractorPay({ contractor: { contractorId: "", label: "", w8OnFile: null }, allWorkDoneOutsideUs: "UNSURE", amountMinorUnits: 0, currency: "USD", feePayer: "CLINIC", transferService: null, paymentId: "x", today, sendOn: "" }),
    EXTERNAL_PAY: () =>
      planExternalPay({ reason: "HAND_WRITTEN_CHECK", person, payday: "", periodStart: "", periodEnd: "", earnings: [], deductions: [], reimbursementCents: 0, employeeTaxesWithheld: [], netPaidCents: 0, employer, recordId: "x", runId: "x", taxesAlreadyDeposited: false }),
    SKIP: () => planSkipRun({ periodStart: today, periodEnd: today, payday: today, reason: "", work: [] }),
  };
  const plan = planners[kind]?.();
  return {
    steps: (plan?.steps ?? []).map(plain),
    questions: (plan?.questions ?? []).map((q) => ({
      ...q,
      ask: plain(q.ask),
      help: q.help && plain(q.help),
      choices: q.choices?.map((c) => ({ ...c, label: plain(c.label) })),
    })) as Question[],
  };
}

/** The tax choice is offered only when there is more than one. */
export const realChoice = (q: Question | undefined) => (q?.choices?.length ?? 0) > 1;

export interface FreezeData {
  payday: string;
  period: { starts_on: string; ends_on: string };
  request: Record<string, unknown>;
  reason: string;
  /** For a make-up payment: the run and paychecks that were short. */
  corrects_run_id?: string;
  corrects_stub_ids?: string[];
}

/** Reads a typed amount, with the sentence to show when it is not one. */
export function amount(value: string, who: string, allowZero = false): number {
  const cents = toCents(value);
  if (cents === null || (!allowZero && cents === 0)) throw new Error(`Enter an amount for ${who}.`);
  return cents;
}

export interface WeekLine {
  staff_id: string;
  week_from: string;
  basis?: string | null;
  amount_cents?: number | null;
  worked_hours: number;
  overtime_hours: number;
}
/** One week typed by hand, when the pay period holds no hours for someone who earns overtime. */
export function typedWeek(start: string, rate: string, hours: string, overtime: string, who: string) {
  const total = Number(hours);
  const over = Number(overtime || "0");
  if (!start) throw new Error(`Enter the first day of each week for ${who}.`);
  if (!(total > 0) || !(over >= 0) || over > total) throw new Error(`Enter the hours worked and the overtime hours for ${who}.`);
  return {
    weekStart: start,
    hourlyRateCents: amount(rate, `${who}'s hourly rate`),
    totalHoursWorked: total,
    overtimeHours: over,
    federalOvertimeHours: Math.min(over, Math.max(0, Math.round((total - 40) * 100) / 100)),
  };
}

/** The weeks a promised bonus covers, from the pay period's own hours. */
export function bonusWeeks(lines: WeekLine[], staffId: string) {
  const weeks = new Map<string, { weekStart: string; hourlyRateCents: number; totalHoursWorked: number; overtimeHours: number }>();
  for (const l of lines.filter((x) => x.staff_id === staffId && x.basis === "HOURLY" && x.amount_cents != null)) {
    const was = weeks.get(l.week_from) ?? { weekStart: l.week_from, hourlyRateCents: l.amount_cents!, totalHoursWorked: 0, overtimeHours: 0 };
    was.totalHoursWorked += l.worked_hours;
    was.overtimeHours += l.overtime_hours;
    weeks.set(l.week_from, was);
  }
  return [...weeks.values()].map((w) => ({ ...w, federalOvertimeHours: Math.min(w.overtimeHours, Math.max(0, Math.round((w.totalHoursWorked - 40) * 100) / 100)) }));
}
