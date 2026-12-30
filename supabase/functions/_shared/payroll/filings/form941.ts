// Form 941 figures for one quarter, from approved paystubs.
// Covers an employer with no tips, no third-party sick pay and no research credit.

import type { Cents, IsoDate, Paystub } from "../contract.ts";
import { isoDate, monthOf, quarterMonths } from "../schedule/dates.ts";
import type { Quarter } from "../schedule/dates.ts";
import type { FederalDepositSchedule } from "../contract.ts";
import { nextDayRule } from "../schedule/deposits.ts";
import {
  byStaff, check, inQuarter, inYear, money, mulRate, paidForPeriodIncluding, sumTax, sumWages, taxCents,
} from "./stubMath.ts";
import type { Check } from "./stubMath.ts";
import { form941RulesFor } from "./tables.ts";

export interface Form941Input {
  /** All approved paystubs. The quarter is picked out by payday. */
  stubs: Paystub[];
  year: number;
  quarter: Quarter;
  /** Deposits made for this quarter, as confirmed by the caller. */
  depositsCents: Cents;
  /** The employer's federal deposit schedule for this quarter. */
  schedule: FederalDepositSchedule;
  /** Line 12 of the previous quarter's Form 941, if one was filed. */
  priorQuarterLine12Cents?: Cents | null;
}

export interface Form941 {
  form: "941";
  year: number;
  quarter: Quarter;
  layoutRevision: string;
  line1EmployeeCount: number;
  line2WagesCents: Cents;
  line3FederalIncomeTaxCents: Cents;
  line4NoSocialSecurityOrMedicareWages: boolean;
  line5aSocialSecurityWagesCents: Cents;
  line5aTaxCents: Cents;
  line5bSocialSecurityTipsCents: Cents;
  line5bTaxCents: Cents;
  line5cMedicareWagesCents: Cents;
  line5cTaxCents: Cents;
  line5dAdditionalMedicareWagesCents: Cents;
  line5dTaxCents: Cents;
  line5eTotalSocialSecurityAndMedicareCents: Cents;
  line5fUnreportedTipsTaxCents: Cents;
  line6TotalBeforeAdjustmentsCents: Cents;
  line7FractionsOfCentsCents: Cents;
  line8SickPayAdjustmentCents: Cents;
  line9TipsAndLifeInsuranceAdjustmentCents: Cents;
  line10TotalAfterAdjustmentsCents: Cents;
  line11ResearchCreditCents: Cents;
  line12TotalTaxCents: Cents;
  line13DepositsCents: Cents;
  line14BalanceDueCents: Cents;
  line15OverpaymentCents: Cents;
  /** Part 2. */
  line16Box: "UNDER_2500" | "MONTHLY" | "SEMIWEEKLY";
  line16Month1Cents: Cents;
  line16Month2Cents: Cents;
  line16Month3Cents: Cents;
  line16TotalCents: Cents;
  /** Daily liabilities for Schedule B. Filled in for semiweekly depositors. */
  scheduleB: { payday: IsoDate; cents: Cents }[] | null;
  checks: Check[];
  notes: string[];
}

const TAXES_941 = ["FIT", "SS_EE", "SS_ER", "MED_EE", "MED_ER", "ADDL_MED"] as const;

function liability941(stub: Paystub): Cents {
  return TAXES_941.reduce((s, code) => s + taxCents(stub, code), 0);
}

export function form941(input: Form941Input): Form941 {
  const { year, quarter } = input;
  const rules = form941RulesFor(year);
  const stubs = inQuarter(input.stubs, year, quarter);
  const months = quarterMonths(quarter);
  const notes: string[] = [];
  if (!rules.layoutConfirmedForYear) {
    notes.push(`Line numbers follow ${rules.layoutRevision}. Check them against the ${year} form before filing.`);
  }
  notes.push("Tips, third-party sick pay, group-term life insurance and the research credit are not handled. Lines 5b, 5f, 8, 9 and 11 are zero.");

  const twelfth = isoDate(year, months[2], 12);
  const line1 = paidForPeriodIncluding(input.stubs, twelfth).size;

  const line2 = sumWages(stubs, "FIT");
  const line3 = sumTax(stubs, "FIT");
  const ssWages = sumWages(stubs, "SS_EE", "SS_ER");
  const medWages = sumWages(stubs, "MED_EE", "MED_ER");
  const addlWages = sumWages(stubs, "ADDL_MED");
  const l5a = mulRate(ssWages, rules.socialSecurityPerThousand, 1000);
  const l5c = mulRate(medWages, rules.medicarePerThousand, 1000);
  const l5d = mulRate(addlWages, rules.additionalMedicarePerThousand, 1000);
  const l5e = l5a + l5c + l5d;
  const line6 = line3 + l5e;

  const actualFica = sumTax(stubs, "SS_EE") + sumTax(stubs, "SS_ER") + sumTax(stubs, "MED_EE") +
    sumTax(stubs, "MED_ER") + sumTax(stubs, "ADDL_MED");
  const line7 = actualFica - l5e;
  const line10 = line6 + line7;
  const line12 = line10;
  const line13 = input.depositsCents;

  const monthTotal = (m: number) => stubs.filter((s) => monthOf(s.payday) === m).reduce((t, s) => t + liability941(s), 0);
  const m1 = monthTotal(months[0]);
  const m2 = monthTotal(months[1]);
  const m3 = monthTotal(months[2]);

  const byDay = (list: Paystub[]) => {
    const days = new Map<IsoDate, Cents>();
    for (const s of list) days.set(s.payday, (days.get(s.payday) ?? 0) + liability941(s));
    return days;
  };
  const daily = byDay(stubs);
  // Tax builds up over a whole deposit period, which can start in the quarter before. The rule is met in
  // this quarter when the day the total was reached is in it.
  const nextDay = nextDayRule(input.schedule);
  let hadNextDay = false;
  for (const [payday, cents] of [...byDay(inYear(input.stubs, year))].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (monthOf(payday) > months[2]) continue;
    if (nextDay.reached(payday, cents, rules.nextDayTriggerCents) && monthOf(payday) >= months[0]) hadNextDay = true;
  }

  const prior = input.priorQuarterLine12Cents ?? null;
  const small = (line12 < rules.smallQuarterUnderCents || (prior !== null && prior < rules.smallQuarterUnderCents)) && !hadNextDay;
  const box: Form941["line16Box"] = small ? "UNDER_2500" : nextDay.schedule();
  if (box === "UNDER_2500") {
    notes.push("Line 16: tick the first box. The monthly figures are shown for your records only.");
  }
  if (box === "SEMIWEEKLY") notes.push("Attach Schedule B (Form 941) with the daily amounts.");
  if (hadNextDay) notes.push("Tax built up to the $100,000 next-day deposit amount within one deposit period. The employer is a semiweekly depositor from the next day.");

  const checks: Check[] = [];
  const tolerance = stubs.length * 3 + 2;
  checks.push(check(
    Math.abs(line7) <= tolerance,
    `Fractions-of-cents adjustment (line 7) is ${money(line7)}, within rounding.`,
    `Line 7 is ${money(line7)}. That is more than rounding can explain. Social Security or Medicare tax on the paychecks does not match the wages.`,
  ));
  checks.push(check(
    m1 + m2 + m3 === line12,
    `Monthly liabilities add up to line 12 (${money(line12)}).`,
    `Monthly liabilities (${money(m1 + m2 + m3)}) do not equal line 12 (${money(line12)}).`,
  ));
  const balance = line12 - line13;
  checks.push(check(
    balance === 0 || (box === "UNDER_2500" && balance > 0),
    balance === 0
      ? `Deposits equal the tax for the quarter (${money(line12)}).`
      : `Deposits are ${money(balance)} short of the tax. Under the $2,500 rule this may be paid with the return.`,
    balance > 0
      ? `Deposits (${money(line13)}) are ${money(balance)} less than the tax (${money(line12)}). Find the missing deposit before filing.`
      : `Deposits (${money(line13)}) are ${money(-balance)} more than the tax (${money(line12)}). Check for a double payment.`,
  ));
  const eeSs = sumTax(stubs, "SS_EE"), erSs = sumTax(stubs, "SS_ER");
  const eeMed = sumTax(stubs, "MED_EE"), erMed = sumTax(stubs, "MED_ER");
  checks.push(check(
    Math.abs(eeSs - erSs) <= stubs.length && Math.abs(eeMed - erMed) <= stubs.length,
    "Employer Social Security and Medicare match the employee amounts.",
    `Employer and employee amounts differ: Social Security ${money(eeSs)} against ${money(erSs)}, Medicare ${money(eeMed)} against ${money(erMed)}.`,
  ));
  const yearToQuarterEnd = inYear(input.stubs, year).filter((s) => monthOf(s.payday) <= months[2]);
  const overBase = [...byStaff(yearToQuarterEnd).entries()]
    .filter(([, list]) => sumWages(list, "SS_EE", "SS_ER") > rules.socialSecurityWageBaseCents)
    .map(([id]) => id);
  checks.push(check(
    overBase.length === 0,
    "No employee is over the Social Security wage base.",
    `Social Security wages are over the yearly wage base (${money(rules.socialSecurityWageBaseCents)}) for: ${overBase.join(", ")}.`,
  ));
  checks.push(check(
    ssWages <= medWages,
    "Social Security wages are not more than Medicare wages.",
    `Social Security wages (${money(ssWages)}) are more than Medicare wages (${money(medWages)}).`,
  ));

  return {
    form: "941", year, quarter, layoutRevision: rules.layoutRevision,
    line1EmployeeCount: line1,
    line2WagesCents: line2,
    line3FederalIncomeTaxCents: line3,
    line4NoSocialSecurityOrMedicareWages: ssWages === 0 && medWages === 0,
    line5aSocialSecurityWagesCents: ssWages, line5aTaxCents: l5a,
    line5bSocialSecurityTipsCents: 0, line5bTaxCents: 0,
    line5cMedicareWagesCents: medWages, line5cTaxCents: l5c,
    line5dAdditionalMedicareWagesCents: addlWages, line5dTaxCents: l5d,
    line5eTotalSocialSecurityAndMedicareCents: l5e,
    line5fUnreportedTipsTaxCents: 0,
    line6TotalBeforeAdjustmentsCents: line6,
    line7FractionsOfCentsCents: line7,
    line8SickPayAdjustmentCents: 0,
    line9TipsAndLifeInsuranceAdjustmentCents: 0,
    line10TotalAfterAdjustmentsCents: line10,
    line11ResearchCreditCents: 0,
    line12TotalTaxCents: line12,
    line13DepositsCents: line13,
    line14BalanceDueCents: Math.max(0, balance),
    line15OverpaymentCents: Math.max(0, -balance),
    line16Box: box,
    line16Month1Cents: m1, line16Month2Cents: m2, line16Month3Cents: m3,
    line16TotalCents: m1 + m2 + m3,
    scheduleB: nextDay.schedule() === "SEMIWEEKLY"
      ? [...daily.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([payday, cents]) => ({ payday, cents }))
      : null,
    checks, notes,
  };
}
