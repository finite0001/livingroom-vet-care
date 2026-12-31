// Fixing a payroll mistake on one earlier approved run.
//
// A correction is never an edit. Each one produces linked records:
//   REVERSAL    - the original paycheck with every amount negated
//   REPLACEMENT - the paycheck as it should have been
// so that original + reversal + replacement adds up, to the cent, to what the
// correct run would have produced. When the change moves a person's wages
// across a yearly cap (Social Security, FUTA, Colorado unemployment, FAMLI,
// Additional Medicare), their later paychecks in the same year are re-figured
// the same way, so year-to-date totals match the correct history exactly.

import { AGENCY_OF } from "../contract.ts";
import { AGENCIES } from "../contract.ts";
import type { Agency, BankAccountRef, Cents, Deduction, IsoDate, PayInput, Paystub, TaxCode } from "../contract.ts";
import { journalForRun, reversalOf } from "../accounting/journal.ts";
import type { AccountMapping, Grouping, JournalEntry } from "../accounting/types.ts";
import type { BankCalendar } from "../payments/calendar.ts";
import type { ReissueInput as PaymentReissue, StaffCorrectionInput } from "../payments/batch.ts";
import type { PaymentStatus } from "../payments/types.ts";
import type { CalculateOptions } from "../tax/index.ts";
import { calculatePlanned } from "./extra.ts";
import { runRulesFor } from "./rules.ts";
import type { RunRules } from "./rules.ts";
import type { AfterTask, PaymentSpeed, PlannedPay, Problem, RunPlan, StaffMoney } from "./types.ts";
import { addYtd, emptyPlan, finish, isDate, isWholeCents, money, negateStub, paydayProblems, problem, quarterKey, sameMoney, sameYtd, sum, yearNotReady, yearOfDate, ytdFrom } from "./util.ts";

export type MistakeKind = "UNDERPAID" | "OVERPAID" | "WRONG_PAYMENT_DETAILS" | "CANCEL_UNSENT" | "REVERSE_SENT" | "REVERSE_UNPAID";

/**
 * One approved paycheck with exactly what the tax engine was given to make
 * it. `input` is the contract's PayInput as stored: year-to-date wages and
 * taxes, the bonus method and the Denver figures are all inside it.
 */
export interface ApprovedPaycheck {
  stub: Paystub;
  input: PayInput;
  /** The run-time reading of the Colorado brackets used at the time. Normally empty. */
  options: CalculateOptions;
  /** A label only; the engine reads the method from `input.supplemental`. */
  fitMethod?: PlannedPay["fitMethod"];
  /** Name shown in messages. */
  label: string;
}

export interface CorrectionRecord {
  role: "REVERSAL" | "REPLACEMENT";
  /** A new immutable paycheck record. Reversals carry negative amounts. */
  stub: Paystub;
  originalStubId: string;
  originalRunId: string;
}

/** Which returns have already gone in. Quarters look like "2027-Q2". */
export interface FiledReturns {
  quarters: string[];
  years: number[];
}

export interface OriginalRun {
  runId: string;
  payday: IsoDate;
  /** True when the run's journal entry was posted to the books. */
  journalPosted: boolean;
  /** True when any tax deposit that includes this run has been paid. */
  taxDepositsPaid: boolean;
  /** The status of every payment made for this run. */
  paymentStatuses: PaymentStatus[];
}

export interface FixPlan extends RunPlan {
  mistake: MistakeKind;
  originalRunId: string;
  records: CorrectionRecord[];
  /** Money the clinic owes people because of this fix. */
  payToStaff: StaffMoney[];
  /** Money people owe the clinic because of this fix. */
  recoverFromStaff: StaffMoney[];
  /** Change in tax owed to each agency. Negative means the clinic has paid or set aside too much. */
  taxChange: { agency: Agency; cents: Cents; lines: { code: TaxCode; cents: Cents }[] }[];
  /** True when the CPA must decide before anything is recorded. */
  markForCpa: boolean;
  recovery: RecoveryStep | null;
  reissues: ReissueInstruction[];
}

function methodOf(p: ApprovedPaycheck): PlannedPay["fitMethod"] {
  if (p.fitMethod) return p.fitMethod;
  if (p.input.supplemental?.method === "FLAT_RATE") return "FLAT_SUPPLEMENTAL";
  return p.input.supplemental ? "AGGREGATE" : "REGULAR";
}

function recalc(p: ApprovedPaycheck, input: PayInput): ReturnType<typeof calculatePlanned> {
  return calculatePlanned({ input, options: p.options, fitMethod: methodOf(p), note: "" });
}

function asStub(result: ReturnType<typeof calculatePlanned>, stubId: string, runId: string, payday: IsoDate): Paystub {
  return { ...result, stubId, runId, payday };
}

interface Rebuilt {
  records: CorrectionRecord[];
  blocks: Problem[];
  /** Replacement net minus original net, over the original and any later paychecks changed. */
  netChangeCents: Cents;
  grossChangeCents: Cents;
}

/**
 * Re-figures one person's history from the mistaken paycheck onward.
 * `corrected` is the paycheck as it should have been (null when it should
 * not have existed). `later` is every later paycheck of theirs in the same
 * payday year, oldest first.
 */
function rebuildHistory(args: {
  original: ApprovedPaycheck;
  corrected: PayInput | null;
  later: ApprovedPaycheck[];
  correctionRunId: string;
  /** The payday written on the new records: the quarter they are reported in. */
  recordPayday: (original: Paystub) => IsoDate;
}): Rebuilt {
  const { original, corrected, correctionRunId } = args;
  const out: Rebuilt = { records: [], blocks: [], netChangeCents: 0, grossChangeCents: 0 };
  const who = original.label;
  const staffId = original.stub.staffId;

  const reproduces = (p: ApprovedPaycheck): boolean => {
    try {
      return p.input.staffId === p.stub.staffId && p.input.payday === p.stub.payday && sameMoney(recalc(p, p.input), p.stub);
    } catch {
      return false;
    }
  };
  if (!reproduces(original)) {
    out.blocks.push(problem(
      "CANNOT_REPRODUCE",
      `${who}: the saved details for the paycheck of ${original.stub.payday} no longer give the same paycheck, so it cannot be corrected automatically.`,
      "Send this one to the CPA.",
      staffId,
    ));
    return out;
  }
  if (corrected) {
    if (corrected.staffId !== staffId || corrected.payday !== original.input.payday) {
      out.blocks.push(problem("WRONG_PAYCHECK", `${who}: the corrected pay is for a different person or payday.`, "Start the fix again from the paycheck that was wrong.", staffId));
      return out;
    }
    if (!sameYtd(corrected.yearToDate, original.input.yearToDate)) {
      out.blocks.push(problem("YTD_CHANGED", `${who}: the corrected pay must start from the same year-to-date totals as the original paycheck.`, "Start the fix again from the paycheck that was wrong.", staffId));
      return out;
    }
  }
  const year = yearOfDate(original.stub.payday);
  let previous = original.stub.payday;
  for (const l of args.later) {
    if (l.stub.staffId !== staffId || yearOfDate(l.stub.payday) !== year || l.stub.payday < previous) {
      out.blocks.push(problem("BAD_LATER_PAYCHECKS", `${who}: the later paychecks must be theirs, from the same year, oldest first.`, "Reload the pay history and try again.", staffId));
      return out;
    }
    previous = l.stub.payday;
    if (!reproduces(l)) {
      out.blocks.push(problem("CANNOT_REPRODUCE", `${who}: the saved details for the later paycheck of ${l.stub.payday} no longer give the same paycheck.`, "Send this one to the CPA.", staffId));
      return out;
    }
  }

  const push = (was: Paystub, shouldBe: ReturnType<typeof calculatePlanned> | null): void => {
    const payday = args.recordPayday(was);
    out.records.push({
      role: "REVERSAL",
      stub: negateStub({ ...was, payday }, { stubId: `${correctionRunId}:${was.stubId}:REV`, runId: correctionRunId }),
      originalStubId: was.stubId,
      originalRunId: was.runId,
    });
    out.netChangeCents -= was.netCents;
    out.grossChangeCents -= was.grossCents;
    if (shouldBe) {
      out.records.push({
        role: "REPLACEMENT",
        stub: asStub(shouldBe, `${correctionRunId}:${was.stubId}:REP`, correctionRunId, payday),
        originalStubId: was.stubId,
        originalRunId: was.runId,
      });
      out.netChangeCents += shouldBe.netCents;
      out.grossChangeCents += shouldBe.grossCents;
    }
  };

  let replacement: ReturnType<typeof calculatePlanned> | null = null;
  if (corrected) {
    try {
      replacement = recalc(original, corrected);
    } catch (e) {
      out.blocks.push(problem("BAD_CORRECTED_PAY", `${who}: the corrected pay could not be figured. ${(e as Error).message}`, "Check the corrected amounts.", staffId));
      return out;
    }
    if (sameMoney(replacement, original.stub)) {
      out.blocks.push(problem("NOTHING_CHANGED", `${who}: the corrected pay is the same as the original paycheck.`, "Change the amounts, or cancel the fix.", staffId));
      return out;
    }
  }
  push(original.stub, replacement);

  // Later paychecks: shift their starting year-to-date (wages, and the taxes
  // by code the engine uses to land on the yearly maximums) by the change so
  // far, and re-figure. Reversals are always built from the stored lines,
  // never by asking the engine for negative pay.
  const was = ytdFrom(original.stub);
  // With no replacement the change is "minus the original", on every wage and every tax.
  let shift = addYtd(replacement ? ytdFrom(replacement) : addYtd(was, was, -1), was, -1);
  for (const l of args.later) {
    let again: ReturnType<typeof calculatePlanned>;
    try {
      again = recalc(l, { ...l.input, yearToDate: addYtd(l.input.yearToDate, shift) });
    } catch (e) {
      out.records = [];
      out.blocks.push(problem("CANNOT_REFIGURE", `${who}: the later paycheck of ${l.stub.payday} could not be re-figured. ${(e as Error).message}`, "Send this one to the CPA.", staffId));
      return out;
    }
    if (!sameMoney(again, l.stub)) push(l.stub, again);
    shift = addYtd(shift, addYtd(ytdFrom(again), ytdFrom(l.stub), -1));
  }
  return out;
}

function taxChangeOf(records: CorrectionRecord[]): FixPlan["taxChange"] {
  const byCode = new Map<TaxCode, Cents>();
  for (const r of records) {
    for (const l of [...r.stub.employeeTaxes, ...r.stub.employerTaxes]) byCode.set(l.code, (byCode.get(l.code) ?? 0) + l.cents);
  }
  const out: FixPlan["taxChange"] = [];
  for (const agency of AGENCIES) {
    const lines = [...byCode.entries()].filter(([code, cents]) => AGENCY_OF[code] === agency && cents !== 0).map(([code, cents]) => ({ code, cents }));
    if (lines.length > 0) out.push({ agency, cents: sum(lines.map((l) => l.cents)), lines });
  }
  return out;
}

/** The returns that already went in for the quarters and years the new records land in. */
export function filingTasks(records: { stub: Paystub }[], filed: FiledReturns, rules: RunRules): AfterTask[] {
  const tasks: AfterTask[] = [];
  const quarters = [...new Set(records.map((r) => quarterKey(r.stub.payday)))].sort();
  for (const q of quarters) {
    if (filed.quarters.includes(q)) {
      tasks.push({
        kind: "AMENDED_FILING",
        what: `The returns for ${q} were already filed, so they must be corrected: federal ${rules.corrections.priorQuarterForm}, and amended Colorado unemployment and FAMLI wage reports for that quarter. If Colorado withholding changed, amend that return too.`,
        dueBy: null,
        forms: [rules.corrections.priorQuarterForm, "Colorado unemployment amended wage report", "Colorado FAMLI amended wage report", "Colorado amended withholding return"],
        source: rules.corrections.source.name,
      });
    } else {
      tasks.push({ kind: "FILING", what: `The returns for ${q} are not filed yet. They will pick up the corrected figures on their own.`, dueBy: null, forms: ["Form 941"], source: null });
    }
  }
  for (const y of [...new Set(records.map((r) => yearOfDate(r.stub.payday)))].sort()) {
    if (filed.years.includes(y)) {
      tasks.push({
        kind: "AMENDED_FILING",
        what: `The ${y} year-end forms were already filed. Corrected wage statements (${rules.corrections.wageStatementForms.join(" and ")}) are needed, and the CPA must check Form 940 and the Colorado annual withholding reconciliation.`,
        dueBy: null,
        forms: [...rules.corrections.wageStatementForms, "Form 940 (amended)", "Colorado annual withholding reconciliation (amended)"],
        source: rules.corrections.source.name,
      });
    }
  }
  return tasks;
}

function basePlan(mistake: MistakeKind, run: OriginalRun, name: string): FixPlan {
  return {
    ...emptyPlan("FIX_MISTAKE", name, {
      payrollTaxes: true,
      fitMethod: "REGULAR",
      benefits: true,
      otherDeductions: true,
      summary: "Taxes and deductions are re-figured exactly as the original paycheck was, using the corrected amounts.",
    }),
    mistake,
    originalRunId: run.runId,
    records: [],
    payToStaff: [],
    recoverFromStaff: [],
    taxChange: [],
    markForCpa: false,
    recovery: null,
    reissues: [],
  };
}

function wasSent(run: OriginalRun): boolean {
  return run.paymentStatuses.some((s) => s === "SUBMITTED" || s === "SETTLED" || s === "RETURNED");
}

function journalTasks(run: OriginalRun, replaced: boolean): AfterTask[] {
  if (!run.journalPosted) return [{ kind: "JOURNAL_ENTRY", what: "The original run is not in the books yet. Post it together with this correction.", dueBy: null, forms: [], source: null }];
  const tasks: AfterTask[] = [{ kind: "JOURNAL_REVERSAL", what: "Post a reversing journal entry for the original run. The original entry is never edited.", dueBy: null, forms: [], source: null }];
  if (replaced) tasks.push({ kind: "JOURNAL_ENTRY", what: "Post a replacement journal entry for the run with the corrected paychecks.", dueBy: null, forms: [], source: null });
  return tasks;
}

/**
 * The journal entries for a correction: a reversal of the original entry
 * and, when paychecks remain, a replacement built from the corrected run.
 * `correctedRunStubs` is every paycheck of the run as it now stands (the
 * unchanged ones plus the replacements, all carrying the original run id and payday).
 */
export function correctionJournal(args: {
  originalEntry: JournalEntry;
  date: IsoDate;
  correctedRunStubs: Paystub[];
  mapping: AccountMapping;
  grouping?: Grouping;
}): { reversal: JournalEntry; replacement: JournalEntry | null } {
  const reversal = reversalOf(args.originalEntry, args.date);
  const replacement = args.correctedRunStubs.length === 0
    ? null
    : journalForRun(args.correctedRunStubs, args.mapping, args.grouping ?? { mode: "NONE" }, { version: args.originalEntry.version + 1 });
  return { reversal, replacement };
}

// --- (a) Underpaid: pay the difference ---------------------------------------

export interface PaycheckFix {
  original: ApprovedPaycheck;
  /** The paycheck as it should have been: same person, payday and starting year-to-date. */
  corrected: PayInput;
  /** Their later paychecks in the same payday year, oldest first. */
  later: ApprovedPaycheck[];
}

export interface UnderpaidInput {
  run: OriginalRun;
  fixes: PaycheckFix[];
  correctionRunId: string;
  filed: FiledReturns;
  today: IsoDate;
  payday?: IsoDate | null;
  paymentSpeed: PaymentSpeed;
  bankCalendar: BankCalendar;
}

export function planUnderpaidFix(input: UnderpaidInput): FixPlan {
  const plan = basePlan("UNDERPAID", input.run, `Make-up pay for the run paid ${input.run.payday}`);
  plan.steps = [
    "Enter what each person should have been paid.",
    "Check the difference owed to each person.",
    "Pick the payday for the difference. The earliest possible day is filled in.",
    "Approve. The original paycheck stays on record with a reversal and a corrected copy linked to it.",
  ];
  plan.questions = [
    { id: "corrected", ask: "What should each person have been paid?", choices: null, defaultValue: null, help: "Change only the hours or amounts that were wrong." },
    { id: "payday", ask: "When should the difference be paid?", choices: null, defaultValue: null, help: "Unpaid wages are owed now, so the earliest possible day is filled in." },
  ];
  let when = paydayProblems(input.payday ?? null, input.today, input.paymentSpeed, input.bankCalendar);
  // Wages count in the year they are paid. In December, the difference on a January payday goes out with that payday, not before it.
  if (!input.payday && when.payday !== null && yearOfDate(when.payday) < yearOfDate(input.run.payday)) {
    when = paydayProblems(input.run.payday, input.today, input.paymentSpeed, input.bankCalendar);
  }
  plan.blocks.push(...when.blocks);
  plan.payday = when.payday;
  if (plan.blocks.length > 0 || plan.payday === null) return finish(plan);
  const payday = plan.payday;
  const notReady = yearNotReady(payday);
  if (notReady) {
    plan.blocks.push(notReady);
    return finish(plan);
  }
  const rules = runRulesFor(input.run.payday);
  if (input.fixes.length === 0) plan.blocks.push(problem("NOTHING_TO_FIX", "No paycheck was picked.", "Pick the paycheck that was wrong."));

  if (yearOfDate(payday) !== yearOfDate(input.run.payday)) {
    // Wages count in the year they are paid, so the difference is new pay in the new year.
    if (payday < input.run.payday) {
      plan.blocks.push(problem("DIFFERENT_YEAR", `The original payday is in ${yearOfDate(input.run.payday)}, so the difference cannot be paid in ${yearOfDate(payday)}.`, `Pick ${input.run.payday} or a later day that year.`));
      return finish(plan);
    }
    plan.blocks.push(problem(
      "DIFFERENT_YEAR",
      "The original payday was in an earlier year. Wages are taxed in the year they are paid, so the difference must go out as new pay this year, not as a correction to last year.",
      "Use an extra payday with the reason \"Fix a mistake\" to pay the difference, and tell the CPA.",
    ));
    plan.markForCpa = true;
    return finish(plan);
  }

  for (const f of input.fixes) {
    // The make-up pay is paid now, so its records are dated the new payday and land in this quarter's returns.
    const rebuilt = rebuildHistory({ original: f.original, corrected: f.corrected, later: f.later, correctionRunId: input.correctionRunId, recordPayday: () => payday });
    plan.blocks.push(...rebuilt.blocks);
    if (rebuilt.blocks.length > 0) continue;
    if (rebuilt.netChangeCents <= 0) {
      plan.blocks.push(problem(
        "NOT_UNDERPAID",
        `${f.original.label} was not paid too little: the corrected pay is ${money(-rebuilt.netChangeCents)} less than what they got.`,
        "Use the overpaid fix instead.",
        f.original.stub.staffId,
      ));
      continue;
    }
    plan.records.push(...rebuilt.records);
    plan.payToStaff.push({
      staffId: f.original.stub.staffId,
      label: f.original.label,
      cents: rebuilt.netChangeCents,
      sourceIds: rebuilt.records.map((r) => r.stub.stubId),
      memo: `Make-up pay for the paycheck of ${f.original.stub.payday}`,
    });
  }
  if (plan.blocks.length > 0) {
    plan.records = [];
    plan.payToStaff = [];
    return finish(plan);
  }
  plan.taxChange = taxChangeOf(plan.records);
  plan.afterwards = [
    { kind: "PAY_STAFF", what: "Pay each person the difference shown.", dueBy: payday, forms: [], source: null },
    { kind: "TAX_DEPOSIT", what: "The extra taxes are owed as of the new payday. Check whether a deposit is due sooner because of it.", dueBy: null, forms: [], source: null },
    { kind: "JOURNAL_ENTRY", what: "Post one journal entry for the correction run (the reversals and replacements together), dated the new payday.", dueBy: null, forms: [], source: null },
    ...filingTasks(plan.records, input.filed, rules),
  ];
  return finish(plan);
}

// --- (b) Overpaid ------------------------------------------------------------

/** The applicable minimum wage, passed in with where it came from. Nothing here knows the amount. */
export interface MinimumWage {
  centsPerHour: number;
  source: string;
}

export interface NextPaycheck {
  payday: IsoDate;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  grossCents: Cents;
  /** Take-home pay before anything is taken back. */
  netBeforeRecoveryCents: Cents;
  /** Hours worked in that period. Null for salaried staff who do not track hours. */
  hoursWorked: number | null;
}

export interface RecoveryStep {
  /** The deduction to add to the next paycheck. Null when nothing can be taken this time. */
  deduction: Deduction | null;
  takeCents: Cents;
  /** Still owed after this paycheck. */
  leftCents: Cents;
  limitedBy: "NOTHING" | "MINIMUM_WAGE" | "TAKE_HOME_PAY";
}

/** How much of an overpayment may come out of one later paycheck. */
export function overpaymentRecoveryLimit(args: {
  owedCents: Cents;
  paycheck: NextPaycheck;
  minimumWage: MinimumWage | null;
  label: string;
}): RecoveryStep {
  const { owedCents, paycheck } = args;
  if (!isWholeCents(owedCents) || owedCents < 0) throw new Error("The amount owed must be a whole number of cents, zero or more.");
  let cap = Math.max(0, paycheck.netBeforeRecoveryCents);
  let limitedBy: RecoveryStep["limitedBy"] = owedCents > cap ? "TAKE_HOME_PAY" : "NOTHING";
  if (args.minimumWage && paycheck.hoursWorked !== null) {
    // Gross pay left after the deduction must still cover minimum wage for the hours worked.
    const floor = Math.ceil(args.minimumWage.centsPerHour * paycheck.hoursWorked);
    const room = Math.max(0, paycheck.grossCents - floor);
    if (room < Math.min(cap, owedCents)) {
      cap = room;
      limitedBy = "MINIMUM_WAGE";
    }
  }
  const takeCents = Math.min(owedCents, cap);
  return {
    deduction: takeCents > 0 ? { kind: "OTHER_POSTTAX", label: "Overpayment taken back", cents: takeCents, lowers: [] } : null,
    takeCents,
    leftCents: owedCents - takeCents,
    limitedBy: takeCents === owedCents ? "NOTHING" : limitedBy,
  };
}

export interface OverpaidInput {
  run: OriginalRun;
  /** One person per fix. */
  fix: PaycheckFix;
  correctionRunId: string;
  filed: FiledReturns;
  today: IsoDate;
  /** NEXT_PAYCHECK takes it from later wages; REPAYMENT records money the person hands back. */
  method: "NEXT_PAYCHECK" | "REPAYMENT";
  /** For REPAYMENT: the day the money came back or is promised. */
  repaymentDate?: IsoDate | null;
  /** For NEXT_PAYCHECK. */
  nextPaycheck?: NextPaycheck | null;
  /** True when the person signed an agreement allowing the deduction. */
  writtenAgreementOnFile?: boolean;
  /** The day they signed it. It must be on or after the day of the written notice, so they knew what they agreed to. */
  writtenAgreementSignedOn?: IsoDate | null;
  /** The day the person was told in writing how much will be taken and how. Null if not yet. */
  writtenNoticeGivenOn?: IsoDate | null;
  minimumWage?: MinimumWage | null;
}

export function planOverpaidFix(input: OverpaidInput): FixPlan {
  const who = input.fix.original.label;
  const staffId = input.fix.original.stub.staffId;
  const plan = basePlan("OVERPAID", input.run, `Overpayment fix for ${who}, run paid ${input.run.payday}`);
  plan.steps = [
    "Enter what the person should have been paid.",
    "Pick how the extra comes back: from their next paycheck, or they pay it back.",
    "For the next-paycheck option, give written notice and have the agreement signed first.",
    "Approve. The original paycheck stays on record with a reversal and a corrected copy linked to it.",
  ];
  plan.questions = [
    { id: "corrected", ask: "What should they have been paid?", choices: null, defaultValue: null, help: "Change only the hours or amounts that were wrong." },
    { id: "method", ask: "How will the extra come back?", choices: [{ value: "NEXT_PAYCHECK", label: "Take it from their next paycheck" }, { value: "REPAYMENT", label: "They pay it back" }], defaultValue: "NEXT_PAYCHECK", help: "Taking it from pay needs their written agreement and written notice first." },
    { id: "writtenAgreementOnFile", ask: "Has the person signed an agreement allowing this deduction?", choices: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }], defaultValue: "no", help: "Colorado allows the deduction only with a written agreement." },
    { id: "writtenAgreementSignedOn", ask: "On what date did they sign the agreement?", choices: null, defaultValue: null, help: "It must be on or after the day of the written notice." },
    { id: "writtenNoticeGivenOn", ask: "On what date were they told in writing how much will be taken and from which paychecks?", choices: null, defaultValue: null, help: "It can only come out of wages earned in a pay period after the one the notice was given in." },
  ];
  const origYear = yearOfDate(input.run.payday);
  // The correction belongs to the year the wages were paid, so that year's rules apply.
  const rules = runRulesFor(input.run.payday);
  const co = rules.colorado.deductions;

  const backOn = input.method === "REPAYMENT" ? input.repaymentDate ?? input.today : input.nextPaycheck?.payday ?? null;
  if (backOn === null || !isDate(backOn)) {
    plan.blocks.push(problem("NO_DATE", "The date the money comes back is missing.", input.method === "REPAYMENT" ? "Enter the repayment date." : "Pick the paycheck it will come out of.", staffId));
    return finish(plan);
  }

  // The records are dated the original payday: paying wages back undoes them in the quarter they were paid.
  const rebuilt = rebuildHistory({ original: input.fix.original, corrected: input.fix.corrected, later: input.fix.later, correctionRunId: input.correctionRunId, recordPayday: (s) => s.payday });
  plan.blocks.push(...rebuilt.blocks);
  if (plan.blocks.length > 0) return finish(plan);
  if (rebuilt.netChangeCents >= 0) {
    plan.blocks.push(problem("NOT_OVERPAID", `${who} was not paid too much.`, "Use the underpaid fix instead.", staffId));
    return finish(plan);
  }
  const owed = -rebuilt.netChangeCents;

  if (yearOfDate(backOn) > origYear) {
    // IRS Publication 15, section 13, "Repayment of prior-year wages".
    plan.markForCpa = true;
    plan.warnings.push(problem(
      "LATER_YEAR_REPAYMENT",
      `${who} was overpaid ${money(-rebuilt.grossChangeCents)} before tax in ${origYear}, and the money comes back in ${yearOfDate(backOn)}. The ${origYear} income tax and Form W-2 wages cannot be changed; only Social Security and Medicare can be recovered.`,
      "Nothing was recorded. The CPA must set the amount to collect and file the corrections.",
      staffId,
    ));
    plan.afterwards = [
      {
        kind: "CPA_REVIEW",
        what: `Send to the CPA: wages paid in error in ${origYear}, repaid in a later year. Do not take this out of current-year wages as a pay cut. The clinic recovers Social Security and Medicare on ${rules.corrections.priorQuarterForm}; corrected wage statements fix those boxes only, never box 1.`,
        dueBy: null,
        forms: [rules.corrections.priorQuarterForm, ...rules.corrections.wageStatementForms],
        source: rules.corrections.source.name,
      },
      { kind: "NOTICE", what: `Tell the person the repaid wages stay taxable for ${origYear} and point them to ${rules.corrections.employeePublication}.`, dueBy: null, forms: [], source: rules.corrections.source.name },
    ];
    return finish(plan);
  }

  if (input.method === "NEXT_PAYCHECK") {
    const next = input.nextPaycheck!;
    if (input.writtenAgreementOnFile !== true) {
      plan.blocks.push(problem("NO_WRITTEN_AGREEMENT", `Colorado allows taking an overpayment out of ${who}'s pay only with their signed written agreement.`, "Get the agreement signed, or have them pay it back instead.", staffId));
    }
    const notice = input.writtenNoticeGivenOn ?? null;
    if (notice === null || !isDate(notice)) {
      plan.blocks.push(problem("NO_WRITTEN_NOTICE", `${who} must be told in writing how much will be taken and from which paychecks before any of it is taken.`, "Give the written notice and enter its date.", staffId));
    } else if (next.periodStart <= notice) {
      plan.blocks.push(problem(
        "SAME_PERIOD_AS_NOTICE",
        `The overpayment can only come out of wages earned in a pay period after the one the notice was given in. This paycheck covers ${next.periodStart} to ${next.periodEnd}; the notice was given ${notice}.`,
        "Take it from the following paycheck.",
        staffId,
      ));
    }
    if (input.writtenAgreementOnFile === true && notice !== null && isDate(notice)) {
      const signed = input.writtenAgreementSignedOn ?? null;
      if (signed === null || !isDate(signed)) {
        plan.blocks.push(problem("NO_AGREEMENT_DATE", `The day ${who} signed the agreement is missing.`, "Enter the date on the signed agreement.", staffId));
      } else if (signed < notice) {
        plan.blocks.push(problem("AGREEMENT_BEFORE_NOTICE", `${who} signed the agreement on ${signed}, before the written notice of ${notice} said how much would be taken.`, "Have them sign an agreement for this amount, after the notice.", staffId));
      } else if (signed >= next.payday) {
        plan.blocks.push(problem("AGREEMENT_AFTER_PAYDAY", `The agreement is dated ${signed}, which is not before the payday of ${next.payday}.`, "Take it from a later paycheck.", staffId));
      }
    }
    if (plan.blocks.length > 0) return finish(plan);
    plan.recovery = overpaymentRecoveryLimit({ owedCents: owed, paycheck: next, minimumWage: input.minimumWage ?? null, label: who });
    if (plan.recovery.limitedBy === "MINIMUM_WAGE") {
      plan.warnings.push(problem("LIMITED_BY_MINIMUM_WAGE", `Only ${money(plan.recovery.takeCents)} can come out of this paycheck without taking ${who} below minimum wage. ${money(plan.recovery.leftCents)} is left for later paychecks.`, "Tell them the new schedule in writing.", staffId));
    } else if (plan.recovery.limitedBy === "TAKE_HOME_PAY") {
      plan.warnings.push(problem("LIMITED_BY_TAKE_HOME", `This paycheck is too small to cover it all. ${money(plan.recovery.leftCents)} is left for later paychecks.`, "Tell them the new schedule in writing.", staffId));
    }
    if (next.hoursWorked === null) {
      plan.warnings.push(problem("SALARIED_DEDUCTION", `${who} does not track hours, so the minimum-wage check could not be done.`, "Ask the CPA before taking money from a salaried person's pay.", staffId));
    } else if (!input.minimumWage) {
      plan.warnings.push(problem("NO_MINIMUM_WAGE", "No minimum wage is set, so the minimum-wage check could not be done.", "Add the minimum wage in settings.", staffId));
    }
    if (plan.recovery.leftCents > 0 && yearOfDate(next.payday) === origYear) {
      plan.warnings.push(problem("FINISH_THIS_YEAR", `Anything not back by December 31, ${origYear} falls under different tax rules.`, "Plan the rest for paychecks this year, or ask the CPA.", staffId));
    }
  }

  plan.records = rebuilt.records;
  plan.recoverFromStaff = [{ staffId, label: who, cents: owed, sourceIds: rebuilt.records.map((r) => r.stub.stubId), memo: `Overpayment on the paycheck of ${input.fix.original.stub.payday}` }];
  plan.taxChange = taxChangeOf(plan.records);
  plan.payday = input.run.payday;
  plan.afterwards = [
    input.method === "NEXT_PAYCHECK"
      ? { kind: "RECOVER_MONEY", what: `Add "Overpayment taken back" for ${money(plan.recovery!.takeCents)} to ${who}'s paycheck of ${input.nextPaycheck!.payday}. It is an after-tax deduction: the taxes are already corrected by this fix.`, dueBy: input.nextPaycheck!.payday, forms: [], source: co.guidance.name }
      : { kind: "RECOVER_MONEY", what: `Record ${who}'s repayment of ${money(owed)} when it arrives, and keep a receipt.`, dueBy: backOn, forms: [], source: rules.corrections.source.name },
    { kind: "TAX_DEPOSIT", what: "The clinic has set aside or paid too much tax for that payday. Take the difference off the next deposit for the same quarter, or claim it on the corrected return.", dueBy: null, forms: [], source: rules.corrections.source.name },
    ...journalTasks(input.run, true),
    ...filingTasks(plan.records, input.filed, rules),
  ];
  return finish(plan);
}

// --- (c) Wrong payment method or bank account --------------------------------

export interface ReissueRequest {
  stub: Paystub;
  label: string;
  /** Where the original payment stands now. */
  originalStatus: PaymentStatus;
  /** Did the person actually get the money? */
  moneyReachedPerson: "YES" | "NO" | "UNSURE";
  newMethod: "ACH" | "CHECK";
  /** The stored account for ACH. Never an account number. Null for a check. */
  newAccount: BankAccountRef | null;
  /** 1 for the first reissue of this paycheck, 2 for the next. */
  reissueNumber: number;
}

/**
 * One paycheck to send again. This is the payment batch's own reissue shape,
 * so `plan.reissues` goes straight into `buildPaymentBatch({ reissues })`.
 */
export type ReissueInstruction = PaymentReissue;

export interface ReissueInput {
  run: OriginalRun;
  requests: ReissueRequest[];
  today: IsoDate;
  payday?: IsoDate | null;
  paymentSpeed: PaymentSpeed;
  bankCalendar: BankCalendar;
}

export function planReissue(input: ReissueInput): FixPlan {
  const plan = basePlan("WRONG_PAYMENT_DETAILS", input.run, `Reissue pay for the run paid ${input.run.payday}`);
  plan.applies = { payrollTaxes: false, fitMethod: "NONE", benefits: false, otherDeductions: false, summary: "Only the payment is sent again. Wages, taxes and deductions do not change." };
  plan.steps = [
    "Pick the paycheck that went the wrong way.",
    "Say whether the person got the money.",
    "Pick the right bank account, or a check.",
    "Approve. The same take-home amount is sent again; nothing else changes.",
  ];
  plan.questions = [
    { id: "moneyReachedPerson", ask: "Did the person get the money?", choices: [{ value: "NO", label: "No" }, { value: "YES", label: "Yes" }, { value: "UNSURE", label: "Not sure" }], defaultValue: null, help: "If they did, nothing needs to be sent again." },
    { id: "newMethod", ask: "How should it be paid this time?", choices: [{ value: "ACH", label: "Bank deposit" }, { value: "CHECK", label: "Check" }], defaultValue: "ACH", help: "A check can be handed over today." },
  ];
  const when = paydayProblems(input.payday ?? null, input.today, input.paymentSpeed, input.bankCalendar);
  plan.blocks.push(...when.blocks);
  plan.payday = when.payday;
  if (input.requests.length === 0) plan.blocks.push(problem("NOTHING_TO_FIX", "No paycheck was picked.", "Pick the paycheck to send again."));
  if (plan.blocks.length > 0 || plan.payday === null) return finish(plan);
  const payday = plan.payday;

  for (const r of input.requests) {
    const staffId = r.stub.staffId;
    if (r.stub.runId !== input.run.runId) {
      plan.blocks.push(problem("WRONG_RUN", `${r.label}: that paycheck is from a different run.`, "Pick a paycheck from this run.", staffId));
    } else if (r.moneyReachedPerson === "YES") {
      plan.blocks.push(problem("ALREADY_PAID", `${r.label} already has the money, so sending it again would pay them twice.`, "Update their payment details for next time instead.", staffId));
    } else if (r.moneyReachedPerson === "UNSURE") {
      plan.blocks.push(problem("FIND_OUT_FIRST", `It is not known whether ${r.label} got the money.`, "Ask them and check the bank before sending it again.", staffId));
    } else if (r.stub.netCents <= 0) {
      plan.blocks.push(problem("NOTHING_TO_PAY", `${r.label}: that paycheck had no take-home pay.`, null, staffId));
    } else if (r.newMethod === "ACH" && !(r.newAccount && r.newAccount.accountId && r.newAccount.fingerprint)) {
      plan.blocks.push(problem("NO_ACCOUNT", `${r.label} has no bank account picked for the new payment.`, "Pick the account, or pay by check.", staffId));
    } else if (!Number.isInteger(r.reissueNumber) || r.reissueNumber < 1) {
      plan.blocks.push(problem("BAD_REISSUE_NUMBER", `${r.label}: the reissue count is not valid.`, null, staffId));
    } else {
      plan.reissues.push({
        staffId,
        stubId: r.stub.stubId,
        amountCents: r.stub.netCents,
        method: r.newMethod,
        account: r.newMethod === "ACH" ? { ...r.newAccount! } : null,
        effectiveDate: payday,
        keyPart: `${r.stub.stubId}:reissue-${r.reissueNumber}`,
        memo: `Reissued pay for ${r.stub.periodStart} to ${r.stub.periodEnd}`,
      });
      if (r.originalStatus === "PENDING" || r.originalStatus === "APPROVED") {
        plan.afterwards.push({ kind: "CANCEL_PAYMENT", what: `Cancel ${r.label}'s original payment before it is sent.`, dueBy: input.today, forms: [], source: null });
      } else if (r.originalStatus === "SUBMITTED" || r.originalStatus === "SETTLED") {
        plan.afterwards.push({ kind: "RECOVER_MONEY", what: `Ask the bank today to pull back ${r.label}'s original payment of ${money(r.stub.netCents)}. It went to the wrong place.`, dueBy: input.today, forms: [], source: null });
        plan.warnings.push(problem("ORIGINAL_STILL_OUT", `${r.label}'s original payment has not come back yet. They are still owed their pay on time, so it is being sent again now.`, "Follow up with the bank until the first payment is returned.", staffId));
      }
    }
  }
  if (plan.blocks.length > 0) {
    plan.reissues = [];
    plan.afterwards = [];
    return finish(plan);
  }
  plan.afterwards.push(
    { kind: "PAY_STAFF", what: "Send the same take-home amount again, the new way.", dueBy: payday, forms: [], source: null },
    { kind: "RECORD_ONLY", what: "No tax, wage or journal change. In the books, the returned payment and the new one cancel out against net pay.", dueBy: null, forms: [], source: null },
  );
  return finish(plan);
}

// --- (d) Cancel a run not yet sent, (e) reverse a run already sent -----------

export interface WholeRunInput {
  run: OriginalRun;
  /** Every paycheck on the run. */
  paychecks: ApprovedPaycheck[];
  /** Later paychecks in the same payday year for each person on the run, oldest first. */
  laterByStaff: Record<string, ApprovedPaycheck[]>;
  correctionRunId: string;
  filed: FiledReturns;
  today: IsoDate;
  /** Why, in the person's own words. Kept with the record. */
  reason: string;
}

function reverseAll(plan: FixPlan, input: WholeRunInput): void {
  if (input.paychecks.length === 0) plan.blocks.push(problem("EMPTY_RUN", "That run has no paychecks.", null));
  if ((input.reason ?? "").trim() === "") plan.blocks.push(problem("NO_REASON", "A reason is needed.", "Type a short reason."));
  for (const p of input.paychecks) {
    if (p.stub.runId !== input.run.runId) {
      plan.blocks.push(problem("WRONG_RUN", `${p.label}: that paycheck is from a different run.`, null, p.stub.staffId));
      continue;
    }
    const rebuilt = rebuildHistory({ original: p, corrected: null, later: input.laterByStaff[p.stub.staffId] ?? [], correctionRunId: input.correctionRunId, recordPayday: (s) => s.payday });
    plan.blocks.push(...rebuilt.blocks);
    if (rebuilt.blocks.length > 0) continue;
    plan.records.push(...rebuilt.records);
    if (rebuilt.netChangeCents < 0) {
      plan.recoverFromStaff.push({ staffId: p.stub.staffId, label: p.label, cents: -rebuilt.netChangeCents, sourceIds: rebuilt.records.map((r) => r.stub.stubId), memo: `Reversed paycheck of ${p.stub.payday}` });
    } else if (rebuilt.netChangeCents > 0) {
      plan.payToStaff.push({ staffId: p.stub.staffId, label: p.label, cents: rebuilt.netChangeCents, sourceIds: rebuilt.records.map((r) => r.stub.stubId), memo: `Reversed paycheck of ${p.stub.payday}` });
    }
  }
  if (plan.blocks.length > 0) {
    plan.records = [];
    plan.recoverFromStaff = [];
    plan.payToStaff = [];
    return;
  }
  plan.taxChange = taxChangeOf(plan.records);
}

export function planCancelRun(input: WholeRunInput): FixPlan {
  const plan = basePlan("CANCEL_UNSENT", input.run, `Cancel the run paid ${input.run.payday}`);
  plan.payday = input.run.payday;
  plan.steps = [
    "Say why the run is being cancelled.",
    "Confirm. The payments are stopped before they are sent.",
    "The paychecks stay on record, each with a reversal linked to it.",
  ];
  plan.questions = [{ id: "reason", ask: "Why is this run being cancelled?", choices: null, defaultValue: null, help: "A short note kept with the payroll records." }];
  if (wasSent(input.run)) {
    plan.blocks.push(problem("ALREADY_SENT", "Some of this run's payments have already gone to the bank, so it cannot simply be cancelled.", "Use \"Reverse a run already sent\" instead."));
    return finish(plan);
  }
  reverseAll(plan, input);
  if (plan.blocks.length > 0) return finish(plan);
  // Nothing was paid, so nobody owes anything back.
  plan.recoverFromStaff = [];
  const rules = runRulesFor(input.run.payday);
  plan.afterwards = [
    { kind: "CANCEL_PAYMENT", what: "Mark every payment for this run cancelled so none is sent.", dueBy: input.today, forms: [], source: null },
    ...(input.run.journalPosted ? journalTasks(input.run, false) : [{ kind: "RECORD_ONLY" as const, what: "The run was never posted to the books, so no journal entry is needed.", dueBy: null, forms: [], source: null }]),
    ...(input.run.taxDepositsPaid
      ? [{ kind: "TAX_DEPOSIT" as const, what: "Taxes for this run were already deposited. Take the amount off the next deposit for the same quarter, or claim it on the corrected return.", dueBy: null, forms: [], source: rules.corrections.source.name }]
      : [{ kind: "TAX_DEPOSIT" as const, what: "Remove this run's taxes from the amounts waiting to be deposited.", dueBy: null, forms: [], source: null }]),
    ...filingTasks(plan.records, input.filed, rules),
  ];
  return finish(plan);
}

export function planReverseRun(input: WholeRunInput): FixPlan {
  const plan = basePlan("REVERSE_SENT", input.run, `Reverse the run paid ${input.run.payday}`);
  plan.payday = input.run.payday;
  plan.steps = [
    "Say why the run is being reversed.",
    "Check what each person must give back.",
    "Ask the bank today to pull the deposits back. Collect from anyone the bank cannot reach.",
    "Approve. Every paycheck stays on record with a reversal linked to it, and the taxes come back as a credit.",
    "Send the summary to the CPA.",
  ];
  plan.questions = [{ id: "reason", ask: "Why is this run being reversed?", choices: null, defaultValue: null, help: "A short note kept with the payroll records." }];
  if (!wasSent(input.run)) {
    plan.blocks.push(problem("NOT_SENT", "Nothing from this run has gone to the bank yet.", "Use \"Cancel a run not yet sent\" instead."));
    return finish(plan);
  }
  const rules = runRulesFor(input.run.payday);
  if (yearOfDate(input.today) > yearOfDate(input.run.payday)) {
    plan.markForCpa = true;
    plan.blocks.push(problem(
      "DIFFERENT_YEAR",
      `This run was paid in ${yearOfDate(input.run.payday)}. Once the year has ended, the income tax and Form W-2 wages for it cannot be undone; only Social Security and Medicare can be recovered.`,
      `Send it to the CPA, who will use ${rules.corrections.priorQuarterForm} and ${rules.corrections.wageStatementForms.join(" and ")}.`,
    ));
    return finish(plan);
  }
  reverseAll(plan, input);
  if (plan.blocks.length > 0) return finish(plan);
  const total = sum(plan.recoverFromStaff.map((m) => m.cents));
  const taxBack = -sum(plan.taxChange.map((t) => t.cents));
  plan.afterwards = [
    { kind: "RECOVER_MONEY", what: `Ask the bank today to pull back the deposits (${money(total)} in all). For anyone the bank cannot reach, collect the amount shown and keep a receipt.`, dueBy: input.today, forms: [], source: null },
    input.run.taxDepositsPaid
      ? { kind: "TAX_DEPOSIT", what: `${money(taxBack)} of tax for this run was already deposited. Take it off the next deposits for the same quarter where the agency allows, or claim it on the corrected returns.`, dueBy: null, forms: [], source: rules.corrections.source.name }
      : { kind: "TAX_DEPOSIT", what: `Remove this run's taxes (${money(taxBack)}) from the amounts waiting to be deposited.`, dueBy: null, forms: [], source: null },
    ...journalTasks(input.run, false),
    ...filingTasks(plan.records, input.filed, rules),
    { kind: "CPA_REVIEW", what: "Send the CPA the reversal summary: who was paid, what came back, and the tax credit by agency.", dueBy: null, forms: [], source: null },
  ];
  plan.warnings.push(problem("MONEY_ALREADY_OUT", "The money has already left the clinic's account. Reversing the records does not bring it back; the bank request or a repayment does.", "Do not treat this as finished until every amount is back."));
  return finish(plan);
}

const deposited = (run: OriginalRun, cents: Cents, rules: RunRules): AfterTask => (run.taxDepositsPaid
  ? { kind: "TAX_DEPOSIT", what: `${money(cents)} of tax for this was already deposited. Take it off the next deposits for the same return where the agency allows, or claim it on the corrected return.`, dueBy: null, forms: [], source: rules.corrections.source.name }
  : { kind: "TAX_DEPOSIT", what: `Remove ${money(cents)} of tax from the amounts waiting to be deposited.`, dueBy: null, forms: [], source: null });

function unpaidPlan(run: OriginalRun, today: IsoDate): FixPlan {
  const plan = basePlan("REVERSE_UNPAID", run, `Take back pay of ${run.payday} that never went out`);
  plan.payday = run.payday;
  plan.steps = [
    "Pick the people whose pay never went out.",
    "Say why.",
    "A second person approves. Everyone else's pay stays as it is.",
    "Pay them in a new payroll, with the day they will really be paid as its payday.",
  ];
  plan.questions = [{ id: "reason", ask: "Why did this pay not go out?", choices: null, defaultValue: null, help: "A short note kept with the payroll records." }];
  const year = yearOfDate(run.payday);
  // Pay is counted when it could have been drawn on without restriction: 26 CFR 31.3402(a)-1(b).
  if (yearOfDate(today) > year) plan.warnings.push(problem("READY_LAST_YEAR", `Pay that was ready for someone in ${year}, and that they were free to pick up then, still counts as ${year} pay.`, `Go on only if they could not have had it in ${year}. If you are not sure, ask the CPA.`));
  return plan;
}

const voidChecks: AfterTask = { kind: "CANCEL_PAYMENT", what: "Destroy any check already printed for them. Approving this voids it, and the rest of the check list stands.", dueBy: null, forms: [], source: null };

const partJournal = (run: OriginalRun): AfterTask => ({
  kind: "JOURNAL_ENTRY", dueBy: null, forms: [], source: null,
  what: run.journalPosted ? "Post the journal entry for this reversal. The entry for the original run stays." : "The original run is not in the books yet. Post it together with this reversal.",
});

/**
 * Takes named people out of a run others were paid from, because their payment
 * never went out. `paychecks` holds only those people. They were not paid, so
 * the paycheck itself moves no money; only later paychecks that change do.
 * The caller has checked that each payment is still waiting.
 */
export function planReverseUnpaid(input: WholeRunInput): FixPlan {
  const plan = unpaidPlan(input.run, input.today);
  reverseAll(plan, input);
  if (plan.blocks.length > 0) return finish(plan);
  plan.payToStaff = [];
  plan.recoverFromStaff = [];
  for (const p of input.paychecks) {
    const later = plan.records.filter((r) => r.stub.staffId === p.stub.staffId && r.originalRunId !== input.run.runId);
    const cents = sum(later.map((r) => r.stub.netCents));
    if (later.length > 0 && yearOfDate(input.today) > yearOfDate(input.run.payday)) {
      plan.markForCpa = true;
      plan.blocks.push(problem("DIFFERENT_YEAR", `${p.label}: this changes the tax on a later paycheck of ${yearOfDate(input.run.payday)}, and that year has ended.`, "Send this one to the CPA.", p.stub.staffId));
    }
    const line = { staffId: p.stub.staffId, label: p.label, cents: Math.abs(cents), sourceIds: later.map((r) => r.stub.stubId), memo: `Later paychecks after the pay of ${p.stub.payday} was taken back` };
    if (cents > 0) plan.payToStaff.push(line);
    if (cents < 0) plan.recoverFromStaff.push(line);
  }
  if (plan.blocks.length > 0) {
    Object.assign(plan, { records: [], payToStaff: [], recoverFromStaff: [], taxChange: [] });
    return finish(plan);
  }
  const rules = runRulesFor(input.run.payday);
  plan.afterwards = [
    voidChecks,
    ...plan.payToStaff.map((m): AfterTask => ({ kind: "PAY_STAFF", what: `Pay ${m.label} ${money(m.cents)}: their later paychecks held back too much.`, dueBy: null, forms: [], source: null })),
    ...plan.recoverFromStaff.map((m): AfterTask => ({ kind: "RECOVER_MONEY", what: `${m.label}'s later paychecks held back ${money(m.cents)} too little. Agree with them how it comes back.`, dueBy: null, forms: [], source: null })),
    deposited(input.run, -sum(plan.taxChange.map((t) => t.cents)), rules),
    partJournal(input.run),
    ...filingTasks(plan.records, input.filed, rules),
    { kind: "PAY_STAFF", what: "Pay them in a new payroll, dated the day they will really be paid.", dueBy: null, forms: [], source: null },
  ];
  return finish(plan);
}

export interface UnpaidContractorPayment {
  paymentId: string;
  contractorId: string;
  backupWithholdingCents: Cents;
}

/** The same for contractor payments. `returnsFiled`: Form 945 or Form 1099-NEC for the payday's year already went in. */
export function planReverseUnpaidContractors(input: { run: OriginalRun; payments: UnpaidContractorPayment[]; returnsFiled: boolean; today: IsoDate }): FixPlan {
  const { run } = input;
  const plan = unpaidPlan(run, input.today);
  const year = yearOfDate(run.payday);
  const rules = runRulesFor(run.payday);
  const held = sum(input.payments.map((p) => p.backupWithholdingCents));
  if (held > 0) plan.taxChange = [{ agency: AGENCY_OF.BACKUP_WH, cents: -held, lines: [{ code: "BACKUP_WH", cents: -held }] }];
  plan.afterwards = [
    voidChecks,
    ...(held > 0 ? [deposited(run, held, rules)] : []),
    partJournal(run),
    input.returnsFiled
      ? { kind: "AMENDED_FILING", what: `A ${year} contractor return was already filed. Correct Form 1099-NEC${held > 0 ? " and Form 945" : ""} for that year.`, dueBy: null, forms: [...(held > 0 ? ["Form 945-X"] : []), "Form 1099-NEC (corrected)"], source: null }
      : { kind: "FILING", what: `The ${year} contractor returns are not filed yet. They will pick up the corrected figures on their own.`, dueBy: null, forms: ["Form 1099-NEC", ...(held > 0 ? ["Form 945"] : [])], source: null },
    { kind: "PAY_CONTRACTOR", what: "Pay them in a new contractor payment, dated the day they will really be paid.", dueBy: null, forms: [], source: null },
  ];
  return finish(plan);
}

/**
 * The money a fix owes to staff, in the shape the payment batch takes
 * (`buildPaymentBatch({ staffCorrections })`). One payment per person on the
 * fix's payday. Empty while the plan is blocked or has no payday.
 */
export function correctionPaymentsOf(plan: FixPlan, correctionRunId: string): StaffCorrectionInput[] {
  const payday = plan.payday;
  if (!plan.ok || payday === null) return [];
  return plan.payToStaff.filter((m) => m.cents > 0).map((m) => ({
    correctionId: `${correctionRunId}:${m.staffId}`,
    staffId: m.staffId,
    amountCents: m.cents,
    effectiveDate: payday,
    sourceIds: [...m.sourceIds],
    memo: m.memo,
  }));
}
