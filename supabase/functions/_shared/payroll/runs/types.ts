// Shared shapes for every kind of pay run. Pure types: no I/O, no clinic facts.
// A planner never moves money and never writes anything. It returns a RunPlan:
// what to calculate, what stops the run, what to warn about, what must happen
// afterwards, and the plain wording the screen shows.

import type { Cents, Deduction, DenverOptInput, EmployeeTaxProfile, IsoDate, PayInput, YearToDate } from "../contract.ts";
import type { CalculateOptions } from "../tax/index.ts";

export type RunKind =
  | "REGULAR"
  | "SKIP"
  | "OFF_CYCLE"
  | "EXTRA_PAY"
  | "FIX_MISTAKE"
  | "FINAL_PAY"
  | "FIRST_PAY"
  | "US_CONTRACTOR"
  | "NON_US_CONTRACTOR"
  | "EXTERNAL_PAY";

/** Something that stops a run (in `blocks`) or needs a look (in `warnings`). */
export interface Problem {
  code: string;
  /** One plain sentence saying what is wrong. */
  message: string;
  /** One plain sentence saying what to do about it. Null when nothing can be done here. */
  fix: string | null;
  /** The staff member or contractor it is about, when it is about one. */
  about: string | null;
}

export interface Choice {
  value: string;
  label: string;
}

/** One thing the screen asks. Planners ask only what they truly need. */
export interface Question {
  id: string;
  ask: string;
  /** Null means the person types an answer (an amount, a date or a short note). */
  choices: Choice[] | null;
  /** The answer used when the person does not change it. Null means they must answer. */
  defaultValue: string | null;
  /** One sentence shown as help under the question. */
  help: string;
}

/**
 * How federal income tax is figured.
 * REGULAR: the normal paycheck tables. AGGREGATE: together with regular pay.
 * FLAT_SUPPLEMENTAL: the flat IRS rate for extra pay. BACKUP: contractor
 * backup withholding. NONE: nothing is withheld.
 */
export type FitMethod = "REGULAR" | "AGGREGATE" | "FLAT_SUPPLEMENTAL" | "BACKUP" | "NONE";

/** Which taxes and deductions this run applies, in words and as switches. */
export interface AppliedRules {
  /** Social Security, Medicare, unemployment, Colorado withholding and FAMLI. */
  payrollTaxes: boolean;
  fitMethod: FitMethod;
  /** Retirement and health deductions. */
  benefits: boolean;
  /** Other after-tax deductions the person normally has. */
  otherDeductions: boolean;
  summary: string;
}

/**
 * One paycheck to calculate with the tax engine. `input` is everything the
 * engine takes, the bonus method included, so storing it is enough to
 * reproduce the paycheck. `options` holds only the run-time reading of the
 * Colorado brackets and is normally empty.
 */
export interface PlannedPay {
  input: PayInput;
  options: CalculateOptions;
  fitMethod: "REGULAR" | "AGGREGATE" | "FLAT_SUPPLEMENTAL";
  note: string;
}

export type AfterTaskKind =
  | "PAY_STAFF"
  | "PAY_CONTRACTOR"
  | "INTERNATIONAL_TRANSFER"
  | "CANCEL_PAYMENT"
  | "RECOVER_MONEY"
  | "TAX_DEPOSIT"
  | "JOURNAL_ENTRY"
  | "JOURNAL_REVERSAL"
  | "FILING"
  | "AMENDED_FILING"
  | "NOTICE"
  | "NEW_HIRE_REPORT"
  | "CPA_REVIEW"
  | "RECORD_ONLY";

/** Something that must happen after the run is approved. */
export interface AfterTask {
  kind: AfterTaskKind;
  what: string;
  dueBy: IsoDate | null;
  /** Government forms involved, by name. Empty when none. */
  forms: string[];
  /** Where the rule comes from. Null when it is not a legal rule. */
  source: string | null;
}

export interface RunPlan {
  kind: RunKind;
  name: string;
  /** True when there are no blocks. */
  ok: boolean;
  payday: IsoDate | null;
  periodStart: IsoDate | null;
  periodEnd: IsoDate | null;
  payInputs: PlannedPay[];
  applies: AppliedRules;
  blocks: Problem[];
  warnings: Problem[];
  afterwards: AfterTask[];
  /** What the screen shows, in order, in plain words. */
  steps: string[];
  questions: Question[];
}

/** One staff member as the planners need them. `label` is the name shown in messages. */
export interface StaffForRun {
  staffId: string;
  label: string;
  profile: EmployeeTaxProfile;
  /**
   * Wages already paid in the payday year, before this run. It also carries
   * the taxes already withheld by code (so the yearly maximums land exactly)
   * and the bonus and commission pay already paid (for the IRS rule on very
   * large bonuses).
   */
  yearToDate: YearToDate;
  /** The deductions on this person's regular paycheck. */
  regularDeductions: Deduction[];
  /**
   * The Denver pay figures for this paycheck. Needed only when the Denver
   * occupational privilege tax is switched on in the employer settings; the
   * tax engine refuses the paycheck without them.
   */
  denverOpt?: DenverOptInput | null;
}

/** How fast pay can reach people. Passed in; nothing here knows the bank's cut-off. */
export type PaymentSpeed =
  | { method: "ACH"; bankingDaysNeeded: number }
  | { method: "CHECK" };

export interface WorkPeriod {
  periodStart: IsoDate;
  periodEnd: IsoDate;
  /** True when this is one of the clinic's regular pay periods. */
  regular: boolean;
}

/** A plain amount owed to or by one staff member outside a normal paycheck. */
export interface StaffMoney {
  staffId: string;
  label: string;
  cents: Cents;
  /** The paychecks or records this amount comes from. */
  sourceIds: string[];
  memo: string;
}
