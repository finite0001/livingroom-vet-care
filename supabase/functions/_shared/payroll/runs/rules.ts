// Legal values the pay-run planners use, one table per payday year. Every
// value has a source that was read on the date shown. Asking for a year with
// no table throws: nothing here borrows another year's numbers.
//
// Values marked `verified: false` could not be read from a primary source and
// are worded as questions for the CPA, never applied as a rule.

import type { Cents, IsoDate } from "../contract.ts";

export interface RuleSource {
  name: string;
  url: string;
  /** The day the page was read. */
  checkedOn: IsoDate;
}

export interface RunRules {
  year: number;
  /** First and last payday this table covers. */
  effectiveFrom: IsoDate;
  effectiveTo: IsoDate;

  /**
   * Federal income tax on bonuses and commissions. The rates live in the tax
   * engine's tables; only the conditions for choosing a method are here.
   */
  supplemental: {
    source: RuleSource;
    /**
     * The flat rate may be used only when the extra pay is shown separately
     * from regular pay AND income tax was withheld from the person's regular
     * wages in this calendar year or the one before. Otherwise the extra pay
     * must be taxed together with regular pay.
     */
    flatNeedsTaxWithheldFromRegularWagesThisOrLastYear: true;
    flatNeedsExtraPayShownSeparately: true;
  };

  /** Fixing pay after the fact. */
  corrections: {
    source: RuleSource;
    /**
     * Money paid back in the same calendar year lowers that year's wages and
     * taxes. Money paid back in a later year does not change the earlier
     * year's income tax or taxable wages (Form W-2 box 1); only Social
     * Security and Medicare can be recovered.
     */
    laterYearRepaymentKeepsIncomeTax: true;
    /** Named in the source for each case. */
    priorQuarterForm: string;
    wageStatementForms: string[];
    employeePublication: string;
  };

  contractors: {
    /** Form 1099-NEC is needed from this much paid in the year. */
    form1099NecThresholdCents: Cents;
    thresholdSource: RuleSource;
    backupWithholdingRateBasisPoints: number;
    backupSource: RuleSource;
    /** Where backup withholding is reported. */
    backupWithholdingReturn: string;
    /** Colorado asks for contractors to be reported as new hires when they give a Social Security number. */
    coloradoNewHireDays: number;
    coloradoNewHireSource: RuleSource;
  };

  foreignContractors: {
    source: RuleSource;
    sourceRule: RuleSource;
    /** Tax generally withheld from US-source pay to a foreign person, before any treaty. */
    usSourceWithholdingBasisPoints: number;
    forms: string[];
  };

  colorado: {
    regularPay: {
      source: RuleSource;
      /** Regular paydays fall no later than this many days after the pay period closes, unless both sides agree otherwise. */
      paydayWithinDaysAfterPeriodEnd: number;
    };
    finalPay: {
      source: RuleSource;
      /** Let go by the employer: due at once. */
      employerEndedDue: "IMMEDIATELY";
      /** If payroll is closed at that moment: this many hours after its next workday starts. */
      hoursAfterPayrollNextOpens: number;
      /** If payroll is done away from the work site. */
      hoursAfterPayrollNextOpensOffSite: number;
      /** Quit or resigned. */
      employeeEndedDue: "NEXT_REGULAR_PAYDAY";
      /** Earned vacation must be paid at separation and cannot be forfeited. */
      earnedVacationMustBePaid: true;
      vacationSource: RuleSource;
      /** Unused paid sick leave need not be paid out; it comes back if rehired within this many months. */
      sickLeavePaidOut: false;
      sickLeaveReinstatedIfRehiredWithinMonths: number;
      sickLeaveSource: RuleSource;
      separationNotice: { form: string; source: RuleSource };
    };
    deductions: {
      source: RuleSource;
      guidance: RuleSource;
      /**
       * Taking an overpayment back from wages needs all of these (CDLE INFO #16):
       * a written agreement; written notice of the amount and how it will be
       * taken; the wages it comes from are earned in a pay period after the
       * one the notice was given in.
       */
      overpaymentNeedsWrittenAgreement: true;
      overpaymentNeedsWrittenNotice: true;
      overpaymentOnlyFromLaterPeriod: true;
      /** The statute never allows a deduction below the minimum wage; the planner keeps that floor. */
      keepMinimumWage: true;
    };
    newHire: { source: RuleSource; daysToReport: number };
  };

  /** Overtime owed again when a bonus counts toward the regular rate. */
  bonusOvertime: { source: RuleSource };
}

const CHECKED: IsoDate = "2026-12-29";
const P15_2027: RuleSource = {
  name: "IRS Publication 15 (2027), section 7, section 13 and What's New",
  url: "https://www.irs.gov/publications/p15",
  checkedOn: CHECKED,
};
const WAGE_ACT: RuleSource = {
  name: "Colorado Wage Act, C.R.S. 8-4-101 to 8-4-109 (CDLE copy revised August 6, 2025)",
  url: "https://cdle.colorado.gov/sites/g/files/lrnvjt4661/files/colorado_wage_act_revised_august_6%2C_2025.pdf",
  checkedOn: CHECKED,
};
const CO_NEW_HIRE: RuleSource = {
  name: "Colorado State Directory of New Hires: New Hire Reporting",
  url: "https://childsupport.colorado.gov/new-hire-reporting",
  checkedOn: CHECKED,
};

export const RUN_RULES_2027: RunRules = {
  year: 2027,
  effectiveFrom: "2027-01-01",
  effectiveTo: "2027-12-31",
  supplemental: {
    source: P15_2027,
    flatNeedsTaxWithheldFromRegularWagesThisOrLastYear: true,
    flatNeedsExtraPayShownSeparately: true,
  },
  corrections: {
    source: P15_2027,
    laterYearRepaymentKeepsIncomeTax: true,
    priorQuarterForm: "Form 941-X",
    wageStatementForms: ["Form W-2c", "Form W-3c"],
    employeePublication: "IRS Publication 525 (Repayments)",
  },
  contractors: {
    form1099NecThresholdCents: 2_100_00,
    thresholdSource: P15_2027,
    backupWithholdingRateBasisPoints: 2400,
    backupSource: {
      name: "IRS Publication 15 (2027), Backup withholding; IRS backup withholding page",
      url: "https://www.irs.gov/businesses/small-businesses-self-employed/backup-withholding",
      checkedOn: CHECKED,
    },
    backupWithholdingReturn: "Form 945",
    coloradoNewHireDays: 20,
    coloradoNewHireSource: CO_NEW_HIRE,
  },
  foreignContractors: {
    source: {
      name: "IRS: NRA withholding (US-source income of foreign persons, Forms 1042 and 1042-S)",
      url: "https://www.irs.gov/individuals/international-taxpayers/nra-withholding",
      checkedOn: CHECKED,
    },
    sourceRule: {
      name: "IRS: Source of income, personal service income (where the work is done decides the source)",
      url: "https://www.irs.gov/individuals/international-taxpayers/source-of-income-personal-service-income",
      checkedOn: CHECKED,
    },
    usSourceWithholdingBasisPoints: 3000,
    forms: ["Form 1042", "Form 1042-S"],
  },
  colorado: {
    regularPay: {
      source: { ...WAGE_ACT, name: "Colorado Wage Act, C.R.S. 8-4-103(1)(a)" },
      paydayWithinDaysAfterPeriodEnd: 10,
    },
    finalPay: {
      source: { ...WAGE_ACT, name: "Colorado Wage Act, C.R.S. 8-4-109(1)" },
      employerEndedDue: "IMMEDIATELY",
      hoursAfterPayrollNextOpens: 6,
      hoursAfterPayrollNextOpensOffSite: 24,
      employeeEndedDue: "NEXT_REGULAR_PAYDAY",
      earnedVacationMustBePaid: true,
      vacationSource: {
        name: "C.R.S. 8-4-101(14)(a)(III); CDLE INFO #3E and Wage Protection Rule 2.17 (no forfeiture of earned vacation)",
        url: "https://cdle.colorado.gov/sites/cdle/files/info_%233e_payment_of_earned_vacation_upon_separation_of_employment_05.29.24.pdf",
        checkedOn: CHECKED,
      },
      sickLeavePaidOut: false,
      sickLeaveReinstatedIfRehiredWithinMonths: 6,
      sickLeaveSource: {
        name: "C.R.S. 8-13.3-403 (no payment for unused leave; reinstated if rehired within six months)",
        url: "https://cdle.colorado.gov/sites/cdle/files/colorado_healthy_families_and_workplaces_act_revised_aug_7_2023.pdf",
        checkedOn: CHECKED,
      },
      separationNotice: {
        form: "CDLE Form 22-234, Notice of Potential Availability of Unemployment Insurance Benefits",
        source: {
          name: "C.R.S. 8-74-101(4); CDLE Form 22-234",
          url: "https://cdle.colorado.gov/sites/cdle/files/documents/Employer-Separation-Form-22-234-fillable.pdf",
          checkedOn: CHECKED,
        },
      },
    },
    deductions: {
      source: { ...WAGE_ACT, name: "Colorado Wage Act, C.R.S. 8-4-105 and 8-4-109(2)" },
      guidance: {
        name: "CDLE INFO #16: Deductions From, and Credits Towards, Employee Pay (July 15, 2025), part B, Example 3",
        url: "https://cdle.colorado.gov/sites/cdle/files/info_%2316_deductions_from%2C_and_credits_towards%2C_employee_pay_07.15.25.pdf",
        checkedOn: CHECKED,
      },
      overpaymentNeedsWrittenAgreement: true,
      overpaymentNeedsWrittenNotice: true,
      overpaymentOnlyFromLaterPeriod: true,
      keepMinimumWage: true,
    },
    newHire: { source: CO_NEW_HIRE, daysToReport: 20 },
  },
  bonusOvertime: {
    source: {
      name: "29 CFR 778.209 (a bonus is spread back over the workweeks it was earned in)",
      url: "https://www.ecfr.gov/current/title-29/section-778.209",
      checkedOn: CHECKED,
    },
  },
};

const TABLES: RunRules[] = [RUN_RULES_2027];
const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** The rules for a payday. Throws when that payday's year has no table. */
export function runRulesFor(payday: IsoDate): RunRules {
  if (typeof payday !== "string" || !ISO_DATE.test(payday)) {
    throw new Error(`A date like 2027-05-14 is needed. Got: ${String(payday)}`);
  }
  const hit = TABLES.find((t) => t.effectiveFrom <= payday && payday <= t.effectiveTo);
  if (!hit) {
    throw new Error(
      `The pay rules for ${payday.slice(0, 4)} are not in the app yet. They must be added and checked first.`,
    );
  }
  return hit;
}

/** Whether a payday has rules. A planner or a menu asks this first, so a screen gets a plain reason and never an error. */
export const hasRunRules = (payday: IsoDate): boolean => TABLES.some((t) => t.effectiveFrom <= payday && payday <= t.effectiveTo);

export function runRulesYears(): number[] {
  return TABLES.map((t) => t.year).sort((a, b) => a - b);
}
