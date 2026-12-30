// One paycheck: gross pay in, every tax line and net pay out.
// Pure: no clock, no I/O, no environment. Money is whole cents.
//
// Rounding used here (each also stated where it is applied):
// - Federal income tax: see federal.ts (nearest cent, half up).
// - Colorado withholding: see colorado.ts (nearest whole dollar, half up).
// - Percentage taxes on a wage base (Social Security, Medicare, FUTA,
//   Colorado unemployment, FAMLI): the running-total method. The tax is
//   (year-to-date taxable wages + this paycheck's) times the rate, rounded to
//   the nearest cent, half up, minus the tax already figured this year. The
//   year's total is then exact on every paycheck, and lands exactly on the
//   yearly maximum when a wage cap is reached. This needs the year-to-date
//   tax for the code (`yearToDate.taxCents`). When that is not given, this
//   paycheck's taxable wages times the rate is rounded on its own and a
//   warning says so.
// - Additional Medicare Tax and the flat-rate bonus tax: this paycheck's
//   taxable amount times the rate, nearest cent, half up.
//
// Limit on withholding. Nothing is withheld that the paycheck cannot cover.
// Employee-side amounts are taken from gross pay in this order, and each is
// cut back to what is left:
//   1. Social Security, Medicare, Additional Medicare
//   2. Colorado FAMLI employee share
//   3. Federal income tax figured from the W-4 (without the extra amount)
//   4. Colorado withholding figured from DR 1098 (without the extra amount)
//   5. Denver occupational privilege tax, when switched on
//   -- everything above is mandatory. The two below are voluntary, and are
//      taken only from pay left after the mandatory taxes AND every
//      deduction, so a voluntary extra can never push net pay below zero --
//   6. W-4 extra withholding (Step 4(c), or line 6 on an old form)
//   7. DR 0004 extra withholding
// Deductions themselves are the caller's business: when mandatory taxes and
// deductions (a garnishment, for example) come to more than the pay, net pay
// is below zero, a warning says so, and the caller must not pay the check.
//
// Reversals. A paycheck with gross pay below zero is not figured. Every tax
// line is zero and a warning tells the caller to use the correction path.

import type {
  CoSuiRate,
  CoSuiRates,
  Deduction,
  EarningKind,
  PayInput,
  PayResult,
  PriorRegularPay,
  SupplementalWithholding,
  TaxCode,
  TaxLine,
} from "../contract.ts";
import { CO_SUI_CODES, EARNING_KINDS, EMPLOYEE_TAX_CODES, EMPLOYER_TAX_CODES } from "../contract.ts";
import type { CalculateOptions } from "./types.ts";
import type { ColoradoTables, FederalTables } from "./tables/types.ts";
import { coloradoTablesFor, denverTablesFor, federalTablesFor } from "./tables/index.ts";
import { federalIncomeTaxParts, validateW4 } from "./federal.ts";
import { coloradoWithholdingCents, validateDr0004 } from "./colorado.ts";
import { assertWhole, dollars, isRealDate, mulDivRound, safeMul, safeSum } from "./money.ts";

/** Earning kinds that are supplemental wages (Publication 15 section 7). */
const SUPPLEMENTAL_KINDS: readonly EarningKind[] = ["BONUS", "COMMISSION"];

/** Codes a deduction can lower or a person can be exempt from: the ones on a paycheck. */
const PAYCHECK_CODES: readonly TaxCode[] = [...EMPLOYEE_TAX_CODES, ...EMPLOYER_TAX_CODES];

/** Codes with a wage base a deduction can lower (the Denver tax is a flat amount). */
const LOWERABLE_CODES: readonly TaxCode[] = PAYCHECK_CODES.filter((c) => c !== "DEN_OPT_EE" && c !== "DEN_OPT_ER");

// Codes that share one wage base. A deduction that lowers any code in a
// group lowers the wages for the whole group, because the employee and
// employer halves of a tax are always figured on the same wages.
const GROUPS = {
  FIT: ["FIT"],
  SS: ["SS_EE", "SS_ER"],
  MED: ["MED_EE", "MED_ER", "ADDL_MED"],
  FUTA: ["FUTA"],
  CO_SIT: ["CO_SIT"],
  CO_SUI: ["CO_SUI_BASE", "CO_SUI_SUPPORT", "CO_SUI_SOLVENCY"],
  FAMLI: ["CO_FAMLI_EE", "CO_FAMLI_ER"],
} as const satisfies Record<string, readonly TaxCode[]>;

type Group = keyof typeof GROUPS;

function nonNegative(v: number, name: string): void {
  assertWhole(v, name);
  if (v < 0) throw new Error(`${name} cannot be below zero.`);
}

function optionalNonNegative(v: number | undefined, name: string): number | undefined {
  if (v !== undefined) nonNegative(v, name);
  return v;
}

function validate(input: PayInput, periodsAllowed: number[]): void {
  if (!input || typeof input !== "object") throw new Error("Pay input is missing.");
  if (!input.profile || input.profile.staffId !== input.staffId) {
    throw new Error("The tax profile does not belong to this staff member.");
  }
  for (const k of ["periodStart", "periodEnd"] as const) {
    if (!isRealDate(input[k])) throw new Error(`${k} must be a real date like 2027-05-14. Got: ${String(input[k])}`);
  }
  if (input.periodStart > input.periodEnd) throw new Error("The pay period starts after it ends.");
  if (!Array.isArray(input.earnings)) throw new Error("Earnings must be a list.");
  for (const e of input.earnings) {
    if (!EARNING_KINDS.includes(e.kind)) throw new Error(`Unknown earning kind: ${String(e.kind)}`);
    assertWhole(e.cents, `Earning ${e.kind} cents`);
    if (e.cents < 0 && e.kind !== "ADJUSTMENT") {
      throw new Error(`Earning ${e.kind} cannot be below zero. Use an ADJUSTMENT line to take pay back.`);
    }
  }
  if (!Array.isArray(input.deductions)) throw new Error("Deductions must be a list.");
  for (const d of input.deductions) {
    nonNegative(d.cents, `Deduction "${d.label}" cents`);
    if (!Array.isArray(d.lowers)) throw new Error(`Deduction "${d.label}" needs a "lowers" list.`);
    for (const c of d.lowers) {
      if (!LOWERABLE_CODES.includes(c)) throw new Error(`Deduction "${d.label}" lowers an unknown tax code: ${String(c)}`);
    }
  }
  nonNegative(input.reimbursementCents, "reimbursementCents");
  const ytd = input.yearToDate;
  if (!ytd) throw new Error("Year-to-date wages are missing.");
  for (const k of ["grossCents", "socialSecurityWagesCents", "medicareWagesCents", "futaWagesCents", "coSuiWagesCents", "coFamliWagesCents"] as const) {
    nonNegative(ytd[k], `yearToDate.${k}`);
  }
  if (ytd.supplementalWagesCents !== null) nonNegative(ytd.supplementalWagesCents, "yearToDate.supplementalWagesCents");
  if (!ytd.taxCents || typeof ytd.taxCents !== "object") throw new Error("yearToDate.taxCents must be a list of taxes by code. Use {} when none are known.");
  for (const [code, cents] of Object.entries(ytd.taxCents)) {
    if (!PAYCHECK_CODES.includes(code as TaxCode)) throw new Error(`yearToDate.taxCents has an unknown tax code: ${code}`);
    nonNegative(cents as number, `yearToDate.taxCents.${code}`);
  }
  const er = input.employer;
  if (!er) throw new Error("Employer tax settings are missing.");
  if (!periodsAllowed.includes(er.payPeriodsPerYear)) {
    throw new Error(`Pay periods per year must be one of ${periodsAllowed.join(", ")}. Got: ${String(er.payPeriodsPerYear)}`);
  }
  if (typeof er.famliEmployerSharePaid !== "boolean") throw new Error("famliEmployerSharePaid must be true or false.");
  if (typeof er.denverOptEnabled !== "boolean") throw new Error("denverOptEnabled must be true or false.");
  validateW4(input.profile.w4);
  validateDr0004(input.profile.dr0004);
  if (!Array.isArray(input.profile.exemptFrom)) throw new Error("exemptFrom must be a list.");
  for (const c of input.profile.exemptFrom) {
    if (!PAYCHECK_CODES.includes(c)) throw new Error(`exemptFrom has an unknown tax code: ${String(c)}`);
  }
  // Colorado unemployment is one tax in three parts: a person is in or out of all of it.
  const suiExempt = CO_SUI_CODES.filter((c) => input.profile.exemptFrom.includes(c)).length;
  if (suiExempt !== 0 && suiExempt !== CO_SUI_CODES.length) {
    throw new Error("exemptFrom must list all three Colorado unemployment codes (CO_SUI_BASE, CO_SUI_SUPPORT, CO_SUI_SOLVENCY) or none of them.");
  }
}

/** The itemised rates are the source of truth. Each must cover the payday. */
function validateSuiRates(rates: CoSuiRates | undefined, payday: string): void {
  if (!rates || typeof rates !== "object") {
    throw new Error("The Colorado unemployment rate is missing or not valid. Enter the three rates from the state's rate notice.");
  }
  let sum = 0;
  for (const name of ["base", "support", "solvency"] as const) {
    const r: CoSuiRate = rates[name];
    if (!r || !Number.isSafeInteger(r.ratePerMillion) || r.ratePerMillion < 0 || r.ratePerMillion > 1_000_000) {
      throw new Error(`The Colorado unemployment ${name} rate is missing or not valid. Enter it from the state's rate notice.`);
    }
    if (!isRealDate(r.effectiveFrom)) {
      throw new Error(`The Colorado unemployment ${name} rate needs a real start date like 2027-01-01.`);
    }
    if (r.effectiveTo !== undefined && (!isRealDate(r.effectiveTo) || r.effectiveTo < r.effectiveFrom)) {
      throw new Error(`The Colorado unemployment ${name} rate has an end date that is not valid.`);
    }
    // With no end date, a rate covers only its own calendar year.
    const until = r.effectiveTo ?? `${r.effectiveFrom.slice(0, 4)}-12-31`;
    if (payday < r.effectiveFrom || payday > until) {
      throw new Error(
        `The Colorado unemployment ${name} rate covers ${r.effectiveFrom} to ${until}, not payday ${payday}. Enter the rate from the current rate notice.`,
      );
    }
    sum += r.ratePerMillion;
  }
  if (sum > 1_000_000) throw new Error("The Colorado unemployment rates add up to more than 100%.");
}

function lowersGroup(d: Deduction, group: Group): boolean {
  const codes: readonly TaxCode[] = GROUPS[group];
  return d.lowers.some((c) => codes.includes(c));
}

/** Part of this paycheck's wages that is still under a yearly cap. */
function underCap(wages: number, ytd: number, cap: number): number {
  return Math.min(wages, Math.max(0, cap - ytd));
}

/** wages * rate, nearest cent, half up. Rate is in basis points (100 = 1%). */
function pct(wagesCents: number, basisPoints: number): number {
  return mulDivRound(wagesCents, basisPoints, 10000);
}

/** Warnings about a deduction whose `lowers` list does not fit its kind. */
function deductionWarnings(d: Deduction, fed: FederalTables, co: ColoradoTables): string[] {
  const out: string[] = [];
  if (d.kind === "GARNISHMENT" || d.kind === "OTHER_POSTTAX") {
    if (d.lowers.length > 0) {
      out.push(`"${d.label}" is an after-tax deduction but is set to lower taxable wages (${d.lowers.join(", ")}). Check its setup.`);
    }
    return out;
  }
  if (d.lowers.length === 0) {
    out.push(`"${d.label}" is a pre-tax deduction but lowers no taxable wages. Check its setup.`);
  }
  if (d.kind === "RETIREMENT_PRETAX") {
    const still = [...fed.retirementDeferrals.stillTaxedFor];
    if (co.unemployment.retirementDeferralsAreWages) still.push(...CO_SUI_CODES);
    const wrong = d.lowers.filter((c) => still.includes(c));
    if (wrong.length > 0) {
      out.push(`"${d.label}" is a retirement deduction but is set to lower ${wrong.join(", ")} wages. Retirement deferrals normally stay taxable for those. Check its setup.`);
    }
  }
  return out;
}

interface FitResult {
  beforeExtraCents: number;
  extraCents: number;
}

/**
 * Federal income tax for this paycheck, following Publication 15 section 7
 * when there is a bonus. Throws when a bonus is paid on its own and the
 * caller has not chosen a method.
 */
function federalIncomeTax(
  input: PayInput,
  fed: FederalTables,
  grossCents: number,
  fitWagesCents: number,
  fitLoweredCents: number,
  warnings: string[],
): FitResult {
  const w4 = input.profile.w4;
  const periods = input.employer.payPeriodsPerYear;
  const sup = fed.supplemental;

  const choice: SupplementalWithholding | undefined = input.supplemental ?? undefined;
  if (choice && choice.method !== "AGGREGATE" && choice.method !== "FLAT_RATE") {
    throw new Error(`Unknown bonus withholding method: ${String((choice as { method?: unknown }).method)}`);
  }

  const bonusCents = safeSum(input.earnings.filter((e) => SUPPLEMENTAL_KINDS.includes(e.kind)).map((e) => e.cents), "Bonus pay");
  const regularCents = grossCents - bonusCents;
  if (bonusCents === 0) {
    if (choice) throw new Error("A bonus withholding method was given, but this check has no BONUS line or COMMISSION line.");
    return w4.exempt ? { beforeExtraCents: 0, extraCents: 0 } : federalIncomeTaxParts(fitWagesCents, periods, w4, fed);
  }

  // Pre-tax deductions come out of regular wages first, then the bonus.
  const regularFit = Math.max(0, regularCents - fitLoweredCents);
  const bonusFit = fitWagesCents - regularFit;
  const bonusOnly = regularCents <= 0;

  // An exempt W-4 needs no method: nothing is withheld from the bonus, apart
  // from the required rate on bonus pay over the yearly threshold below.
  if (bonusOnly && !choice && !w4.exempt) {
    throw new Error(
      "This check is a bonus with no regular wages, so federal income tax cannot be figured yet. " +
        "Choose a method: combine it with the last regular paycheck, or use the flat rate.",
    );
  }
  if (!bonusOnly && choice?.aggregateWith) {
    throw new Error(
      "This check already has regular wages, so the bonus is taxed with them as one payment. " +
        "Do not also give a last regular paycheck to combine with.",
    );
  }
  if (bonusOnly && choice?.method === "AGGREGATE" && !choice.aggregateWith) {
    throw new Error("To combine a stand-alone bonus with regular wages, give the last regular paycheck's wages and tax withheld.");
  }
  if (choice?.method === "FLAT_RATE" && choice.incomeTaxWithheldFromRegularWages !== true) {
    throw new Error(
      "The flat rate is allowed only when federal income tax was withheld from this employee's regular wages this year or last year. " +
        "Confirm that, or combine the bonus with regular wages instead.",
    );
  }

  // Bonus pay over the yearly threshold is taxed at the top rate, whatever
  // the W-4 says (including exempt). The rest follows the chosen method.
  let ytdBonus = input.yearToDate.supplementalWagesCents;
  if (ytdBonus === null) {
    ytdBonus = 0;
    warnings.push(`Year-to-date bonus pay was not given. The ${dollars(sup.yearlyThresholdCents)} bonus rule was checked against this check only.`);
  }
  const overCents = bonusFit - underCap(bonusFit, ytdBonus, sup.yearlyThresholdCents);
  const mandatoryCents = pct(overCents, sup.overThresholdRateBasisPoints);
  const bonusUnder = bonusFit - overCents;
  if (overCents > 0) {
    warnings.push(`Bonus pay this year is over ${dollars(sup.yearlyThresholdCents)}. ${dollars(overCents)} of this bonus was taxed at the required top rate.`);
  }
  if (w4.exempt) return { beforeExtraCents: mandatoryCents, extraCents: 0 };

  if (choice?.method === "FLAT_RATE") {
    // Method 1a. Regular wages on the same check are figured the normal way.
    const regular = bonusOnly ? { beforeExtraCents: 0, extraCents: 0 } : federalIncomeTaxParts(regularFit, periods, w4, fed);
    return {
      beforeExtraCents: regular.beforeExtraCents + pct(bonusUnder, sup.flatRateBasisPoints) + mandatoryCents,
      extraCents: regular.extraCents,
    };
  }
  if (!bonusOnly) {
    // Bonus paid with regular wages: one payment for a regular payroll period.
    const together = federalIncomeTaxParts(regularFit + bonusUnder, periods, w4, fed);
    return { beforeExtraCents: together.beforeExtraCents + mandatoryCents, extraCents: together.extraCents };
  }
  // Method 1b for a stand-alone bonus: tax the regular wages, any earlier
  // bonuses in the period and this bonus as one payment, then take off what
  // was already withheld from the regular wages and the earlier bonuses.
  const prior = choice!.aggregateWith as PriorRegularPay;
  nonNegative(prior.fitTaxableWagesCents, "aggregateWith.fitTaxableWagesCents");
  nonNegative(prior.fitWithheldCents, "aggregateWith.fitWithheldCents");
  const earlierWages = optionalNonNegative(prior.earlierSupplementalWagesCents, "aggregateWith.earlierSupplementalWagesCents") ?? 0;
  const earlierTax = optionalNonNegative(prior.earlierSupplementalFitWithheldCents, "aggregateWith.earlierSupplementalFitWithheldCents") ?? 0;
  const total = safeSum([prior.fitTaxableWagesCents, earlierWages, bonusUnder], "Combined wages");
  const together = federalIncomeTaxParts(total, periods, w4, fed);
  const remaining = together.beforeExtraCents + together.extraCents - prior.fitWithheldCents - earlierTax;
  return { beforeExtraCents: Math.max(0, remaining) + mandatoryCents, extraCents: 0 };
}

export function calculatePay(input: PayInput, options: CalculateOptions = {}): PayResult {
  const fed = federalTablesFor(input.payday);
  const co = coloradoTablesFor(input.payday);
  const periodsAllowed = fed.payPeriodsPerYear.filter((p) => co.payPeriodsPerYear.includes(p));
  validate(input, periodsAllowed);

  const { profile, yearToDate: ytd, employer } = input;
  const periods = employer.payPeriodsPerYear;
  const w4 = profile.w4;
  const warnings: string[] = [];
  const exempt = (code: TaxCode): boolean => profile.exemptFrom.includes(code);

  const grossCents = safeSum(input.earnings.map((e) => e.cents), "Gross pay");
  let deductionsCents = safeSum(input.deductions.map((d) => d.cents), "Deductions");
  validateSuiRates(employer.coSuiRates, input.payday);
  for (const d of input.deductions) warnings.push(...deductionWarnings(d, fed, co));

  const base = {
    staffId: input.staffId,
    payday: input.payday,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    earnings: input.earnings.map((e) => ({ ...e })),
    grossCents,
    deductions: input.deductions.map(({ maxDisposableBasisPoints: _, noPercentageLimit: __, ...d }) => ({ ...d, lowers: [...d.lowers] })),
    reimbursementCents: input.reimbursementCents,
  };

  // --- Reversal: not figured here ---------------------------------------
  if (grossCents < 0) {
    const zero = (code: TaxCode): TaxLine => ({ code, taxableWagesCents: 0, cents: 0 });
    warnings.push(
      `Gross pay is below zero (${dollars(grossCents)}). This engine does not figure reversals, so no tax was figured. ` +
        "Use the payroll correction path to take pay back.",
    );
    const reversal: PayResult = {
      ...base,
      employeeTaxes: EMPLOYEE_TAX_CODES.map(zero),
      employerTaxes: EMPLOYER_TAX_CODES.map(zero),
      netCents: safeSum([grossCents, -deductionsCents, input.reimbursementCents], "Net pay"),
      tablesVersion: `${fed.version}/${co.version}`,
      warnings,
    };
    assertResult(reversal);
    return reversal;
  }

  // Taxable wages for each tax: gross pay less the deductions that name it.
  // Reimbursements are never wages. Never below zero.
  const wages = {} as Record<Group, number>;
  const lowered = {} as Record<Group, number>;
  for (const g of Object.keys(GROUPS) as Group[]) {
    lowered[g] = safeSum(input.deductions.filter((d) => lowersGroup(d, g)).map((d) => d.cents), "Deductions");
    wages[g] = Math.max(0, grossCents - lowered[g]);
  }

  // What is left of gross pay to withhold from. See the order at the top.
  let availableCents = grossCents;
  const take = (wanted: number, unit = 1): number => {
    const got = Math.floor(Math.min(wanted, availableCents) / unit) * unit;
    availableCents -= got;
    return got;
  };

  /**
   * A percentage tax on a wage base, by the running-total method: the tax on
   * the year's taxable wages so far, this paycheck included, less the tax
   * already figured this year. `ytdWages` is the year-to-date wages on file
   * and `capCents` the yearly wage cap (null when there is none).
   *
   * Falls back to rounding this paycheck on its own, with a warning, when
   * the year-to-date tax was not given, when the result would be below
   * zero, or when it is further from this paycheck's own figure than
   * rounding can explain (half a cent a paycheck at most, so more than one
   * cent for each pay period in the year means the figures on file disagree).
   */
  const ytdTax = ytd.taxCents;
  const ytdTaxMissing: TaxCode[] = [];
  const runningTotal = (code: TaxCode, label: string, taxedNow: number, ytdWages: number, capCents: number | null, rateNumerator: number, rateDenominator: number): number => {
    const simpleCents = mulDivRound(taxedNow, rateNumerator, rateDenominator);
    if (exempt(code)) return 0;
    const prior = ytdTax[code];
    if (prior === undefined) {
      ytdTaxMissing.push(code);
      return simpleCents;
    }
    // No tax on a paycheck with no taxable wages for it.
    if (taxedNow <= 0) return 0;
    const ytdTaxable = capCents === null ? ytdWages : Math.min(ytdWages, capCents);
    const adjusted = mulDivRound(safeSum([ytdTaxable, taxedNow], "Year-to-date wages"), rateNumerator, rateDenominator) - prior;
    if (adjusted < 0 || Math.abs(adjusted - simpleCents) > periods) {
      warnings.push(`${label} withheld so far this year does not match the wages on file. This paycheck was figured on its own, so the year's total may be off by a few cents. Check with the payroll correction path.`);
      return simpleCents;
    }
    return adjusted;
  };

  // --- Social Security, Medicare, FUTA --------------------------------
  const ss = fed.socialSecurity;
  const ssWages = underCap(wages.SS, ytd.socialSecurityWagesCents, ss.wageBaseCents);
  const ssEeCents = take(runningTotal("SS_EE", "Social Security (employee)", ssWages, ytd.socialSecurityWagesCents, ss.wageBaseCents, ss.rateBasisPoints, 10000));
  const ssErCents = runningTotal("SS_ER", "Social Security (employer)", ssWages, ytd.socialSecurityWagesCents, ss.wageBaseCents, ss.rateBasisPoints, 10000);

  const med = fed.medicare;
  const medEeCents = take(runningTotal("MED_EE", "Medicare (employee)", wages.MED, ytd.medicareWagesCents, null, med.rateBasisPoints, 10000));
  const medErCents = runningTotal("MED_ER", "Medicare (employer)", wages.MED, ytd.medicareWagesCents, null, med.rateBasisPoints, 10000);
  const addlWages = wages.MED - underCap(wages.MED, ytd.medicareWagesCents, med.additionalThresholdCents);
  const addlCents = exempt("ADDL_MED") ? 0 : take(pct(addlWages, med.additionalRateBasisPoints));

  const futa = fed.futa;
  const futaRate = futa.grossRateBasisPoints - futa.stateCreditBasisPoints;
  const futaWages = underCap(wages.FUTA, ytd.futaWagesCents, futa.wageBaseCents);
  const futaCents = runningTotal("FUTA", "FUTA", futaWages, ytd.futaWagesCents, futa.wageBaseCents, futaRate, 10000);

  // --- Colorado FAMLI --------------------------------------------------
  const famli = co.famli;
  const famliWages = underCap(wages.FAMLI, ytd.coFamliWagesCents, famli.wageCapCents);
  const famliEeCents = take(runningTotal("CO_FAMLI_EE", "FAMLI (employee)", famliWages, ytd.coFamliWagesCents, famli.wageCapCents, famli.employeeRateBasisPoints, 10000));
  const famliErCents = employer.famliEmployerSharePaid
    ? runningTotal("CO_FAMLI_ER", "FAMLI (employer)", famliWages, ytd.coFamliWagesCents, famli.wageCapCents, famli.employerRateBasisPoints, 10000)
    : 0;

  // --- Federal income tax ---------------------------------------------
  const fit = exempt("FIT")
    ? { beforeExtraCents: 0, extraCents: 0 }
    : federalIncomeTax(input, fed, grossCents, wages.FIT, lowered.FIT, warnings);
  let fitCents = take(fit.beforeExtraCents);
  if (fitCents < fit.beforeExtraCents) {
    warnings.push(`Federal income tax was figured at ${dollars(fit.beforeExtraCents)} but only ${dollars(fitCents)} of pay was left to take it from.`);
  }
  if (w4.exempt) {
    const [month, day] = fed.exemptW4.renewByMonthDay.split("-");
    const lasts = `An exempt W-4 lasts one calendar year: a new one is needed by ${month}/${day} each year (the next business day if that is a weekend or holiday), or withholding must start.`;
    warnings.push(
      fitCents > 0
        ? `W-4 claims exempt, but ${dollars(fitCents)} of federal income tax was withheld: bonus pay over ${dollars(fed.supplemental.yearlyThresholdCents)} in a year is taxed at the required rate whatever the W-4 says. ${lasts}`
        : `W-4 claims exempt. No federal income tax was withheld. ${lasts}`,
    );
  }

  // --- Colorado withholding -------------------------------------------
  let coSitCents = 0;
  let coExtraWanted = 0;
  const coExemptByW4 = w4.exempt && profile.dr0004 === null;
  if (!coExemptByW4 && !exempt("CO_SIT")) {
    const reading = options.coloradoBracketReading;
    if (reading !== undefined && reading !== "PRINTED_FORM" && reading !== "WORKBOOK") {
      throw new Error(`Unknown Colorado bracket reading: ${String(reading)}`);
    }
    const withExtra = coloradoWithholdingCents(wages.CO_SIT, periods, w4, profile.dr0004, co, reading);
    const withoutExtra = profile.dr0004 && profile.dr0004.extraCents > 0
      ? coloradoWithholdingCents(wages.CO_SIT, periods, w4, { ...profile.dr0004, extraCents: 0 }, co, reading)
      : withExtra;
    coExtraWanted = withExtra - withoutExtra;
    // Kept to whole dollars even when cut back.
    coSitCents = take(withoutExtra, co.withholding.roundToCents);
    if (coSitCents < withoutExtra) {
      warnings.push(`Colorado tax was figured at ${dollars(withoutExtra)} but only ${dollars(coSitCents)} could be taken from the pay that was left.`);
    }
  }
  if (profile.dr0004 === null) {
    if (coExemptByW4) {
      warnings.push("No Colorado DR 0004 on file and the W-4 claims exempt. No Colorado tax was withheld.");
      const rule = co.withholding.exemptW4Report;
      if (safeMul(wages.CO_SIT, periods, "Yearly wages") > rule.weeklyWagesOverCents * 52) {
        warnings.push(
          `This pay works out to more than ${dollars(rule.weeklyWagesOverCents)} a week. Colorado requires the employer to send a copy of an exempt W-4 to the Department of Revenue when no DR 0004 was given.`,
        );
      }
    } else {
      warnings.push("No Colorado DR 0004 on file. Colorado tax was figured from the W-4 filing status.");
    }
  }

  // --- Colorado unemployment (employer) -------------------------------
  // Three parts on the same wages, each figured and rounded on its own.
  const suiExempt = CO_SUI_CODES.every(exempt);
  const suiWages = suiExempt ? 0 : underCap(wages.CO_SUI, ytd.coSuiWagesCents, co.unemployment.wageBaseCents);
  const suiCents = {} as Record<"base" | "support" | "solvency", number>;
  for (const [name, code] of [["base", "CO_SUI_BASE"], ["support", "CO_SUI_SUPPORT"], ["solvency", "CO_SUI_SOLVENCY"]] as const) {
    suiCents[name] = runningTotal(code, `Colorado unemployment (${name} rate)`, suiWages, ytd.coSuiWagesCents, co.unemployment.wageBaseCents, employer.coSuiRates[name].ratePerMillion, 1_000_000);
  }
  if (employer.coSuiRates.solvency.ratePerMillion > 0 && !co.unemployment.solvencySurchargeInEffect) {
    warnings.push(`Colorado has no solvency surcharge in ${co.year}, but a solvency rate is on file. Check the rate notice.`);
  }

  // --- Denver occupational privilege tax (off unless switched on) ------
  let denverWagesCents = 0;
  let denverEeCents = 0;
  let denverErCents = 0;
  let tablesVersion = `${fed.version}/${co.version}`;
  if (employer.denverOptEnabled) {
    const den = input.denverOpt;
    if (!den || typeof den !== "object") {
      throw new Error("Denver occupational privilege tax is switched on, but the Denver pay figures for this paycheck were not given.");
    }
    const d = denverTablesFor(input.payday);
    nonNegative(den.denverEarningsThisPaycheckCents, "denverOpt.denverEarningsThisPaycheckCents");
    nonNegative(den.denverEarningsEarlierThisMonthCents, "denverOpt.denverEarningsEarlierThisMonthCents");
    if (typeof den.alreadyTakenThisMonth !== "boolean") throw new Error("denverOpt.alreadyTakenThisMonth must be true or false.");
    const covered = den.employeeCoveredByOtherEmployer === true;
    if (covered && typeof den.employerAlreadyPaidThisMonth !== "boolean") {
      throw new Error("When another employer withholds the Denver employee tax, say whether this month's employer amount was already recorded.");
    }
    denverWagesCents = safeSum([den.denverEarningsThisPaycheckCents, den.denverEarningsEarlierThisMonthCents], "Denver pay");
    const taxable = denverWagesCents >= d.monthlyEarningsThresholdCents;
    // The employee and employer amounts are decided separately.
    const employeeDue = taxable && !covered && !den.alreadyTakenThisMonth && !exempt("DEN_OPT_EE");
    const employerDue = taxable && !(den.employerAlreadyPaidThisMonth ?? den.alreadyTakenThisMonth) && !exempt("DEN_OPT_ER");
    denverEeCents = employeeDue ? take(d.employeeMonthlyCents) : 0;
    if (employeeDue && denverEeCents < d.employeeMonthlyCents) {
      warnings.push(`Denver tax of ${dollars(d.employeeMonthlyCents)} is due but only ${dollars(denverEeCents)} of pay was left to take it from.`);
    }
    denverErCents = employerDue ? d.employerMonthlyCents : 0;
    tablesVersion += `/${d.version}`;
  }

  // --- Garnishment orders ----------------------------------------------
  // An order's own limit is a share of disposable earnings: pay left after the taxes the law requires,
  // before any voluntary deduction (15 U.S.C. 1672(b)). Orders are taken in the order they are listed, and
  // each limit counts what earlier orders took. An order with no stored answer about its limit is refused.
  const disposableCents = availableCents;
  let garnishedCents = 0;
  input.deductions.forEach((d, i) => {
    if (d.kind !== "GARNISHMENT" || d.cents === 0) return;
    const limit = d.maxDisposableBasisPoints;
    if (limit === undefined || limit === null) {
      if (d.noPercentageLimit !== true) {
        throw new Error(`"${d.label}" has no percentage limit on file. Read the order, then enter its limit, or choose that it states none.`);
      }
    } else {
      if (d.noPercentageLimit === true) throw new Error(`"${d.label}" has a percentage limit and also says the order states none. Read the order and keep one.`);
      if (!Number.isInteger(limit) || limit < 1 || limit > 10000) throw new Error(`The percentage limit on "${d.label}" is not valid.`);
      // Rounded down, so the limit is never passed.
      const most = Math.max(0, Math.floor(safeMul(disposableCents, limit, "Garnishment limit") / 10000) - garnishedCents);
      if (d.cents > most) {
        warnings.push(`"${d.label}" was lowered from ${dollars(d.cents)} to ${dollars(most)}: the order allows ${limit / 100}% of ${dollars(disposableCents)}, the pay left after required taxes.`);
        deductionsCents -= d.cents - most;
        base.deductions[i].cents = most;
      }
    }
    garnishedCents += base.deductions[i].cents;
  });

  // Voluntary extras come only out of pay left after the mandatory taxes
  // above and every deduction, so they can never push net pay below zero.
  availableCents = Math.max(0, availableCents - deductionsCents);

  // --- Extra amounts the employee asked for, last ----------------------
  const fitExtra = take(fit.extraCents);
  fitCents += fitExtra;
  if (fitExtra < fit.extraCents) {
    warnings.push(`W-4 extra withholding of ${dollars(fit.extraCents)} could not be taken in full. ${dollars(fitExtra)} was taken.`);
  }
  if (!exempt("CO_SIT")) {
    const coExtra = take(coExtraWanted, co.withholding.roundToCents);
    coSitCents += coExtra;
    if (coExtra < coExtraWanted) {
      warnings.push(`DR 0004 extra withholding of ${dollars(coExtraWanted)} could not be taken in full. ${dollars(coExtra)} was taken.`);
    }
  }

  // --- Lines -----------------------------------------------------------
  // Every code has its line on every paycheck (see TaxLine in the contract).
  // A code in `exemptFrom` has no tax. Income tax wages are still reported
  // as wages, so FIT and CO_SIT keep them; for every other code, wages that
  // are not subject to the tax are not its taxable wages.
  const keepsWagesWhenExempt = (code: TaxCode): boolean => code === "FIT" || code === "CO_SIT";
  const line = (code: TaxCode, taxableWagesCents: number, cents: number): TaxLine =>
    exempt(code) ? { code, taxableWagesCents: keepsWagesWhenExempt(code) ? taxableWagesCents : 0, cents: 0 } : { code, taxableWagesCents, cents };
  const employeeTaxes: TaxLine[] = [
    line("FIT", wages.FIT, fitCents),
    line("SS_EE", ssWages, ssEeCents),
    line("MED_EE", wages.MED, medEeCents),
    line("ADDL_MED", addlWages, addlCents),
    line("CO_SIT", wages.CO_SIT, coSitCents),
    line("CO_FAMLI_EE", famliWages, famliEeCents),
    line("DEN_OPT_EE", denverWagesCents, denverEeCents),
  ];
  const employerTaxes: TaxLine[] = [
    line("SS_ER", ssWages, ssErCents),
    line("MED_ER", wages.MED, medErCents),
    line("FUTA", futaWages, futaCents),
    line("CO_SUI_BASE", suiWages, suiCents.base),
    line("CO_SUI_SUPPORT", suiWages, suiCents.support),
    line("CO_SUI_SOLVENCY", suiWages, suiCents.solvency),
    line("CO_FAMLI_ER", famliWages, famliErCents),
    line("DEN_OPT_ER", denverWagesCents, denverErCents),
  ];
  for (const code of profile.exemptFrom) warnings.push(`Marked exempt from ${code}. Nothing was figured for it.`);
  if (ytdTaxMissing.length > 0) {
    warnings.push(
      `Year-to-date tax was not given for ${ytdTaxMissing.join(", ")}. Each was rounded on this paycheck alone, so the year's total may be off by a few cents.`,
    );
  }

  // --- Net pay ---------------------------------------------------------
  const employeeTaxCents = safeSum(employeeTaxes.map((l) => l.cents), "Employee taxes");
  const netCents = safeSum([grossCents, -employeeTaxCents, -deductionsCents, input.reimbursementCents], "Net pay");

  // --- Warnings a payroll person must look at --------------------------
  if (netCents < 0) warnings.push(`Net pay is below zero (${dollars(netCents)}). This paycheck cannot be paid as it stands.`);
  else if (netCents === 0) warnings.push("Net pay is zero.");
  if (deductionsCents > grossCents) {
    warnings.push(`Deductions (${dollars(deductionsCents)}) are more than gross pay (${dollars(grossCents)}).`);
  }
  const reaches = (w: number, y: number, cap: number): boolean => w > 0 && y < cap && y + w >= cap;
  if (!exempt("SS_EE") && reaches(wages.SS, ytd.socialSecurityWagesCents, ss.wageBaseCents)) {
    warnings.push(`Social Security wage cap (${dollars(ss.wageBaseCents)}) reached this paycheck. ${dollars(ssWages)} was taxed.`);
  }
  if (!exempt("ADDL_MED") && addlWages > 0 && ytd.medicareWagesCents <= med.additionalThresholdCents) {
    warnings.push(`Wages passed ${dollars(med.additionalThresholdCents)} this paycheck. Additional Medicare Tax starts now.`);
  }
  if (!exempt("FUTA") && reaches(wages.FUTA, ytd.futaWagesCents, futa.wageBaseCents)) {
    warnings.push(`FUTA wage cap (${dollars(futa.wageBaseCents)}) reached this paycheck.`);
  }
  if (!suiExempt && reaches(wages.CO_SUI, ytd.coSuiWagesCents, co.unemployment.wageBaseCents)) {
    warnings.push(`Colorado unemployment wage cap (${dollars(co.unemployment.wageBaseCents)}) reached this paycheck.`);
  }
  if (!exempt("CO_FAMLI_EE") && reaches(wages.FAMLI, ytd.coFamliWagesCents, famli.wageCapCents)) {
    warnings.push(`FAMLI wage cap (${dollars(famli.wageCapCents)}) reached this paycheck.`);
  }

  const result: PayResult = { ...base, employeeTaxes, employerTaxes, netCents, tablesVersion, warnings };
  assertResult(result);
  return result;
}

/** Internal check. If this throws, the engine has a bug; do not pay. */
function assertResult(r: PayResult): void {
  const sum = (xs: { cents: number }[]): number => xs.reduce((s, x) => s + x.cents, 0);
  for (const l of [...r.employeeTaxes, ...r.employerTaxes]) {
    if (!Number.isSafeInteger(l.cents) || l.cents < 0 || !Number.isSafeInteger(l.taxableWagesCents) || l.taxableWagesCents < 0) {
      throw new Error(`Payroll engine error: bad amount on ${l.code}. Do not pay this check.`);
    }
  }
  // One line for every code, in the contract's order, and nothing else.
  const sameCodes = (lines: TaxLine[], codes: readonly TaxCode[]): boolean =>
    lines.length === codes.length && lines.every((l, i) => l.code === codes[i]);
  if (!sameCodes(r.employeeTaxes, EMPLOYEE_TAX_CODES) || !sameCodes(r.employerTaxes, EMPLOYER_TAX_CODES)) {
    throw new Error("Payroll engine error: a tax line is missing or out of place. Do not pay this check.");
  }
  const withheld = sum(r.employeeTaxes);
  const expected = r.grossCents - withheld - sum(r.deductions) + r.reimbursementCents;
  if (r.netCents !== expected || !Number.isSafeInteger(r.netCents)) {
    throw new Error("Payroll engine error: net pay does not add up. Do not pay this check.");
  }
  if (withheld > Math.max(0, r.grossCents)) {
    throw new Error("Payroll engine error: more tax was withheld than the pay on this check. Do not pay this check.");
  }
}
