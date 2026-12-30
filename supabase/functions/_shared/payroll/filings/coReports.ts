// Colorado reports: quarterly unemployment wage report, quarterly FAMLI report,
// and the yearly withholding reconciliation.

import type { Cents, CoSuiRates, Paystub, TaxCode } from "../contract.ts";
import { isoDate, monthOf, quarterEnd, quarterMonths, quarterStart } from "../schedule/dates.ts";
import type { Quarter } from "../schedule/dates.ts";
import {
  byStaff, check, coSuiWagesBeforeCap, inQuarter, inYear, money, mulRate, paidForPeriodIncluding, sumCoSui,
  sumCoSuiWages, sumGross, sumTax, sumWages,
} from "./stubMath.ts";
import type { Check } from "./stubMath.ts";
import { coUnemploymentRulesFor, famliRulesFor } from "./tables.ts";

// ---------- Unemployment ----------

export interface CoUnemploymentInput {
  stubs: Paystub[];
  year: number;
  quarter: Quarter;
  /**
   * The three rates from the employer's yearly rate notice, in millionths
   * (1.53% = 15300): the same record the tax engine uses. Never defaulted.
   */
  rates: CoSuiRates;
}

/** One part of the premium: what the rate gives and what the paychecks accrued. */
export interface CoUnemploymentComponent {
  code: "CO_SUI_BASE" | "CO_SUI_SUPPORT" | "CO_SUI_SOLVENCY";
  label: string;
  ratePerMillion: number;
  /** Chargeable wages for the quarter times this rate, nearest cent. */
  premiumCents: Cents;
  /** What the paychecks accrued on this line for the quarter. */
  onPaychecksCents: Cents;
}

export interface CoUnemploymentEmployee {
  staffId: string;
  totalWagesCents: Cents;
  chargeableWagesCents: Cents;
  excessWagesCents: Cents;
  /** Worked in the pay period that includes the 12th of each month of the quarter. */
  workedMonth1: boolean;
  workedMonth2: boolean;
  workedMonth3: boolean;
}

export interface CoUnemploymentReport {
  report: "CO_UNEMPLOYMENT";
  year: number;
  quarter: Quarter;
  employees: CoUnemploymentEmployee[];
  totalWagesCents: Cents;
  excessWagesCents: Cents;
  chargeableWagesCents: Cents;
  employeesMonth1: number;
  employeesMonth2: number;
  employeesMonth3: number;
  /** The three rates added up, in millionths. */
  combinedRatePerMillion: number;
  /** Base, support surcharge and solvency surcharge, in that order. */
  components: CoUnemploymentComponent[];
  premiumBaseCents: Cents;
  premiumSupportSurchargeCents: Cents;
  premiumSolvencySurchargeCents: Cents;
  premiumTotalCents: Cents;
  /** What the paychecks accrued for the quarter, for comparison. */
  premiumOnPaychecksCents: Cents;
  checks: Check[];
  notes: string[];
}

export function coUnemploymentReport(input: CoUnemploymentInput): CoUnemploymentReport {
  const { year, quarter, rates } = input;
  const rules = coUnemploymentRulesFor(year);
  const parts = [
    { code: "CO_SUI_BASE", label: "Base premium", name: "base" },
    { code: "CO_SUI_SUPPORT", label: "Support surcharge", name: "support" },
    { code: "CO_SUI_SOLVENCY", label: "Solvency surcharge", name: "solvency" },
  ] as const;
  for (const p of parts) {
    const v = rates?.[p.name]?.ratePerMillion;
    if (!Number.isSafeInteger(v) || v < 0 || v > 1_000_000) {
      throw new Error(`Unemployment rate "${p.name}" must be a whole number of millionths, zero or more, from the state's rate notice.`);
    }
  }
  const stubs = inQuarter(input.stubs, year, quarter);
  const months = quarterMonths(quarter);
  const worked = months.map((m) => paidForPeriodIncluding(input.stubs, isoDate(year, m, 12)));

  const employees: CoUnemploymentEmployee[] = [...byStaff(stubs).entries()].map(([staffId, list]) => {
    const totalWagesCents = list.reduce((s, stub) => s + coSuiWagesBeforeCap(stub), 0);
    const chargeableWagesCents = sumCoSuiWages(list);
    return {
      staffId, totalWagesCents, chargeableWagesCents,
      excessWagesCents: totalWagesCents - chargeableWagesCents,
      workedMonth1: worked[0].has(staffId),
      workedMonth2: worked[1].has(staffId),
      workedMonth3: worked[2].has(staffId),
    };
  });

  const totalWagesCents = employees.reduce((s, e) => s + e.totalWagesCents, 0);
  const chargeableWagesCents = employees.reduce((s, e) => s + e.chargeableWagesCents, 0);
  const combined = rates.base.ratePerMillion + rates.support.ratePerMillion + rates.solvency.ratePerMillion;
  const premiumTotalCents = mulRate(chargeableWagesCents, combined, 1_000_000);
  const support = mulRate(chargeableWagesCents, rates.support.ratePerMillion, 1_000_000);
  const solvency = mulRate(chargeableWagesCents, rates.solvency.ratePerMillion, 1_000_000);
  const onPaychecks = sumCoSui(stubs);
  const components: CoUnemploymentComponent[] = parts.map((p) => ({
    code: p.code,
    label: p.label,
    ratePerMillion: rates[p.name].ratePerMillion,
    premiumCents: mulRate(chargeableWagesCents, rates[p.name].ratePerMillion, 1_000_000),
    onPaychecksCents: sumTax(stubs, p.code as TaxCode),
  }));

  const checks: Check[] = [];
  const negative = employees.filter((e) => e.excessWagesCents < 0).map((e) => e.staffId);
  checks.push(check(
    negative.length === 0,
    "Total wages equal chargeable wages plus excess wages for every employee.",
    `Chargeable wages are more than total wages for: ${negative.join(", ")}.`,
  ));
  const yearToDate = inYear(input.stubs, year).filter((s) => monthOf(s.payday) <= months[2]);
  const over = [...byStaff(yearToDate).entries()]
    .filter(([, list]) => sumCoSuiWages(list) > rules.chargeableWageBaseCents)
    .map(([id]) => id);
  checks.push(check(
    over.length === 0,
    `No employee is over the ${money(rules.chargeableWageBaseCents)} chargeable wage limit for ${year}.`,
    `Chargeable wages for the year are over ${money(rules.chargeableWageBaseCents)} for: ${over.join(", ")}.`,
  ));
  checks.push(check(
    Math.abs(onPaychecks - premiumTotalCents) <= stubs.length + 1,
    `Premium on the paychecks agrees with chargeable wages times the combined rate (${money(premiumTotalCents)}).`,
    `Premium on the paychecks (${money(onPaychecks)}) does not agree with chargeable wages times the combined rate (${money(premiumTotalCents)}). Check the rate in settings against the rate notice.`,
  ));
  // Each part on its own. Each paycheck line can be half a cent off its rate, so one cent a paystub is allowed.
  const partsOff = components.filter((c) => Math.abs(c.onPaychecksCents - c.premiumCents) > stubs.length + 1);
  checks.push(check(
    partsOff.length === 0,
    "Base premium, support surcharge and solvency surcharge on the paychecks each agree with chargeable wages times their rate.",
    `These parts on the paychecks do not agree with chargeable wages times their rate: ${partsOff.map((c) => `${c.label} (${money(c.onPaychecksCents)} against ${money(c.premiumCents)})`).join("; ")}. Check each rate in settings against the rate notice.`,
  ));
  const quarterFirst = quarterStart(year, quarter);
  const quarterLast = quarterEnd(year, quarter);
  const notCovering = parts.filter((p) => {
    const r = rates[p.name];
    const until = r.effectiveTo ?? `${String(r.effectiveFrom).slice(0, 4)}-12-31`;
    return !(r.effectiveFrom <= quarterFirst && until >= quarterLast);
  });
  checks.push(check(
    notCovering.length === 0,
    "Each rate covers the whole quarter.",
    `These rates do not cover the whole quarter: ${notCovering.map((p) => p.name).join(", ")}. Use the rate notice for ${year}.`,
  ));
  checks.push(check(
    rules.solvencySurchargeInEffect || rates.solvency.ratePerMillion === 0,
    rules.solvencySurchargeInEffect ? "Solvency surcharge is in effect this year." : `No solvency surcharge in ${year}.`,
    `The state has no solvency surcharge in ${year}, but a rate was entered. Check the rate notice.`,
  ));

  return {
    report: "CO_UNEMPLOYMENT", year, quarter, employees,
    totalWagesCents, excessWagesCents: totalWagesCents - chargeableWagesCents, chargeableWagesCents,
    employeesMonth1: employees.filter((e) => e.workedMonth1).length,
    employeesMonth2: employees.filter((e) => e.workedMonth2).length,
    employeesMonth3: employees.filter((e) => e.workedMonth3).length,
    combinedRatePerMillion: combined,
    components,
    premiumBaseCents: premiumTotalCents - support - solvency,
    premiumSupportSurchargeCents: support,
    premiumSolvencySurchargeCents: solvency,
    premiumTotalCents,
    premiumOnPaychecksCents: onPaychecks,
    checks,
    notes: [
      "The rate notice lists a base rate, a support rate and a solvency surcharge rate that add up to the combined rate. How MyUI Employer+ shows each part on the quarterly report was not confirmed. The portal works out the amount due; use these figures to check it.",
      "premiumBaseCents, premiumSupportSurchargeCents and premiumSolvencySurchargeCents add up to the total exactly: rounding differences between the parts are put in the base premium. `components` shows each part rounded on its own, next to what the paychecks accrued for it.",
    ],
  };
}

// ---------- FAMLI ----------

export interface FamliInput {
  stubs: Paystub[];
  year: number;
  quarter: Quarter;
  /** True when the employer owes its own share (10 or more employees). */
  employerSharePaid: boolean;
}

export interface FamliEmployee {
  staffId: string;
  grossWagesThisQuarterCents: Cents;
  subjectWagesThisQuarterCents: Cents;
  /** Subject wages for the calendar year through the end of this quarter. */
  yearToDateWagesCents: Cents;
  employeeContributionCents: Cents;
}

export interface FamliReport {
  report: "CO_FAMLI";
  year: number;
  quarter: Quarter;
  periodStart: string;
  periodEnd: string;
  employees: FamliEmployee[];
  totalGrossWagesCents: Cents;
  totalSubjectWagesCents: Cents;
  employeePremiumCents: Cents;
  employerPremiumCents: Cents;
  totalPremiumDueCents: Cents;
  checks: Check[];
  notes: string[];
}

export function famliReport(input: FamliInput): FamliReport {
  const { year, quarter } = input;
  const rules = famliRulesFor(year);
  const stubs = inQuarter(input.stubs, year, quarter);
  const months = quarterMonths(quarter);
  const yearToDate = inYear(input.stubs, year).filter((s) => monthOf(s.payday) <= months[2]);
  const ytdByStaff = byStaff(yearToDate);

  const employees: FamliEmployee[] = [...byStaff(stubs).entries()].map(([staffId, list]) => ({
    staffId,
    grossWagesThisQuarterCents: sumGross(list),
    subjectWagesThisQuarterCents: sumWages(list, "CO_FAMLI_EE", "CO_FAMLI_ER"),
    yearToDateWagesCents: sumWages(ytdByStaff.get(staffId) ?? [], "CO_FAMLI_EE", "CO_FAMLI_ER"),
    employeeContributionCents: sumTax(list, "CO_FAMLI_EE"),
  }));
  const totalSubject = employees.reduce((s, e) => s + e.subjectWagesThisQuarterCents, 0);
  const employeePremium = sumTax(stubs, "CO_FAMLI_EE");
  const employerPremium = sumTax(stubs, "CO_FAMLI_ER");

  const checks: Check[] = [];
  const expectedEmployee = mulRate(totalSubject, rules.employeePerHundredThousand, 100_000);
  checks.push(check(
    Math.abs(employeePremium - expectedEmployee) <= stubs.length + 1,
    `Employee premiums agree with subject wages times the employee rate (${money(expectedEmployee)}).`,
    `Employee premiums withheld (${money(employeePremium)}) do not agree with subject wages times the employee rate (${money(expectedEmployee)}). A missed deduction cannot be taken later; the employer pays it.`,
  ));
  const expectedEmployer = input.employerSharePaid ? mulRate(totalSubject, rules.employerPerHundredThousand, 100_000) : 0;
  checks.push(check(
    Math.abs(employerPremium - expectedEmployer) <= stubs.length + 1,
    input.employerSharePaid ? "Employer premium agrees with subject wages times the employer rate." : "No employer share, as set for an employer with fewer than 10 employees.",
    `Employer premium on the paychecks (${money(employerPremium)}) should be ${money(expectedEmployer)} for the employer-share setting.`,
  ));
  const over = employees.filter((e) => e.yearToDateWagesCents > rules.wageCapCents).map((e) => e.staffId);
  checks.push(check(
    over.length === 0,
    "No employee is over the yearly FAMLI wage cap.",
    `Subject wages for the year are over the cap (${money(rules.wageCapCents)}) for: ${over.join(", ")}.`,
  ));
  const tooHigh = employees.filter((e) => e.subjectWagesThisQuarterCents > e.grossWagesThisQuarterCents).map((e) => e.staffId);
  checks.push(check(
    tooHigh.length === 0,
    "Subject wages are not more than gross wages for any employee.",
    `Subject wages are more than gross wages for: ${tooHigh.join(", ")}.`,
  ));

  return {
    report: "CO_FAMLI", year, quarter,
    periodStart: quarterStart(year, quarter),
    periodEnd: quarterEnd(year, quarter),
    employees,
    totalGrossWagesCents: employees.reduce((s, e) => s + e.grossWagesThisQuarterCents, 0),
    totalSubjectWagesCents: totalSubject,
    employeePremiumCents: employeePremium,
    employerPremiumCents: employerPremium,
    totalPremiumDueCents: employeePremium + employerPremium,
    checks,
    notes: ["File a report even when no wages were paid in the quarter.", "Uploading the report does not pay the premium."],
  };
}

// ---------- Yearly withholding reconciliation ----------

export interface CoWithholdingAnnualInput {
  stubs: Paystub[];
  year: number;
  /** Colorado withholding paid for the year, as confirmed by the caller. */
  paidCents: Cents;
}

export interface CoWithholdingAnnual {
  report: "CO_WITHHOLDING_ANNUAL";
  year: number;
  w2Count: number;
  coloradoWagesCents: Cents;
  coloradoTaxWithheldCents: Cents;
  taxPaidCents: Cents;
  balanceDueCents: Cents;
  overpaymentCents: Cents;
  checks: Check[];
  notes: string[];
}

export function coWithholdingAnnual(input: CoWithholdingAnnualInput): CoWithholdingAnnual {
  const stubs = inYear(input.stubs, input.year);
  famliRulesFor(input.year); // a year with no Colorado tables is refused
  const staff = byStaff(stubs);
  const wages = sumWages(stubs, "CO_SIT");
  const tax = sumTax(stubs, "CO_SIT");
  const balance = tax - input.paidCents;
  const notWhole = [...staff.entries()].filter(([, list]) => sumTax(list, "CO_SIT") % 100 !== 0).map(([id]) => id);
  const taxOverWages = [...staff.entries()].filter(([, list]) => sumTax(list, "CO_SIT") > sumWages(list, "CO_SIT")).map(([id]) => id);
  return {
    report: "CO_WITHHOLDING_ANNUAL", year: input.year,
    w2Count: staff.size,
    coloradoWagesCents: wages,
    coloradoTaxWithheldCents: tax,
    taxPaidCents: input.paidCents,
    balanceDueCents: Math.max(0, balance),
    overpaymentCents: Math.max(0, -balance),
    checks: [
      check(
        balance === 0,
        `Colorado withholding paid equals the amount withheld (${money(tax)}).`,
        balance > 0
          ? `Colorado withholding paid (${money(input.paidCents)}) is ${money(balance)} less than the amount withheld (${money(tax)}). Pay the balance with form DR 1093.`
          : `Colorado withholding paid (${money(input.paidCents)}) is ${money(-balance)} more than the amount withheld (${money(tax)}). Claim the refund with form DR 1093 before January 31.`,
      ),
      check(
        notWhole.length === 0,
        "Every employee's Colorado withholding is in whole dollars.",
        `Colorado withholding is not in whole dollars for: ${notWhole.join(", ")}. The state W-2 file needs whole dollars.`,
      ),
      check(
        taxOverWages.length === 0,
        "No employee's Colorado withholding is more than their Colorado wages.",
        `Colorado withholding is more than wages for: ${taxOverWages.join(", ")}.`,
      ),
    ],
    notes: [
      "Form DR 1093 is needed only with paper W-2s, or to pay a balance or claim a refund.",
      "The line numbers of form DR 1093 were not confirmed, so the figures are named, not numbered.",
    ],
  };
}
