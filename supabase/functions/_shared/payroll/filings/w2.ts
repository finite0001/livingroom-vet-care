// Form W-2 figures per employee and Form W-3 totals, from approved paystubs.

import type { Cents, Paystub, RetirementPlanType, StaffPayrollInfo } from "../contract.ts";
import { byStaff, check, inYear, money, mulRate, sumGross, sumTax, sumWages } from "./stubMath.ts";
import type { Check } from "./stubMath.ts";
import { w2RulesFor } from "./tables.ts";

/** Box 12 codes this module can place. */
export type RetirementBox12Code = "D" | "E" | "S" | "AA";

/** Box 12 code for each plan type: D for a 401(k), E for a 403(b), S for a SIMPLE IRA. */
export const RETIREMENT_BOX12_CODE: Record<RetirementPlanType, RetirementBox12Code> = {
  "401K": "D",
  "403B": "E",
  SIMPLE_IRA: "S",
};

export interface W2Input {
  stubs: Paystub[];
  year: number;
  /**
   * Each person's payroll facts. Their `retirementPlanType` picks the box 12
   * code for their pre-tax retirement deductions (the paystub does not say
   * which plan it is).
   */
  staff?: StaffPayrollInfo[];
  /**
   * Box 12 code for pre-tax retirement deductions, for everyone: D for a
   * 401(k), E for a 403(b), S for a SIMPLE IRA. When given it is used in
   * place of the plan type on file (configuration the accountant can set).
   */
  retirementBox12Code?: RetirementBox12Code;
}

export interface W2Figures {
  staffId: string;
  year: number;
  grossCents: Cents;
  box1WagesCents: Cents;
  box2FederalIncomeTaxCents: Cents;
  box3SocialSecurityWagesCents: Cents;
  box4SocialSecurityTaxCents: Cents;
  box5MedicareWagesCents: Cents;
  box6MedicareTaxCents: Cents;
  box12: { code: string; cents: Cents }[];
  /**
   * The federal overtime premium ("the extra half" for hours over 40 in a
   * week, earning kind OVERTIME_PREMIUM_FLSA), also listed in box 12.
   * Overtime only Colorado requires (OVERTIME_PREMIUM_CO) is not counted.
   */
  qualifiedOvertimeCents: Cents;
  box13RetirementPlan: boolean;
  /**
   * Denver occupational privilege tax taken from pay. In no box: the W-2
   * instructions keep boxes 18 to 20 for local income tax, which this is not,
   * and leave box 14a to the employer. Denver's Tax Guide Topic 61 does not say.
   */
  denverOccupationalTaxCents: Cents;
  /** Box 14a: optional information for the employee. */
  box14: { label: string; cents: Cents }[];
  box15State: string;
  box16StateWagesCents: Cents;
  box17StateIncomeTaxCents: Cents;
}

export interface W3Totals {
  year: number;
  w2Count: number;
  grossCents: Cents;
  box1WagesCents: Cents;
  box2FederalIncomeTaxCents: Cents;
  box3SocialSecurityWagesCents: Cents;
  box4SocialSecurityTaxCents: Cents;
  box5MedicareWagesCents: Cents;
  box6MedicareTaxCents: Cents;
  box12Totals: { code: string; cents: Cents }[];
  box16StateWagesCents: Cents;
  box17StateIncomeTaxCents: Cents;
}

export interface W2Result {
  year: number;
  employees: W2Figures[];
  w3: W3Totals;
  /** All employees together. In no W-3 box. */
  denverOccupationalTaxCents: Cents;
  checks: Check[];
  notes: string[];
}

export function w2Figures(input: W2Input): W2Result {
  const { year } = input;
  const rules = w2RulesFor(year);
  const stubs = inYear(input.stubs, year);
  const checks: Check[] = [];
  const notes: string[] = [];
  if (!rules.instructionsConfirmedForYear) {
    notes.push(`Boxes and codes follow the 2026 W-2 instructions. Check them against the ${year} instructions before filing.`);
  }
  notes.push(rules.qualifiedOvertimeNote);
  notes.push("Box 12 code DD (cost of employer health coverage) and other employer-paid benefits are not in the paystub data and are not included.");
  notes.push("Box 14a shows the employee's Colorado FAMLI premiums for their information. Whether this is required was not confirmed.");

  const planOf = new Map((input.staff ?? []).map((s) => [s.staffId, s.retirementPlanType]));
  let retirementWithoutCode = false;
  const employees: W2Figures[] = [...byStaff(stubs).entries()].map(([staffId, list]) => {
    const overtime = list.reduce(
      (s, stub) => s + stub.earnings.filter((e) => e.kind === "OVERTIME_PREMIUM_FLSA").reduce((t, e) => t + e.cents, 0), 0);
    const retirement = list.reduce(
      (s, stub) => s + stub.deductions.filter((d) => d.kind === "RETIREMENT_PRETAX").reduce((t, d) => t + d.cents, 0), 0);
    const box12: { code: string; cents: Cents }[] = [];
    if (retirement > 0) {
      const planType = planOf.get(staffId) ?? null;
      const code = input.retirementBox12Code ?? (planType ? RETIREMENT_BOX12_CODE[planType] : undefined);
      if (code) box12.push({ code, cents: retirement });
      else retirementWithoutCode = true;
    }
    if (overtime > 0) box12.push({ code: rules.qualifiedOvertimeCode, cents: overtime });
    const famli = sumTax(list, "CO_FAMLI_EE");
    return {
      staffId, year,
      grossCents: sumGross(list),
      box1WagesCents: sumWages(list, "FIT"),
      box2FederalIncomeTaxCents: sumTax(list, "FIT"),
      box3SocialSecurityWagesCents: sumWages(list, "SS_EE", "SS_ER"),
      box4SocialSecurityTaxCents: sumTax(list, "SS_EE"),
      box5MedicareWagesCents: sumWages(list, "MED_EE", "MED_ER"),
      box6MedicareTaxCents: sumTax(list, "MED_EE") + sumTax(list, "ADDL_MED"),
      box12,
      qualifiedOvertimeCents: overtime,
      box13RetirementPlan: retirement > 0,
      denverOccupationalTaxCents: sumTax(list, "DEN_OPT_EE"),
      box14: famli > 0 ? [{ label: "CO FAMLI", cents: famli }] : [],
      box15State: "CO",
      box16StateWagesCents: sumWages(list, "CO_SIT"),
      box17StateIncomeTaxCents: sumTax(list, "CO_SIT"),
    };
  });

  const total = (pick: (e: W2Figures) => Cents) => employees.reduce((s, e) => s + pick(e), 0);
  const codes = [...new Set(employees.flatMap((e) => e.box12.map((b) => b.code)))].sort();
  const w3: W3Totals = {
    year,
    w2Count: employees.length,
    grossCents: total((e) => e.grossCents),
    box1WagesCents: total((e) => e.box1WagesCents),
    box2FederalIncomeTaxCents: total((e) => e.box2FederalIncomeTaxCents),
    box3SocialSecurityWagesCents: total((e) => e.box3SocialSecurityWagesCents),
    box4SocialSecurityTaxCents: total((e) => e.box4SocialSecurityTaxCents),
    box5MedicareWagesCents: total((e) => e.box5MedicareWagesCents),
    box6MedicareTaxCents: total((e) => e.box6MedicareTaxCents),
    box12Totals: codes.map((code) => ({
      code,
      cents: total((e) => e.box12.filter((b) => b.code === code).reduce((s, b) => s + b.cents, 0)),
    })),
    box16StateWagesCents: total((e) => e.box16StateWagesCents),
    box17StateIncomeTaxCents: total((e) => e.box17StateIncomeTaxCents),
  };

  const denverOccupationalTaxCents = total((e) => e.denverOccupationalTaxCents);
  if (denverOccupationalTaxCents > 0) {
    notes.push(`Ask the CPA: should the Denver occupational tax taken from pay (${money(denverOccupationalTaxCents)} for the year) be shown on each W-2 in box 14a? It is in no box now. The IRS lets an employer use box 14a for such items but does not require it, and Denver's guide does not say.`);
  }

  const staff = byStaff(stubs);
  const bad = (test: (e: W2Figures, count: number) => boolean) =>
    employees.filter((e) => test(e, staff.get(e.staffId)!.length)).map((e) => e.staffId);

  const overBase = bad((e) => e.box3SocialSecurityWagesCents > rules.socialSecurityWageBaseCents);
  checks.push(check(
    overBase.length === 0,
    "Box 3 is within the Social Security wage base for everyone.",
    `Box 3 is over the wage base (${money(rules.socialSecurityWageBaseCents)}) for: ${overBase.join(", ")}.`,
  ));
  const ssOff = bad((e, n) =>
    Math.abs(e.box4SocialSecurityTaxCents - mulRate(e.box3SocialSecurityWagesCents, rules.socialSecurityPerThousand, 1000)) > n);
  checks.push(check(
    ssOff.length === 0,
    "Box 4 agrees with box 3 times the Social Security rate for everyone.",
    `Box 4 does not agree with box 3 times the Social Security rate for: ${ssOff.join(", ")}.`,
  ));
  const medOff = bad((e, n) => {
    const overThreshold = Math.max(0, e.box5MedicareWagesCents - rules.additionalMedicareOverCents);
    const expected = mulRate(e.box5MedicareWagesCents, rules.medicarePerTenThousand, 10_000) +
      mulRate(overThreshold, rules.additionalMedicarePerThousand, 1000);
    return Math.abs(e.box6MedicareTaxCents - expected) > n + 1;
  });
  checks.push(check(
    medOff.length === 0,
    "Box 6 agrees with box 5 times the Medicare rates for everyone.",
    `Box 6 does not agree with box 5 times the Medicare rates for: ${medOff.join(", ")}.`,
  ));
  const overtimeOff = bad((e) => e.qualifiedOvertimeCents > e.box1WagesCents);
  checks.push(check(
    overtimeOff.length === 0,
    "The overtime premium in box 12 is not more than box 1 for anyone.",
    `The overtime premium is more than box 1 wages for: ${overtimeOff.join(", ")}.`,
  ));
  checks.push(check(
    !retirementWithoutCode,
    "Retirement deductions have a box 12 code.",
    "There are pre-tax retirement deductions but no box 12 code was given. Set the person's retirement plan type, or say which plan it is (D for 401(k), E for 403(b), S for SIMPLE IRA).",
  ));
  const footed = w3.box1WagesCents === sumWages(stubs, "FIT") && w3.box2FederalIncomeTaxCents === sumTax(stubs, "FIT") &&
    w3.grossCents === sumGross(stubs);
  checks.push(check(
    footed,
    `W-3 totals equal the sum of ${employees.length} W-2s.`,
    "W-3 totals do not equal the sum of the W-2s.",
  ));

  return { year, employees, w3, denverOccupationalTaxCents, checks, notes };
}
