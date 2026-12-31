// Extra pay: a bonus or commission paid apart from regular pay.
// - Amount: a gross amount, or a net amount that is grossed up to the cent.
// - Federal income tax: together with regular pay (aggregate) by default; the
//   flat IRS rate only when the IRS conditions are met (see rules.ts). The
//   rates themselves, and the required rate on very large bonuses, are the
//   tax engine's; nothing here figures income tax.
// - A bonus that was promised or earned by a formula (non-discretionary)
//   raises the overtime rate for the weeks it covers; the top-up is returned.

import type { Cents, EarningLine, EmployerTaxSettings, IsoDate, PayInput, PayResult, Paystub, PriorRegularPay } from "../contract.ts";
import type { BankCalendar } from "../payments/calendar.ts";
import { calculatePay, splitOvertime } from "../tax/index.ts";
import { runRulesFor } from "./rules.ts";
import type { AppliedRules, PaymentSpeed, PlannedPay, Question, RunPlan, StaffForRun, WorkPeriod } from "./types.ts";
import { workPeriodProblems } from "./offcycle.ts";
import { emptyPlan, engineOptions, enteredGarnishment, finish, hasGarnishment, isWholeCents, money, paydayProblems, problem, sum, yearNotReady } from "./util.ts";

export type ExtraTaxMethod = "AGGREGATE" | "FLAT";

// --- Tax on one planned paycheck ----------------------------------------------

/**
 * Calculates one planned paycheck. Every rate and method, the flat bonus
 * rate included, is the tax engine's; `planned.input.supplemental` names the method.
 */
export function calculatePlanned(planned: PlannedPay): PayResult {
  return calculatePay(planned.input, planned.options);
}

/**
 * The figures the aggregate method needs from a person's last regular
 * paycheck. If bonuses were already paid in the same pay period, pass them
 * so their wages and tax are counted too.
 */
export function priorRegularFrom(regularStub: Paystub, earlierBonusStubsSamePeriod: Paystub[] = []): PriorRegularPay {
  const fit = (s: Paystub) => s.employeeTaxes.find((l) => l.code === "FIT");
  const prior: PriorRegularPay = { fitTaxableWagesCents: fit(regularStub)?.taxableWagesCents ?? 0, fitWithheldCents: fit(regularStub)?.cents ?? 0 };
  if (earlierBonusStubsSamePeriod.length > 0) {
    prior.earlierSupplementalWagesCents = sum(earlierBonusStubsSamePeriod.map((s) => fit(s)?.taxableWagesCents ?? 0));
    prior.earlierSupplementalFitWithheldCents = sum(earlierBonusStubsSamePeriod.map((s) => fit(s)?.cents ?? 0));
  }
  return prior;
}

/** True when any of these regular paychecks had federal income tax taken. Pass this year's and last year's. */
export function hadIncomeTaxWithheld(regularStubs: Paystub[]): boolean {
  return regularStubs.some((s) => (s.employeeTaxes.find((l) => l.code === "FIT")?.cents ?? 0) > 0);
}

// --- Gross-up ---------------------------------------------------------------

export interface GrossUpOptions {
  /** Engine runs allowed before giving up. */
  maxIterations?: number;
  /** The search stops if the gross would pass this. Default: 4 times the net wanted. */
  maxGrossCents?: number;
}

export type GrossUpResult =
  | { ok: true; grossCents: Cents; netCents: Cents; iterations: number }
  | { ok: false; reason: "BAD_TARGET" | "NO_EXACT_GROSS" | "OVER_LIMIT"; message: string; closestGrossCents: Cents | null; closestNetCents: Cents | null; iterations: number };

/**
 * Finds the gross amount whose net pay is exactly `targetNetCents`, by
 * running `netFor` (the tax engine) again and again. Each step moves the
 * gross by the amount the net is off; because Colorado withholding rounds to
 * whole dollars the net can step back by a dollar, so a short walk around
 * the answer finishes the search. Fails clearly instead of returning a near miss.
 */
export function grossUpToNet(targetNetCents: Cents, netFor: (grossCents: Cents) => Cents, options: GrossUpOptions = {}): GrossUpResult {
  const maxIterations = options.maxIterations ?? 200;
  if (!isWholeCents(targetNetCents) || targetNetCents <= 0) {
    return { ok: false, reason: "BAD_TARGET", message: "The net amount wanted must be more than zero.", closestGrossCents: null, closestNetCents: null, iterations: 0 };
  }
  const maxGross = options.maxGrossCents ?? targetNetCents * 4;
  let iterations = 0;
  let best: { gross: Cents; net: Cents } | null = null;
  const seen = new Map<Cents, Cents>();
  const tryGross = (gross: Cents): Cents | null => {
    if (seen.has(gross)) return seen.get(gross)!;
    if (iterations >= maxIterations) return null;
    iterations++;
    const net = netFor(gross);
    seen.set(gross, net);
    if (best === null || Math.abs(net - targetNetCents) < Math.abs(best.net - targetNetCents)) best = { gross, net };
    return net;
  };
  const fail = (reason: "NO_EXACT_GROSS" | "OVER_LIMIT", message: string): GrossUpResult => {
    const b = best as { gross: Cents; net: Cents } | null;
    return { ok: false, reason, message, closestGrossCents: b?.gross ?? null, closestNetCents: b?.net ?? null, iterations };
  };

  let gross = targetNetCents;
  for (;;) {
    if (gross > maxGross) {
      return fail("OVER_LIMIT", `No gross amount up to ${money(maxGross)} gives a net of ${money(targetNetCents)}. Check the deductions on this pay, or enter a gross amount instead.`);
    }
    const net = tryGross(gross);
    if (net === null) break;
    if (net === targetNetCents) return { ok: true, grossCents: gross, netCents: net, iterations };
    const next = gross + (targetNetCents - net);
    if (next <= 0 || seen.has(next)) break; // going in circles: walk the neighbourhood below
    gross = next;
  }
  // Walk outwards a cent at a time from the closest gross found.
  const centre = (best as { gross: Cents; net: Cents } | null)?.gross ?? targetNetCents;
  for (let step = 1; iterations < maxIterations; step++) {
    for (const candidate of [centre + step, centre - step]) {
      if (candidate <= 0 || candidate > maxGross) continue;
      const net = tryGross(candidate);
      if (net === null) break;
      if (net === targetNetCents) return { ok: true, grossCents: candidate, netCents: net, iterations };
    }
  }
  return fail("NO_EXACT_GROSS", `Could not find a gross amount that nets exactly ${money(targetNetCents)} after ${iterations} tries. Enter a gross amount instead.`);
}

// --- Overtime top-up after a bonus -------------------------------------------

export interface BonusWeek {
  weekStart: IsoDate;
  /** Base hourly rate in cents. */
  hourlyRateCents: number;
  /** All hours worked that week, overtime included. */
  totalHoursWorked: number;
  overtimeHours: number;
  /**
   * The part of `overtimeHours` federal law requires: hours over 40 in the
   * workweek. The rest is overtime only Colorado requires. No default; the
   * two are kept apart because Form W-2 box 12 code TT counts only the
   * federal premium.
   */
  federalOvertimeHours: number;
  /** The part of the bonus earned this week, when it is known. Needed for BY_WEEK. */
  bonusCents?: Cents;
}

/**
 * How the bonus is spread over the weeks it covers (29 CFR 778.209):
 * BY_WEEK when the amount earned each week is known; otherwise an equal
 * amount each week, or an equal amount each hour worked.
 */
export type BonusAllocation = "BY_WEEK" | "EQUAL_PER_WEEK" | "EQUAL_PER_HOUR";

export interface OvertimeTopUp {
  totalCents: Cents;
  /** The part of the top-up for federal overtime hours (OVERTIME_PREMIUM_FLSA). */
  flsaCents: Cents;
  /** The rest: overtime only Colorado requires (OVERTIME_PREMIUM_CO). The two add up to `totalCents`. */
  coCents: Cents;
  allocation: BonusAllocation;
  weeks: { weekStart: IsoDate; bonusShareCents: Cents; overtimeHours: number; federalOvertimeHours: number; regularRateCents: number; topUpCents: Cents; topUpFlsaCents: Cents; topUpCoCents: Cents }[];
}

/** Splits `total` by `weights` so the parts add up exactly (largest remainders get the spare cents). */
function shareOut(total: Cents, weights: number[]): Cents[] {
  const all = sum(weights);
  if (all <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / all);
  const parts = exact.map((x) => Math.floor(x));
  let spare = total - sum(parts);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const o of order) {
    if (spare <= 0) break;
    parts[o.i]++;
    spare--;
  }
  return parts;
}

/** The extra overtime owed for each week because the bonus raises the regular rate. */
export function overtimeTopUp(bonusCents: Cents, weeks: BonusWeek[], allocation: BonusAllocation): OvertimeTopUp {
  if (!isWholeCents(bonusCents) || bonusCents < 0) throw new Error("The bonus must be a whole number of cents, zero or more.");
  let shares: Cents[];
  if (allocation === "BY_WEEK") {
    shares = weeks.map((w) => w.bonusCents ?? 0);
    if (sum(shares) !== bonusCents) throw new Error("The weekly bonus amounts do not add up to the bonus.");
  } else if (allocation === "EQUAL_PER_WEEK") {
    shares = shareOut(bonusCents, weeks.map(() => 1));
  } else {
    shares = shareOut(bonusCents, weeks.map((w) => Math.round(w.totalHoursWorked * 1000)));
  }
  const out = weeks.map((w, i) => {
    const week = {
      hourlyRateCents: w.hourlyRateCents,
      totalHoursWorked: w.totalHoursWorked,
      overtimeHours: w.overtimeHours,
      federalOvertimeHours: w.federalOvertimeHours,
    };
    const split = splitOvertime({ ...week, nondiscretionaryBonusCents: shares[i] });
    // The same week with no bonus: what was already paid as overtime premium.
    const before = splitOvertime({ ...week, nondiscretionaryBonusCents: 0 });
    const topUpCents = split.overtimePremiumCents - before.overtimePremiumCents;
    const topUpFlsaCents = split.overtimePremiumFlsaCents - before.overtimePremiumFlsaCents;
    return {
      weekStart: w.weekStart,
      bonusShareCents: shares[i],
      overtimeHours: w.overtimeHours,
      federalOvertimeHours: w.federalOvertimeHours,
      regularRateCents: split.regularRateCents,
      topUpCents,
      topUpFlsaCents,
      topUpCoCents: topUpCents - topUpFlsaCents,
    };
  });
  const totalCents = sum(out.map((w) => w.topUpCents));
  const flsaCents = sum(out.map((w) => w.topUpFlsaCents));
  return { totalCents, flsaCents, coCents: totalCents - flsaCents, allocation, weeks: out };
}

// --- The run -----------------------------------------------------------------

export interface ExtraPayPerson extends StaffForRun {
  amount: { kind: "GROSS"; cents: Cents } | { kind: "NET"; cents: Cents };
  /**
   * The person's most recent regular paycheck (see `priorRegularFrom`), with
   * any bonuses already paid in the same pay period. Null when they have none yet.
   */
  lastRegularPay: PriorRegularPay | null;
  /** True when income tax was taken from this person's regular wages this calendar year or last. */
  incomeTaxWithheldFromRegularWagesThisOrLastYear: boolean;
  /** True for people who earn overtime (hourly and other non-exempt staff). */
  earnsOvertime: boolean;
  /** The weeks the bonus covers. Needed for a non-discretionary bonus to someone who earns overtime. */
  weeks?: BonusWeek[];
  garnishmentCents?: Cents | null;
}

export interface ExtraPayInput {
  payType: "BONUS" | "COMMISSION";
  /**
   * False when the pay was promised ahead of time or follows a formula
   * (attendance, production, commission). Those count toward overtime.
   */
  discretionary: boolean;
  /** Leave out for the default: together with regular pay. */
  taxMethod?: ExtraTaxMethod;
  bonusAllocation?: BonusAllocation;
  name?: string | null;
  people: ExtraPayPerson[];
  workPeriod: WorkPeriod;
  today: IsoDate;
  payday?: IsoDate | null;
  paymentSpeed: PaymentSpeed;
  bankCalendar: BankCalendar;
  employer: EmployerTaxSettings;
  grossUp?: GrossUpOptions;
}

export interface ExtraPayLine {
  staffId: string;
  /** The bonus or commission itself. */
  grossCents: Cents;
  /** Set when a net amount was asked for. */
  grossedUpFromNetCents: Cents | null;
  overtimeTopUp: OvertimeTopUp | null;
  result: PayResult;
}

export interface ExtraPayPlan extends RunPlan {
  taxMethod: ExtraTaxMethod;
  /** True when the flat rate is allowed for everyone on the run. */
  flatRateAllowed: boolean;
  earliestPayday: IsoDate | null;
  lines: ExtraPayLine[];
}

export function planExtraPayRun(input: ExtraPayInput): ExtraPayPlan {
  const taxMethod: ExtraTaxMethod = input.taxMethod ?? "AGGREGATE";
  const applies: AppliedRules = {
    payrollTaxes: true,
    fitMethod: taxMethod === "FLAT" ? "FLAT_SUPPLEMENTAL" : "AGGREGATE",
    benefits: false,
    otherDeductions: false,
    summary: taxMethod === "FLAT"
      ? "Federal income tax is taken at the flat IRS rate for extra pay. All other payroll taxes apply. Regular deductions are left off."
      : "Federal income tax is figured together with the last regular paycheck. All other payroll taxes apply. Regular deductions are left off.",
  };
  const what = input.payType === "COMMISSION" ? "Commission" : "Bonus";
  const plan: ExtraPayPlan = {
    ...emptyPlan("EXTRA_PAY", (input.name ?? "").trim() || `${what} for ${input.workPeriod.periodStart} to ${input.workPeriod.periodEnd}`, applies),
    taxMethod,
    flatRateAllowed: false,
    earliestPayday: null,
    lines: [],
  };
  plan.periodStart = input.workPeriod.periodStart;
  plan.periodEnd = input.workPeriod.periodEnd;
  plan.steps = [
    "Pick who gets extra pay and enter each amount, before tax or as take-home.",
    "Say whether it was promised or earned by a formula. If so, overtime for those weeks is topped up.",
    "Pick the payday. The earliest possible day is filled in.",
    "Check the totals, then approve.",
  ];

  plan.blocks.push(...workPeriodProblems(input.workPeriod, input.today));
  const when = paydayProblems(input.payday ?? null, input.today, input.paymentSpeed, input.bankCalendar);
  plan.blocks.push(...when.blocks);
  plan.payday = when.payday;
  plan.earliestPayday = when.earliest;
  if (plan.blocks.length > 0 || plan.payday === null) {
    plan.questions = extraQuestions(false);
    return finish(plan);
  }
  const payday = plan.payday;
  const notReady = yearNotReady(payday);
  if (notReady) {
    plan.blocks.push(notReady);
    plan.questions = extraQuestions(false);
    return finish(plan);
  }
  const rules = runRulesFor(payday);
  plan.flatRateAllowed = input.people.length > 0 && input.people.every((p) => p.incomeTaxWithheldFromRegularWagesThisOrLastYear);
  plan.questions = extraQuestions(plan.flatRateAllowed);
  if (input.people.length === 0) {
    plan.blocks.push(problem("NOBODY_TO_PAY", "Nobody was picked.", "Pick at least one person."));
  }

  for (const p of input.people) {
    if (!isWholeCents(p.amount.cents) || p.amount.cents <= 0) {
      plan.blocks.push(problem("BAD_AMOUNT", `${p.label}: the amount must be more than zero.`, "Enter the amount again.", p.staffId));
      continue;
    }
    let garnishment = 0;
    if (hasGarnishment(p.regularDeductions)) {
      if (p.garnishmentCents === undefined || p.garnishmentCents === null) {
        plan.warnings.push(problem(
          "GARNISHMENT_NOT_SET",
          `${p.label} has a garnishment order. Nothing is being taken for it on this payment.`,
          "Read the order. Most orders cover bonuses too, so enter the amount to take, or enter 0 if it does not apply.",
          p.staffId,
        ));
      } else if (!isWholeCents(p.garnishmentCents) || p.garnishmentCents < 0) {
        plan.blocks.push(problem("BAD_AMOUNT", `${p.label}: the garnishment amount is not valid.`, "Enter it again.", p.staffId));
        continue;
      } else {
        garnishment = p.garnishmentCents;
      }
    }

    const needsTopUp = !input.discretionary && p.earnsOvertime;
    if (needsTopUp && !p.weeks) {
      plan.blocks.push(problem(
        "OVERTIME_WEEKS_NEEDED",
        `${p.label} earns overtime and this pay counts toward their overtime rate, so the weeks it covers are needed.`,
        "Add each week's hours and overtime hours for the period this pay covers.",
        p.staffId,
      ));
      continue;
    }
    const allocation: BonusAllocation = input.bonusAllocation ?? "EQUAL_PER_WEEK";
    const topUpFor = (gross: Cents) => (needsTopUp ? overtimeTopUp(gross, p.weeks!, allocation) : null);
    const earningsFor = (gross: Cents): EarningLine[] => {
      const topUp = topUpFor(gross);
      const lines: EarningLine[] = [{ kind: input.payType, hours: null, cents: gross }];
      // The top-up is overtime premium: the federal part and the Colorado-only part go on their own lines.
      if (topUp && topUp.flsaCents > 0) lines.push({ kind: "OVERTIME_PREMIUM_FLSA", hours: null, cents: topUp.flsaCents });
      if (topUp && topUp.coCents > 0) lines.push({ kind: "OVERTIME_PREMIUM_CO", hours: null, cents: topUp.coCents });
      return lines;
    };
    const build = (gross: Cents): PlannedPay | { problem: ReturnType<typeof problem> } => {
      const earnings = earningsFor(gross);
      const engine = engineOptions({
        person: p,
        earnings,
        method: taxMethod,
        flatAllowed: p.incomeTaxWithheldFromRegularWagesThisOrLastYear,
        lastRegularPay: p.lastRegularPay,
      });
      if ("problem" in engine) return engine;
      const input_: PayInput = {
        staffId: p.staffId,
        payday,
        periodStart: input.workPeriod.periodStart,
        periodEnd: input.workPeriod.periodEnd,
        earnings,
        deductions: garnishment > 0 ? [enteredGarnishment(p.regularDeductions, garnishment)] : [],
        reimbursementCents: 0,
        yearToDate: { ...p.yearToDate },
        profile: p.profile,
        employer: input.employer,
        supplemental: engine.supplemental,
        denverOpt: p.denverOpt ?? null,
      };
      return {
        input: input_,
        options: engine.options,
        fitMethod: engine.fitMethod,
        note: `${what}${p.amount.kind === "NET" ? ", worked back from the take-home amount wanted" : ""}.`,
      };
    };
    const first = build(p.amount.cents);
    if ("problem" in first) {
      plan.blocks.push(first.problem);
      continue;
    }

    let gross = p.amount.cents;
    if (p.amount.kind === "NET") {
      // The engine never withholds more than the pay can cover, so net pay
      // still never rises by more than a cent per cent of gross; the search holds.
      const found = grossUpToNet(p.amount.cents, (g) => calculatePlanned(build(g) as PlannedPay).netCents, input.grossUp);
      if (found.ok === false) {
        plan.blocks.push(problem("GROSS_UP_FAILED", `${p.label}: ${found.message}`, "Enter the amount before tax instead.", p.staffId));
        continue;
      }
      gross = found.grossCents;
    }
    const planned = build(gross) as PlannedPay;
    const topUp = topUpFor(gross);
    let result: PayResult;
    try {
      result = calculatePlanned(planned);
    } catch (e) {
      plan.blocks.push(problem("CANNOT_FIGURE", `${p.label}: ${(e as Error).message}`, "Check this person's tax details.", p.staffId));
      continue;
    }
    if (topUp && topUp.totalCents > 0) {
      plan.warnings.push(problem(
        "OVERTIME_TOP_UP",
        `${p.label}: this pay raises their overtime rate for the weeks it covers, so ${money(topUp.totalCents)} more overtime is owed and has been added.`,
        null,
        p.staffId,
      ));
      if (taxMethod === "AGGREGATE") {
        plan.warnings.push(problem(
          "TAXED_AS_ONE_PAYCHECK",
          `${p.label}: because overtime wages are on this check, the IRS treats the whole check as one regular paycheck for income tax.`,
          null,
          p.staffId,
        ));
      }
    }
    if (!input.discretionary && !p.earnsOvertime) {
      plan.warnings.push(problem("NO_OVERTIME_CHECK", `${p.label} is marked as not earning overtime, so no overtime top-up was figured.`, "Check that this is right.", p.staffId));
    }
    for (const w of result.warnings) plan.warnings.push(problem("TAX_NOTE", `${p.label}: ${w}`, null, p.staffId));
    plan.payInputs.push(planned);
    plan.lines.push({
      staffId: p.staffId,
      grossCents: gross,
      grossedUpFromNetCents: p.amount.kind === "NET" ? p.amount.cents : null,
      overtimeTopUp: topUp,
      result,
    });
  }

  plan.afterwards = [
    { kind: "PAY_STAFF", what: "Send each person's extra pay on the payday chosen.", dueBy: payday, forms: [], source: null },
    { kind: "TAX_DEPOSIT", what: "This payday adds to the taxes owed. Check whether a deposit is due sooner because of it.", dueBy: null, forms: [], source: null },
    { kind: "JOURNAL_ENTRY", what: "Post one journal entry for this run to the books.", dueBy: null, forms: [], source: null },
    { kind: "FILING", what: "This pay goes on the quarter's Form 941 and Colorado reports, and on each person's Form W-2.", dueBy: null, forms: ["Form 941", "Form W-2"], source: rules.supplemental.source.name },
  ];
  return finish(plan);
}

function extraQuestions(flatAllowed: boolean): Question[] {
  const methodChoices = [{ value: "AGGREGATE", label: "Together with regular pay (usual)" }];
  if (flatAllowed) methodChoices.push({ value: "FLAT", label: "Flat IRS rate for extra pay" });
  return [
    { id: "people", ask: "Who gets extra pay, and how much?", choices: null, defaultValue: null, help: "Enter the amount before tax, or the take-home amount you want them to get." },
    { id: "amountKind", ask: "Is the amount before tax or take-home?", choices: [{ value: "GROSS", label: "Before tax" }, { value: "NET", label: "Take-home" }], defaultValue: "GROSS", help: "For take-home, the amount before tax is worked out so the person gets exactly what you entered." },
    { id: "discretionary", ask: "Was this pay promised ahead of time or earned by a formula?", choices: [{ value: "no", label: "No, it is a surprise gift" }, { value: "yes", label: "Yes" }], defaultValue: "yes", help: "Promised or formula pay counts toward overtime for the weeks it covers. Commissions always do." },
    { id: "taxMethod", ask: "How should federal income tax be taken?", choices: methodChoices, defaultValue: "AGGREGATE", help: flatAllowed ? "The flat rate is simpler but can take more or less than the person's usual tax." : "The flat rate is not available: it needs federal income tax to have been taken from each person's regular wages this year or last." },
    { id: "payday", ask: "When should they be paid?", choices: null, defaultValue: null, help: "The earliest day the money can arrive is filled in for you." },
  ];
}
