// Deposit and due-date rules, one table per payday year, each with its source.
// Asking for a year with no table throws.

import type { Agency, Cents, ColoradoWithholdingFrequency, FederalDepositSchedule } from "../contract.ts";

export interface PaymentChannel {
  payTo: string;
  how: string;
  /** Bank business days between starting the payment and the day it settles. */
  leadBusinessDays: number;
  /** True when the lead time comes from the agency. False when it is a safety margin. */
  leadConfirmed: boolean;
  leadNote: string;
}

export interface DepositRules {
  year: number;
  federal: {
    source: string;
    /** Lookback period used to set the schedule for this year. */
    lookbackStart: string;
    lookbackEnd: string;
    /** Semiweekly when lookback tax is more than this. */
    lookbackSemiweeklyOverCents: Cents;
    /** Next-day deposit when this much or more builds up in one deposit period. */
    nextDayTriggerCents: Cents;
    /** Quarter tax under this may be paid with Form 941. */
    payWithReturnUnderCents: Cents;
    monthlyDueDay: number;
    semiweeklyBusinessDaysAfterPeriod: number;
    /** Deposit unemployment (FUTA) tax when the running total is more than this. */
    futaDepositOverCents: Cents;
  };
  /**
   * Backup withholding (Form 945). The monthly, semiweekly and next-day rules are the ones above, but the
   * return covers a whole calendar year, the lookback is its own, and the tax is never deposited together
   * with Form 941 tax.
   */
  form945: {
    source: string;
    /** The calendar year whose Form 945 total (line 3) sets this year's schedule. */
    lookbackYear: number;
    /** Semiweekly when that total is more than this. */
    lookbackSemiweeklyOverCents: Cents;
    /** No deposit is needed when the whole year's tax is under this. */
    payWithReturnUnderCents: Cents;
  };
  colorado: {
    withholdingSource: string;
    /** Quarterly when yearly withholding is under this. */
    quarterlyUnderCents: Cents;
    /** Weekly from this amount. Sources differ on "over" or "at least"; the stricter reading is used. */
    weeklyFromCents: Cents;
    monthlyDueDay: number;
    weeklyBusinessDaysAfterFriday: number;
    unemploymentSource: string;
    famliSource: string;
    /** Whether a weekend due date moves to the next business day. */
    weekendMovesLater: Record<"CO_DOR" | "CO_UI" | "CO_FAMLI", boolean | "NOT_CONFIRMED">;
  };
  denverOpt: {
    source: string;
    employeeMonthlyCents: Cents;
    businessMonthlyCents: Cents;
    /** Monthly pay for Denver work at or above this makes an employee taxable. */
    monthlyEarningsTestCents: Cents;
    /** Monthly filing is required from this many liable people. */
    monthlyFilingFromLiablePeople: number;
    ratesConfirmedForYear: boolean;
    note: string;
  };
  payment: Record<Agency, PaymentChannel>;
}

const P15 = "https://www.irs.gov/pub/irs-pdf/p15.pdf";
const BUFFER_NOTE =
  "Safety margin, not an agency rule. The agency's cut-off time was not confirmed. Change it once the portal's cut-off is known.";

const RULES: Record<number, DepositRules> = {
  2027: {
    year: 2027,
    federal: {
      source: `${P15} (Publication 15 for 2027, sections 11 and 14)`,
      lookbackStart: "2025-07-01",
      lookbackEnd: "2026-06-30",
      lookbackSemiweeklyOverCents: 5_000_000,
      nextDayTriggerCents: 10_000_000,
      payWithReturnUnderCents: 250_000,
      monthlyDueDay: 15,
      semiweeklyBusinessDaysAfterPeriod: 3,
      futaDepositOverCents: 50_000,
    },
    form945: {
      // Lookback: "For 2027, you're a monthly schedule depositor for Form 945 if the total tax reported on
      // your 2025 Form 945 (line 3) was $50,000 or less" (Instructions for Form 945 (2026)). Publication 15
      // (2027), section 11: the same deposit rules apply, with an annual return period; a new employer's
      // lookback tax counts as zero; Form 945 tax is never combined with Form 941 deposits.
      source: "Instructions for Form 945 (2026), https://www.irs.gov/instructions/i945; Publication 15 (2027), section 11, https://www.irs.gov/publications/p15",
      lookbackYear: 2025,
      lookbackSemiweeklyOverCents: 5_000_000,
      payWithReturnUnderCents: 250_000,
    },
    colorado: {
      withholdingSource:
        "https://tax.colorado.gov/withholding-filing-frequency-due-dates and https://tax.colorado.gov/withholding-tax-guide",
      quarterlyUnderCents: 700_000,
      weeklyFromCents: 5_000_000,
      monthlyDueDay: 15,
      weeklyBusinessDaysAfterFriday: 3,
      unemploymentSource: "https://cdle.colorado.gov/ui/employers/requirements/premiums/wage-reporting",
      famliSource: "https://famli.colorado.gov/rules-guidance (7 CCR 1107-1, rule 1.4)",
      weekendMovesLater: { CO_DOR: true, CO_UI: "NOT_CONFIRMED", CO_FAMLI: "NOT_CONFIRMED" },
    },
    denverOpt: {
      source:
        "City and County of Denver Treasury Tax Rule 004 (dated 2026-09-18) and Tax Guide Topics 30 and 61 (2026 editions), denvergov.org",
      employeeMonthlyCents: 575,
      businessMonthlyCents: 400,
      monthlyEarningsTestCents: 50_000,
      monthlyFilingFromLiablePeople: 60,
      ratesConfirmedForYear: false,
      note:
        "Rates come from Denver's 2026 tax guide; a 2027 edition was not found. An older city booklet says monthly filing starts at 10 employees; Tax Rule 004 (newer) says 60.",
    },
    payment: {
      IRS_941: {
        payTo: "the IRS (United States Treasury)",
        how: "EFTPS (eftps.gov), Form 941 federal tax deposit",
        leadBusinessDays: 1,
        leadConfirmed: true,
        leadNote: "EFTPS payments must be scheduled by 8 p.m. Eastern the day before the due date.",
      },
      IRS_940: {
        payTo: "the IRS (United States Treasury)",
        how: "EFTPS (eftps.gov), Form 940 federal tax deposit",
        leadBusinessDays: 1,
        leadConfirmed: true,
        leadNote: "EFTPS payments must be scheduled by 8 p.m. Eastern the day before the due date.",
      },
      // Ways to pay: Instructions for Form 945 (2026), "How To Deposit". Lead time: as for Form 941.
      IRS_945: {
        payTo: "the IRS (United States Treasury)",
        how: "EFTPS (eftps.gov), Form 945 federal tax deposit. Keep it separate from Form 941 payments",
        leadBusinessDays: 1,
        leadConfirmed: true,
        leadNote: "EFTPS payments must be scheduled by 8 p.m. Eastern the day before the due date.",
      },
      CO_DOR: {
        payTo: "the Colorado Department of Revenue",
        how: "Revenue Online, wage withholding payment. The payment is the return: do not also file form DR 1094.",
        leadBusinessDays: 2,
        leadConfirmed: false,
        leadNote: BUFFER_NOTE,
      },
      CO_UI: {
        payTo: "the Colorado Department of Labor and Employment (unemployment insurance)",
        how: "MyUI Employer+",
        leadBusinessDays: 2,
        leadConfirmed: false,
        leadNote: BUFFER_NOTE,
      },
      CO_FAMLI: {
        payTo: "the Colorado FAMLI Division",
        how: "My FAMLI+ Employer",
        leadBusinessDays: 2,
        leadConfirmed: false,
        leadNote: BUFFER_NOTE,
      },
      DENVER_OPT: {
        payTo: "the City and County of Denver, Treasury Division",
        how: "Denver eBiz Tax Center, occupational privilege tax return",
        leadBusinessDays: 2,
        leadConfirmed: false,
        leadNote: BUFFER_NOTE,
      },
    },
  },
};

export function depositRulesFor(year: number): DepositRules {
  const rules = RULES[year];
  if (!rules) {
    // For whoever adds it: a new entry in RULES above, checked against that year's Publication 15, Form 945 instructions and the Colorado pages.
    throw new Error(`The tax payment rules for ${year} are not in the app yet. They must be added and checked first.`);
  }
  return rules;
}

/**
 * The federal schedule the lookback rule gives. Pass null for an employer with
 * no payroll in the lookback period (a new employer): that counts as zero.
 * An employer that has hit the $100,000 rule is semiweekly whatever this says.
 */
export function federalScheduleFromLookback(
  year: number,
  lookbackTaxCents: Cents | null,
): FederalDepositSchedule {
  const rules = depositRulesFor(year);
  return (lookbackTaxCents ?? 0) > rules.federal.lookbackSemiweeklyOverCents ? "SEMIWEEKLY" : "MONTHLY";
}

/**
 * The Form 945 schedule its own lookback gives. Pass 0 for a business that filed no Form 945 that year.
 * An employer that met the $100,000 rule as a monthly depositor this year or last is semiweekly whatever this says.
 */
export function form945ScheduleFromLookback(year: number, lookbackTaxCents: Cents): FederalDepositSchedule {
  return lookbackTaxCents > depositRulesFor(year).form945.lookbackSemiweeklyOverCents ? "SEMIWEEKLY" : "MONTHLY";
}

/**
 * The Colorado filing frequency the published thresholds suggest. The
 * Department of Revenue assigns the real one; use its letter when it differs.
 */
export function coloradoFrequencyFromAnnual(
  year: number,
  annualWithholdingCents: Cents,
): ColoradoWithholdingFrequency {
  const co = depositRulesFor(year).colorado;
  if (annualWithholdingCents < co.quarterlyUnderCents) return "QUARTERLY";
  if (annualWithholdingCents >= co.weeklyFromCents) return "WEEKLY";
  return "MONTHLY";
}
