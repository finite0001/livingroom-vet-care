// Shapes of the rate tables. Every table carries where it came from and the
// dates it covers. Nothing in the engine holds a rate outside these tables.

import type { FilingStatus } from "../../contract.ts";

export interface SourceRef {
  name: string;
  url: string;
  year: number;
}

/** One row of an annual withholding table. */
export interface BracketRow {
  /** Column "at least", in cents. */
  atLeastCents: number;
  /** Tax on wages up to atLeastCents, in cents. */
  baseCents: number;
  /** Rate on wages above atLeastCents. 100 basis points = 1%. */
  rateBasisPoints: number;
}

export type BracketsByStatus = Record<FilingStatus, BracketRow[]>;

export interface FederalTables {
  version: string;
  year: number;
  effectiveFrom: string; // first payday covered, YYYY-MM-DD
  effectiveTo: string; // last payday covered
  payPeriodsPerYear: number[];
  incomeTax: {
    source: SourceRef;
    standard: BracketsByStatus;
    step2Checkbox: BracketsByStatus;
    /** Worksheet 1A line 1g. */
    line1gMarriedJointCents: number;
    line1gOtherCents: number;
    /** Worksheet 1A line 1k, per allowance on a 2019-or-earlier W-4. */
    legacyAllowanceCents: number;
  };
  socialSecurity: { source: SourceRef; rateBasisPoints: number; wageBaseCents: number };
  medicare: {
    source: SourceRef;
    rateBasisPoints: number;
    additionalRateBasisPoints: number;
    additionalThresholdCents: number;
  };
  /** Publication 15 section 7, supplemental wages (bonuses). */
  supplemental: {
    source: SourceRef;
    /** Optional flat rate. Allowed only if income tax was withheld from regular wages this year or last. */
    flatRateBasisPoints: number;
    /** Mandatory rate on supplemental wages above the yearly threshold, whatever the W-4 says. */
    overThresholdRateBasisPoints: number;
    yearlyThresholdCents: number;
  };
  /** An exempt W-4 lasts one calendar year; a new one is due by this month-day, or the next business day (see exempt-w4.ts). */
  exemptW4: { source: SourceRef; renewByMonthDay: string };
  /**
   * Employee elective deferrals to a 401(k)-type plan: generally not subject
   * to income tax withholding, but still Social Security, Medicare and FUTA wages.
   */
  retirementDeferrals: { source: SourceRef; stillTaxedFor: string[] };
  futa: {
    source: SourceRef;
    grossRateBasisPoints: number;
    stateCreditBasisPoints: number;
    wageBaseCents: number;
    note: string;
  };
}

export type ColoradoBracketReading = "PRINTED_FORM" | "WORKBOOK";

export interface ColoradoTables {
  version: string;
  year: number;
  effectiveFrom: string;
  effectiveTo: string;
  payPeriodsPerYear: number[];
  withholding: {
    source: SourceRef;
    calculator: SourceRef;
    /** DR 1098 line 1d when there is no DR 0004 amount. */
    allowanceByStatusCents: Record<FilingStatus, number>;
    /** atLeastCents is column B exactly as printed, including the 25,001 quirk. */
    rows: BracketRow[];
    /**
     * Which reading of the bracket table to use. The printed DR 1098 starts
     * rows 2 to 6 at 25,001, 100,001 ... and subtracts that. The state's own
     * calculator workbook is reported to subtract 25,000, 100,000 ...
     */
    bracketReading: ColoradoBracketReading;
    /** How far the workbook reading moves each row start down (one dollar). */
    workbookOffsetCents: number;
    /** An exempt W-4 with no DR 0004 must be sent to the state above this weekly wage. */
    exemptW4Report: { source: SourceRef; weeklyWagesOverCents: number };
    /** Line 3e is rounded to this many cents (100 = whole dollars). */
    roundToCents: number;
    roundingSource: SourceRef;
  };
  unemployment: {
    source: SourceRef;
    wageBaseCents: number;
    /** False in a year the state says no solvency surcharge is charged. */
    solvencySurchargeInEffect: boolean;
    surchargeSource: SourceRef;
    /** Employee 401(k)-type deferrals stay in unemployment wages. */
    retirementDeferralsAreWages: boolean;
    wagesSource: SourceRef;
  };
  famli: {
    source: SourceRef;
    employeeRateBasisPoints: number;
    employerRateBasisPoints: number;
    wageCapCents: number;
  };
}

/** City and County of Denver occupational privilege tax ("head tax"). */
export interface DenverTables {
  version: string;
  year: number;
  effectiveFrom: string;
  effectiveTo: string;
  source: SourceRef;
  guide: SourceRef;
  /** Taken once per calendar month from each taxable employee. */
  employeeMonthlyCents: number;
  /** Paid by the employer once per calendar month for each taxable employee. */
  employerMonthlyCents: number;
  /** Denver pay in the calendar month must be at least this. */
  monthlyEarningsThresholdCents: number;
}
