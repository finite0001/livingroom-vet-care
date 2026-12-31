// Figures the forms need, one table per payday year, each with its source.
// Asking for a year with no table throws: never guess a legal value.

import type { Cents } from "../contract.ts";

function need<T>(table: Record<number, T>, year: number, what: string): T {
  const hit = table[year];
  if (!hit) {
    throw new Error(`The ${what} figures for ${year} are not in the app yet. They must be added and checked first.`);
  }
  return hit;
}

// ---------- Form 941 ----------

export interface Form941Rules {
  year: number;
  source: string;
  layoutRevision: string;
  layoutConfirmedForYear: boolean;
  /** Line 5a and 5b multiplier, per thousand (0.124). */
  socialSecurityPerThousand: number;
  /** Line 5c multiplier, per thousand (0.029). */
  medicarePerThousand: number;
  /** Line 5d multiplier, per thousand (0.009). */
  additionalMedicarePerThousand: number;
  socialSecurityWageBaseCents: Cents;
  additionalMedicareOverCents: Cents;
  /** Line 16, first box: line 12 under this amount. */
  smallQuarterUnderCents: Cents;
  nextDayTriggerCents: Cents;
}

const FORM_941: Record<number, Form941Rules> = {
  2027: {
    year: 2027,
    source:
      "Rates and wage base: IRS Publication 15 for 2027 (https://www.irs.gov/pub/irs-pdf/p15.pdf). Line layout: Form 941 (Rev. March 2026), https://www.irs.gov/pub/irs-pdf/f941.pdf",
    layoutRevision: "Form 941 (Rev. March 2026)",
    layoutConfirmedForYear: false,
    socialSecurityPerThousand: 124,
    medicarePerThousand: 29,
    additionalMedicarePerThousand: 9,
    socialSecurityWageBaseCents: 19_230_000,
    additionalMedicareOverCents: 20_000_000,
    smallQuarterUnderCents: 250_000,
    nextDayTriggerCents: 10_000_000,
  },
};

export const form941RulesFor = (year: number) => need(FORM_941, year, "Form 941");

// ---------- Form 940 ----------

export interface Form940Rules {
  year: number;
  source: string;
  layoutRevision: string;
  layoutConfirmedForYear: boolean;
  wageBaseCents: Cents;
  /** Line 8 multiplier, per thousand (0.006). */
  netRatePerThousand: number;
  /** Line 9 multiplier, per thousand (0.054). */
  stateCreditPerThousand: number;
  /** Line 14: a balance over this must be deposited. Part 5 is filled in when line 12 is over this. */
  depositOverCents: Cents;
  state: string;
  /** Colorado credit reduction rate in basis points. Null until the Department of Labor publishes the year's list. */
  creditReductionBasisPoints: number | null;
  creditReductionNote: string;
}

const FORM_940: Record<number, Form940Rules> = {
  2027: {
    year: 2027,
    source:
      "IRS Publication 15 for 2027, section 14. Line layout: Form 940 for 2026, https://www.irs.gov/pub/irs-pdf/f940.pdf",
    layoutRevision: "Form 940 (2026)",
    layoutConfirmedForYear: false,
    wageBaseCents: 700_000,
    netRatePerThousand: 6,
    stateCreditPerThousand: 54,
    depositOverCents: 50_000,
    state: "CO",
    creditReductionBasisPoints: null,
    creditReductionNote:
      "The 2027 credit reduction list is published in November 2027 (https://oui.doleta.gov/unemploy/). Colorado had none for 2026.",
  },
};

export const form940RulesFor = (year: number) => need(FORM_940, year, "Form 940");

// ---------- Form 945 ----------

export interface Form945Rules {
  year: number;
  source: string;
  layoutRevision: string;
  layoutConfirmedForYear: boolean;
  /** Line 7 and Form 945-A are left blank when line 3 is under this, and the tax may be paid with the return. */
  smallYearUnderCents: Cents;
}

const FORM_945: Record<number, Form945Rules> = {
  2027: {
    year: 2027,
    source:
      "Line layout and the line 7 and Form 945-A rules: Instructions for Form 945 (2026), https://www.irs.gov/instructions/i945. The $2,500 rule: Publication 15 for 2027, section 11, https://www.irs.gov/publications/p15",
    layoutRevision: "Form 945 (2026)",
    layoutConfirmedForYear: false,
    smallYearUnderCents: 250_000,
  },
};

export const form945RulesFor = (year: number) => need(FORM_945, year, "Form 945");

// ---------- Colorado unemployment ----------

export interface CoUnemploymentRules {
  year: number;
  source: string;
  chargeableWageBaseCents: Cents;
  /** False when the year has no solvency surcharge. */
  solvencySurchargeInEffect: boolean;
}

const CO_UI: Record<number, CoUnemploymentRules> = {
  2027: {
    year: 2027,
    source: "https://cdle.colorado.gov/ui/employers/requirements/premiums/premium-rates",
    chargeableWageBaseCents: 3_210_000,
    solvencySurchargeInEffect: false,
  },
};

export const coUnemploymentRulesFor = (year: number) => need(CO_UI, year, "Colorado unemployment");

// ---------- Colorado FAMLI ----------

export interface FamliRules {
  year: number;
  source: string;
  /** Employee share, per hundred thousand (0.43% = 430). */
  employeePerHundredThousand: number;
  employerPerHundredThousand: number;
  wageCapCents: Cents;
  /** The employer share is owed from this many employees. */
  employerShareFromEmployees: number;
}

const FAMLI: Record<number, FamliRules> = {
  2027: {
    year: 2027,
    source:
      "https://famli.colorado.gov/rules-guidance ; https://famli.colorado.gov/individuals-and-families/how-famli-works/premium-and-benefits-calculator ; https://famli.colorado.gov/employers/small-business-corner",
    employeePerHundredThousand: 430,
    employerPerHundredThousand: 430,
    wageCapCents: 19_230_000,
    employerShareFromEmployees: 10,
  },
};

export const famliRulesFor = (year: number) => need(FAMLI, year, "Colorado FAMLI");

// ---------- Form W-2 ----------

export interface W2Rules {
  year: number;
  source: string;
  instructionsConfirmedForYear: boolean;
  socialSecurityWageBaseCents: Cents;
  /** Employee Social Security rate, per thousand (6.2% = 62). */
  socialSecurityPerThousand: number;
  /** Employee Medicare rate, per ten thousand (1.45% = 145). */
  medicarePerTenThousand: number;
  additionalMedicarePerThousand: number;
  additionalMedicareOverCents: Cents;
  /** Box 12 code for the overtime premium ("the extra half"). */
  qualifiedOvertimeCode: string;
  qualifiedOvertimeNote: string;
}

const W2: Record<number, W2Rules> = {
  2027: {
    year: 2027,
    source:
      "Rates and wage base: IRS Publication 15 for 2027. Boxes and codes: General Instructions for Forms W-2 and W-3 (2026), https://www.irs.gov/pub/irs-pdf/iw2w3.pdf",
    instructionsConfirmedForYear: false,
    socialSecurityWageBaseCents: 19_230_000,
    socialSecurityPerThousand: 62,
    medicarePerTenThousand: 145,
    additionalMedicarePerThousand: 9,
    additionalMedicareOverCents: 20_000_000,
    qualifiedOvertimeCode: "TT",
    qualifiedOvertimeNote:
      "Code TT is only the premium part of overtime required by the federal Fair Labor Standards Act. Overtime owed only under Colorado rules (for example over 12 hours in a day) must be left out.",
  },
};

export const w2RulesFor = (year: number) => need(W2, year, "Form W-2");

// ---------- Form 1099-NEC ----------

export interface NecRules {
  year: number;
  source: string;
  /** Report when payments for the year are at least this much. */
  reportAtLeastCents: Cents;
}

const NEC: Record<number, NecRules> = {
  2026: {
    year: 2026,
    source: "Instructions for Forms 1099-MISC and 1099-NEC, https://www.irs.gov/pub/irs-pdf/i1099mec.pdf",
    reportAtLeastCents: 200_000,
  },
  2027: {
    year: 2027,
    source: "IRS Publication 15 for 2027, What's New (https://www.irs.gov/pub/irs-pdf/p15.pdf)",
    reportAtLeastCents: 210_000,
  },
};

export const necRulesFor = (year: number) => need(NEC, year, "Form 1099-NEC");
