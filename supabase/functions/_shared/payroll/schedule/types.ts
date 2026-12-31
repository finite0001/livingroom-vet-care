// Types owned by the schedule module. Everything shared with other modules
// (agencies, tax codes, deposit and filing tasks, confirmations, the federal
// and Colorado frequencies) lives in the shared contract; only settings that
// nothing but the calendar reads are defined here.

import type { Agency, Cents, EmployerTaxSettings } from "../contract.ts";

export type DenverOptFrequency = "MONTHLY" | "QUARTERLY";

/** One month of Denver head-tax facts, supplied by the caller. */
export interface DenverOptMonth {
  /** "YYYY-MM" */
  month: string;
  /** Employees who earned at least the monthly test amount for work done in Denver. */
  taxableEmployees: number;
  /** True when the business did any work in Denver that month. */
  activeInDenver: boolean;
}

/** Denver detail the calendar needs. Read only when `denverOptEnabled` is true. */
export interface DenverOptSettings {
  frequency: DenverOptFrequency;
  months: DenverOptMonth[];
}

/**
 * Employer settings for the calendar. The two schedules and the Denver
 * switch are the contract's own fields (one source); nothing is assumed.
 * `denverOptEnabled` may be left out here and then counts as off.
 */
export type EmployerDepositSettings =
  & Pick<EmployerTaxSettings, "federalDepositSchedule" | "coloradoWithholdingFrequency">
  & Partial<Pick<EmployerTaxSettings, "denverOptEnabled">>
  & {
    /** Use the under-$2,500 rule to pay Form 941 tax with the return. Off by default. */
    payFederalWithReturnWhenUnderLimit?: boolean;
    /** Form 941 line 12 for the quarter before the first one in the input, if known. */
    priorQuarter941TaxCents?: Cents | null;
    /** Unemployment (FUTA) tax owed but not yet deposited before the first input quarter. */
    futaCarriedInCents?: Cents;
    /**
     * Total tax on Form 945 (line 3) for the second year before each calendar year, by that calendar year:
     * the 2027 entry is the 2025 total, and 0 for a business that filed none. It sets the Form 945 schedule,
     * which is separate from Form 941's. With no entry for a year, its Form 945 deposits are not dated.
     */
    form945LookbackCents?: Partial<Record<number, Cents>>;
    /** Required when `denverOptEnabled` is true. */
    denverOpt?: DenverOptSettings;
    /** Override the days needed to start a payment, per agency. */
    leadBusinessDays?: Partial<Record<Agency, number>>;
  };
