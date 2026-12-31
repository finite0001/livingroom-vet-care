// Shared contract for in-house payroll. Types, a few fixed lists and two
// one-line helpers: no I/O, no clinic facts, no rates. Every module (tax,
// schedule, filings, payments, accounting, evidence, runs) and the database
// layer reads and writes these shapes. Money is integer cents. Rates that
// need more than two decimals of a percent are in millionths. Dates are ISO
// strings (YYYY-MM-DD) in America/Denver. Years are payday years, never
// period years.
//
// CHANGELOG from the first draft. The database stores several of these shapes
// and must be brought in line (validators, readers and the year-to-date view).
//  1. EarningKind: "OVERTIME_PREMIUM" is gone. It is now two kinds,
//     "OVERTIME_PREMIUM_FLSA" and "OVERTIME_PREMIUM_CO". "COMMISSION" is new.
//  2. TaxCode: "CO_SUI" is gone. Colorado unemployment is always three lines,
//     "CO_SUI_BASE", "CO_SUI_SUPPORT", "CO_SUI_SOLVENCY" (agency CO_UI). There
//     is no total line; use coSuiCents(). New: "DEN_OPT_EE", "DEN_OPT_ER"
//     (agency DENVER_OPT) and "BACKUP_WH" (agency IRS_945).
//  3. Agency: new "IRS_945" and "DENVER_OPT".
//  4. W4Current and W4Legacy: new key `signedOn`.
//  5. Dr0004: new keys `formYear`, `line2Blank`, `taxCreditAllowanceCents`;
//     `annualAllowanceCents` may be null (only when line2Blank is true).
//  6. YearToDate: new keys `supplementalWagesCents` and `taxCents`.
//  7. Deduction: new optional key `payeeRef`.
//  8. EmployerTaxSettings: `coSuiRateBasisPoints` is gone. New keys
//     `coSuiRates`, `federalDepositSchedule`, `coloradoWithholdingFrequency`,
//     `denverOptEnabled`.
//  9. PayInput: new keys `supplemental` and `denverOpt` (both may be null).
// 10. PayResult / Paystub: same top-level keys. `employeeTaxes` now always
//     has 7 lines (DEN_OPT_EE added) and `employerTaxes` 8 lines (three
//     CO_SUI_* lines in place of CO_SUI, DEN_OPT_ER added).
// 11. Liability: new key `returnPeriodEnd`.
// 12. New shared records: BankAccountRef, StaffPayrollInfo, RetirementPlanType,
//     PayRunRef, ContractorPayment, InternationalTransfer, TaxDeposit,
//     PaymentConfirmation, DepositTask, FilingConfirmation, FilingTask,
//     NetPayDebit, Remittance, and the supporting CoSuiRate(s),
//     PriorRegularPay, SupplementalWithholding, DenverOptInput, TaxAmount.
// 13. EarningLine: new optional key `rateCents`, the hourly rate shown on the
//     paystub. One line per kind AND rate: two rates are never added together.

export type Cents = number;
export type IsoDate = string;

// --- Earnings ---------------------------------------------------------------

export type EarningKind =
  | "REGULAR"
  | "OVERTIME_BASE" // the straight-time part of overtime hours
  /**
   * The extra half for overtime the federal Fair Labor Standards Act requires
   * (hours over 40 in the workweek). Only this kind counts toward Form W-2
   * box 12 code TT.
   */
  | "OVERTIME_PREMIUM_FLSA"
  /**
   * The extra half for overtime only Colorado requires (for example hours
   * over 12 in a day that do not also put the week over 40).
   */
  | "OVERTIME_PREMIUM_CO"
  | "SALARY"
  | "SICK"
  | "PTO"
  | "HOLIDAY"
  | "BONUS"
  | "COMMISSION"
  | "ADJUSTMENT";

export const EARNING_KINDS: readonly EarningKind[] = [
  "REGULAR",
  "OVERTIME_BASE",
  "OVERTIME_PREMIUM_FLSA",
  "OVERTIME_PREMIUM_CO",
  "SALARY",
  "SICK",
  "PTO",
  "HOLIDAY",
  "BONUS",
  "COMMISSION",
  "ADJUSTMENT",
];

/** Both overtime premium kinds, for reports that want the whole premium. */
export const OVERTIME_PREMIUM_KINDS: readonly EarningKind[] = ["OVERTIME_PREMIUM_FLSA", "OVERTIME_PREMIUM_CO"];

export interface EarningLine {
  kind: EarningKind;
  hours: number | null;
  cents: Cents;
  /**
   * What one hour on this line pays, in whole cents, for the paystub. An
   * overtime premium line carries the extra half only. Left out when there is
   * no hourly rate, or it is not a whole number of cents. Never negative, also
   * on a reversal. For reading only: `cents` is the pay, and nothing multiplies
   * this out again.
   */
  rateCents?: Cents;
}

// --- Tax codes and agencies -------------------------------------------------

export type TaxCode =
  | "FIT" // federal income tax withheld
  | "SS_EE"
  | "SS_ER"
  | "MED_EE"
  | "MED_ER"
  | "ADDL_MED" // Additional Medicare Tax, employee only
  | "FUTA"
  | "CO_SIT" // Colorado wage withholding
  | "CO_SUI_BASE" // Colorado unemployment premium, employer: base rate
  | "CO_SUI_SUPPORT" // ... support surcharge
  | "CO_SUI_SOLVENCY" // ... solvency surcharge
  | "CO_FAMLI_EE"
  | "CO_FAMLI_ER"
  | "DEN_OPT_EE" // Denver occupational privilege tax withheld from the employee
  | "DEN_OPT_ER" // Denver business occupational privilege tax
  | "BACKUP_WH"; // backup withholding on contractor payments (Form 945); never on a paystub

export type Agency = "IRS_941" | "IRS_940" | "IRS_945" | "CO_DOR" | "CO_UI" | "CO_FAMLI" | "DENVER_OPT";

export const AGENCY_OF: Record<TaxCode, Agency> = {
  FIT: "IRS_941",
  SS_EE: "IRS_941",
  SS_ER: "IRS_941",
  MED_EE: "IRS_941",
  MED_ER: "IRS_941",
  ADDL_MED: "IRS_941",
  FUTA: "IRS_940",
  CO_SIT: "CO_DOR",
  CO_SUI_BASE: "CO_UI",
  CO_SUI_SUPPORT: "CO_UI",
  CO_SUI_SOLVENCY: "CO_UI",
  CO_FAMLI_EE: "CO_FAMLI",
  CO_FAMLI_ER: "CO_FAMLI",
  DEN_OPT_EE: "DENVER_OPT",
  DEN_OPT_ER: "DENVER_OPT",
  BACKUP_WH: "IRS_945",
};

export const AGENCIES: readonly Agency[] = ["IRS_941", "IRS_940", "IRS_945", "CO_DOR", "CO_UI", "CO_FAMLI", "DENVER_OPT"];

/** Every code, in a fixed order. */
export const TAX_CODES: readonly TaxCode[] = [
  "FIT",
  "SS_EE",
  "SS_ER",
  "MED_EE",
  "MED_ER",
  "ADDL_MED",
  "FUTA",
  "CO_SIT",
  "CO_SUI_BASE",
  "CO_SUI_SUPPORT",
  "CO_SUI_SOLVENCY",
  "CO_FAMLI_EE",
  "CO_FAMLI_ER",
  "DEN_OPT_EE",
  "DEN_OPT_ER",
  "BACKUP_WH",
];

/** The codes in `PayResult.employeeTaxes`, in order. Every one is taken out of net pay. */
export const EMPLOYEE_TAX_CODES: readonly TaxCode[] = ["FIT", "SS_EE", "MED_EE", "ADDL_MED", "CO_SIT", "CO_FAMLI_EE", "DEN_OPT_EE"];

/** The codes in `PayResult.employerTaxes`, in order. Each is an employer cost. */
export const EMPLOYER_TAX_CODES: readonly TaxCode[] = [
  "SS_ER",
  "MED_ER",
  "FUTA",
  "CO_SUI_BASE",
  "CO_SUI_SUPPORT",
  "CO_SUI_SOLVENCY",
  "CO_FAMLI_ER",
  "DEN_OPT_ER",
];

/** The three parts of the Colorado unemployment premium. There is no total code. */
export const CO_SUI_CODES: readonly TaxCode[] = ["CO_SUI_BASE", "CO_SUI_SUPPORT", "CO_SUI_SOLVENCY"];

/** The whole Colorado unemployment premium in a list of lines: the three parts added up. */
export function coSuiCents(lines: readonly { code: TaxCode; cents: Cents }[]): Cents {
  let sum = 0;
  for (const l of lines) if (CO_SUI_CODES.includes(l.code)) sum += l.cents;
  return sum;
}

/**
 * Colorado unemployment taxable wages in a list of tax lines. The three
 * parts are figured on the same wages, so this is the base line's wages
 * (never the three added together).
 */
export function coSuiTaxableWagesCents(lines: readonly TaxLine[]): Cents {
  let sum = 0;
  for (const l of lines) if (l.code === "CO_SUI_BASE") sum += l.taxableWagesCents;
  return sum;
}

/** One amount for one tax code. */
export interface TaxAmount {
  code: TaxCode;
  cents: Cents;
}

// --- Employee tax forms -----------------------------------------------------

export type FilingStatus = "SINGLE_OR_MFS" | "MARRIED_JOINT" | "HEAD_OF_HOUSEHOLD";

/** Form W-4, 2020 or later. */
export interface W4Current {
  version: "2020_OR_LATER";
  filingStatus: FilingStatus;
  step2Checkbox: boolean;
  step3CreditsCents: Cents; // annual
  step4aOtherIncomeCents: Cents; // annual
  step4bDeductionsCents: Cents; // annual
  step4cExtraCents: Cents; // per pay period
  exempt: boolean;
  /** The date the form was signed or received. An exempt W-4 lapses each year. */
  signedOn: IsoDate;
}

/** Form W-4 from 2019 or earlier. */
export interface W4Legacy {
  version: "2019_OR_EARLIER";
  maritalStatus: "SINGLE" | "MARRIED";
  allowances: number;
  extraCents: Cents; // per pay period
  exempt: boolean;
  /** The date the form was signed or received. */
  signedOn: IsoDate;
}

/**
 * Colorado form DR 0004, exactly as the database stores it. Null on the
 * profile when the employee gave none.
 */
export interface Dr0004 {
  /** The year printed on the form the employee filled in. */
  formYear: number;
  /**
   * Line 2, annual withholding allowance. Null only when line 2 was left
   * blank; a typed zero is a real zero.
   */
  annualAllowanceCents: Cents | null;
  /**
   * True when line 2 was left blank. Always check this before using
   * `annualAllowanceCents`: when true, the allowance comes from the W-4
   * filing status instead.
   */
  line2Blank: boolean;
  /** Line 3 on the 2027 form, annual tax credit allowance. 0 when none. */
  taxCreditAllowanceCents: Cents;
  extraCents: Cents; // per pay period
}

export interface EmployeeTaxProfile {
  staffId: string;
  w4: W4Current | W4Legacy;
  dr0004: Dr0004 | null;
  exemptFrom: TaxCode[]; // rare statutory exemptions; empty for most people
}

/** Which box 12 code and which plan rules a pre-tax retirement deduction falls under. */
export type RetirementPlanType = "401K" | "403B" | "SIMPLE_IRA";

/** Payroll facts about a staff member that are not tax forms. All configuration. */
export interface StaffPayrollInfo {
  staffId: string;
  /** The wage account group this person's pay posts to, for example "DOCTORS". */
  staffGroup: string;
  /** Workers' compensation job class code from the insurance policy. Null until set. */
  workersCompClass: string | null;
  /** The plan their RETIREMENT_PRETAX deductions go to. Null when they have none. */
  retirementPlanType: RetirementPlanType | null;
}

// --- Year to date -----------------------------------------------------------

/** Wages already paid and taxes already figured this payday year, before this paycheck. */
export interface YearToDate {
  grossCents: Cents;
  socialSecurityWagesCents: Cents;
  medicareWagesCents: Cents;
  futaWagesCents: Cents;
  coSuiWagesCents: Cents;
  coFamliWagesCents: Cents;
  /**
   * Supplemental wages (BONUS and COMMISSION lines) already paid, for the
   * rule on supplemental wages over $1,000,000 in a year. Null when not
   * known; the engine then checks this paycheck alone and warns.
   */
  supplementalWagesCents: Cents | null;
  /**
   * Tax already withheld (employee codes) or accrued (employer codes), by
   * code. A code left out means "not known"; that tax is then rounded on
   * this paycheck alone and the engine warns. Give every code to keep the
   * year's totals exact.
   */
  taxCents: Partial<Record<TaxCode, Cents>>;
}

// --- Deductions -------------------------------------------------------------

export type DeductionKind = "RETIREMENT_PRETAX" | "HEALTH_PRETAX" | "GARNISHMENT" | "OTHER_POSTTAX";

export interface Deduction {
  kind: DeductionKind;
  label: string;
  cents: Cents;
  /** Tax codes whose taxable wages this deduction lowers. Empty for after-tax. */
  lowers: TaxCode[];
  /**
   * Who the money is sent on to (a reference to a stored payee, never a name
   * or account number). Used for garnishments; leave out otherwise.
   */
  payeeRef?: string;
  /**
   * Garnishments only: the most the order allows, as a share of disposable earnings in hundredths of a
   * percent (25% is 2500). Copied from the order; there is no default. Read by the tax engine and never
   * kept on the paystub.
   */
  maxDisposableBasisPoints?: number | null;
  /**
   * Garnishments only: true when a person read the order and it states no percentage limit. A garnishment needs
   * this or the percentage, never both. With neither, the paycheck is refused. Never kept on the paystub.
   */
  noPercentageLimit?: boolean;
}

// --- Employer settings ------------------------------------------------------

/**
 * One part of the Colorado employer unemployment rate, copied from the
 * state's rate notice. In millionths: 1.53% is 15300 and 1.525% is 15250.
 */
export interface CoSuiRate {
  ratePerMillion: number;
  /** First payday this rate applies to. */
  effectiveFrom: IsoDate;
  /**
   * Last payday this rate applies to. When left out, the rate covers only
   * the calendar year of `effectiveFrom`, because Colorado sets rates one
   * calendar year at a time. A payday outside the period is refused.
   */
  effectiveTo?: IsoDate;
}

/** The three rates on a Colorado unemployment rate notice. None has a default. */
export interface CoSuiRates {
  base: CoSuiRate;
  support: CoSuiRate;
  solvency: CoSuiRate;
}

export type FederalDepositSchedule = "MONTHLY" | "SEMIWEEKLY";
export type ColoradoWithholdingFrequency = "QUARTERLY" | "MONTHLY" | "WEEKLY";

export interface EmployerTaxSettings {
  payPeriodsPerYear: number;
  /** Assigned by the state; never defaulted. */
  coSuiRates: CoSuiRates;
  famliEmployerSharePaid: boolean; // false while under 10 employees
  /** From the IRS lookback rule, or the employer's existing status. */
  federalDepositSchedule: FederalDepositSchedule;
  /** Assigned by the Colorado Department of Revenue. */
  coloradoWithholdingFrequency: ColoradoWithholdingFrequency;
  /** True only when staff work inside the City and County of Denver. */
  denverOptEnabled: boolean;
}

// --- One paycheck: input ----------------------------------------------------

/**
 * The regular paycheck a stand-alone bonus is combined with (Publication 15
 * section 7, method 1b): the regular wages paid for the current or the
 * preceding payroll period, and the federal income tax withheld from them.
 * If other bonuses were already paid in the same payroll period, give
 * their total and the federal income tax withheld from them too.
 */
export interface PriorRegularPay {
  fitTaxableWagesCents: Cents;
  fitWithheldCents: Cents;
  earlierSupplementalWagesCents?: Cents;
  earlierSupplementalFitWithheldCents?: Cents;
}

/**
 * How to withhold federal income tax on supplemental wages (BONUS and
 * COMMISSION lines).
 * - "AGGREGATE": method 1b. With regular wages on the same check, the total
 *   is taxed as one payment and `aggregateWith` must be left out. On a check
 *   with no regular wages, `aggregateWith` is required.
 * - "FLAT_RATE": method 1a, a flat percentage. Allowed only when
 *   `incomeTaxWithheldFromRegularWages` is true: federal income tax was
 *   withheld from this employee's regular wages this calendar year or last.
 */
export interface SupplementalWithholding {
  method: "AGGREGATE" | "FLAT_RATE";
  aggregateWith?: PriorRegularPay;
  incomeTaxWithheldFromRegularWages?: boolean;
}

/**
 * City and County of Denver occupational privilege tax figures for one
 * paycheck. Read only when `employer.denverOptEnabled` is true. The caller
 * works out which pay was for work done inside Denver and which calendar
 * month it belongs to.
 */
export interface DenverOptInput {
  /** Pay in this paycheck for work done in Denver. */
  denverEarningsThisPaycheckCents: Cents;
  /** Denver pay already paid for the same calendar month. */
  denverEarningsEarlierThisMonthCents: Cents;
  /** True when this month's employee tax was already taken on an earlier paycheck. */
  alreadyTakenThisMonth: boolean;
  /**
   * True when the employee gave Denver form TD269: another employer already
   * withholds the employee tax. Nothing is then taken from the employee, but
   * the employer amount is still due. Requires `employerAlreadyPaidThisMonth`.
   */
  employeeCoveredByOtherEmployer?: boolean;
  /**
   * True when this month's employer amount was already recorded for this
   * employee. When left out it follows `alreadyTakenThisMonth`.
   */
  employerAlreadyPaidThisMonth?: boolean;
}

/** Everything the tax engine takes for one paycheck. Stored with corrections. */
export interface PayInput {
  staffId: string;
  payday: IsoDate;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  earnings: EarningLine[];
  deductions: Deduction[];
  reimbursementCents: Cents; // not wages; added to net pay
  yearToDate: YearToDate;
  profile: EmployeeTaxProfile;
  employer: EmployerTaxSettings;
  /**
   * The method for supplemental wages. Null lets the engine use the only
   * method that needs no choice (supplemental wages paid with regular wages
   * are taxed together); a check with supplemental wages alone is refused
   * until a method is chosen.
   */
  supplemental: SupplementalWithholding | null;
  /** Required when `employer.denverOptEnabled` is true; ignored otherwise. */
  denverOpt: DenverOptInput | null;
}

// --- One paycheck: result ---------------------------------------------------

/**
 * One tax on one paycheck.
 *
 * `taxableWagesCents` is always present, for every code, on every paycheck,
 * including when `cents` is zero:
 * - A tax that is switched off or not due (Denver tax when not enabled, the
 *   FAMLI employer share when not paid, a zero rate) still has its line.
 * - An employee whose W-4 claims exempt still has the FIT line with their
 *   full federal taxable wages (Form W-2 box 1 needs them), and the same for
 *   CO_SIT.
 * - A code listed in `profile.exemptFrom`: FIT and CO_SIT keep the wages
 *   (they are still reported as wages); every other code carries zero wages,
 *   because wages that are not subject to a payroll tax are not its taxable
 *   wages on any return.
 * Readers never need a fallback for a missing line.
 */
export interface TaxLine {
  code: TaxCode;
  taxableWagesCents: Cents;
  cents: Cents;
}

export interface PayResult {
  staffId: string;
  payday: IsoDate;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  earnings: EarningLine[];
  grossCents: Cents;
  deductions: Deduction[];
  /** One line for each of EMPLOYEE_TAX_CODES, in that order. Nothing else is withheld. */
  employeeTaxes: TaxLine[];
  /** One line for each of EMPLOYER_TAX_CODES, in that order. */
  employerTaxes: TaxLine[];
  reimbursementCents: Cents;
  /**
   * gross - every line in employeeTaxes - deductions + reimbursements.
   * There are no side lists: this formula always holds.
   */
  netCents: Cents;
  /** Identifies the rate tables used, for example "US-2027.1/CO-2027.1". */
  tablesVersion: string;
  warnings: string[];
}

/** One approved paycheck. Immutable once written. */
export interface Paystub extends PayResult {
  stubId: string;
  runId: string;
}

/** A pay run as people refer to it. */
export interface PayRunRef {
  runId: string;
  /**
   * Counts approved runs from 1 in the order the database approved them.
   * Shown to people (for example "Run 42") in place of the run id.
   */
  sequence: number;
  payday: IsoDate;
}

/** What is owed to one agency because of one pay run. */
export interface Liability {
  runId: string;
  payday: IsoDate;
  agency: Agency;
  /**
   * Last day of the return (filing) period this amount is reported in, by
   * payday: for example the quarter for Form 941 and the year for Form 940.
   * The schedule module works it out from the agency and the employer's
   * filing frequencies. Not the deposit due date.
   */
  returnPeriodEnd: IsoDate;
  lines: TaxAmount[];
  cents: Cents;
}

// --- Bank accounts and contractors ------------------------------------------

/** A stored bank account, by reference. Never the full account or routing number. */
export interface BankAccountRef {
  accountId: string;
  /** Last four digits only. */
  last4: string;
  /**
   * Opaque value that changes whenever the stored routing or account number
   * changes (for example a keyed hash made by the database layer).
   */
  fingerprint: string;
}

export type ContractorPaymentMethod = "ACH" | "CHECK" | "CARD_OR_PAYMENT_APP" | "INTERNATIONAL_TRANSFER";

/** One payment to a contractor. No names or taxpayer numbers. */
export interface ContractorPayment {
  /** The caller's id for this one payment (for example the approved bill id). */
  paymentId: string;
  contractorId: string;
  /** The payday. It alone decides the tax year, whenever the money was sent or handed over. */
  paidOn: IsoDate;
  /** Everything billed on this payment, reimbursements included. */
  grossCents: Cents;
  /** The part that counts as payment for services (Form 1099-NEC box 1). */
  reportableCents: Cents;
  /** Backup withholding taken (code BACKUP_WH, Form 945). 0 when none. */
  backupWithholdingCents: Cents;
  /** grossCents - backupWithholdingCents: what the contractor receives. */
  netCents: Cents;
  /**
   * CARD_OR_PAYMENT_APP payments are reported by the card company, not on
   * Form 1099-NEC. INTERNATIONAL_TRANSFER payments never go in a domestic
   * bank file.
   */
  method: ContractorPaymentMethod;
  /** The destination for ACH. Null for every other method. */
  account: BankAccountRef | null;
  memo: string;
}

/**
 * An instruction for a person to send money abroad through the clinic's
 * transfer service. Never part of a domestic bank file.
 */
export interface InternationalTransfer {
  paymentId: string;
  contractorId: string;
  payeeName: string;
  /** In the smallest unit of `currency`. */
  amountMinorUnits: number;
  /** Three-letter code such as USD. */
  currency: string;
  feePayer: "CLINIC" | "CONTRACTOR" | "SHARED";
  service: string;
  sendOn: IsoDate;
  memo: string;
}

// --- Deposits, filings and bank records -------------------------------------

export type TaxPaymentMethod = "ACH" | "AGENCY_SITE" | "CHECK";

/** One payment made to one agency. One bank line. */
export interface TaxDeposit {
  depositId: string;
  agency: Agency;
  /** The liability period this pays, as a label: "2027-01" or "2027-Q1". */
  period: string;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  dueDate: IsoDate;
  /** The date the bank shows the money leaving. */
  settlementDate: IsoDate;
  method: TaxPaymentMethod;
  lines: TaxAmount[];
  cents: Cents;
  /** The agency's confirmation number. Null until it is known. */
  confirmationNumber: string | null;
}

/** Proof that a deposit task was paid. */
export interface PaymentConfirmation {
  taskId: string;
  paidOn: IsoDate;
  cents: Cents;
  confirmationNumber: string;
}

export type DepositRule =
  | "MONTHLY"
  | "SEMIWEEKLY"
  | "NEXT_DAY" // $100,000 rule
  | "PAY_WITH_RETURN" // under-$2,500 rule, or small FUTA balance at year end
  | "QUARTERLY"
  | "WEEKLY";

export type DepositTaskStatus =
  | "PAID"
  | "OVERDUE" // past the due date and not fully paid
  | "AT_RISK" // past the start-by date but not yet due
  | "START_NOW" // today is the last day to start the payment
  | "UPCOMING";

/** One payment to make: what, how much, to whom, by when. */
export interface DepositTask {
  taskId: string;
  agency: Agency;
  rule: DepositRule;
  amountCents: Cents;
  lines: TaxAmount[];
  periodStart: IsoDate;
  periodEnd: IsoDate;
  periodLabel: string;
  dueDate: IsoDate;
  /** Latest date to start the payment so it settles on time. */
  startBy: IsoDate;
  payTo: string;
  how: string;
  /** False while the period is still open and more paydays may add to it. */
  amountFinal: boolean;
  paidCents: Cents;
  remainingCents: Cents;
  confirmations: PaymentConfirmation[];
  status: DepositTaskStatus;
  /** What to do, how much, to whom, by when. */
  instruction: string;
  notes: string[];
}

export interface FilingConfirmation {
  taskId: string;
  filedOn: IsoDate;
  confirmationNumber: string;
}

export type FilingTaskStatus = "FILED" | "OVERDUE" | "DUE_SOON" | "UPCOMING";

/** One return or report to send. */
export interface FilingTask {
  taskId: string;
  form: string;
  sendTo: string;
  periodLabel: string;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  dueDate: IsoDate;
  /** Later date allowed only when a stated condition is met. Null when none. */
  extendedDueDate: IsoDate | null;
  extendedDueCondition: string | null;
  where: string;
  status: FilingTaskStatus;
  filedOn: IsoDate | null;
  confirmationNumber: string | null;
  instruction: string;
  notes: string[];
}

/** One bank debit that pays net pay, for the whole run or for one paycheck. */
export interface NetPayDebit {
  bankDebitId: string;
  runId: string;
  date: IsoDate;
  cents: Cents;
  /** An internal reference only, never a bank number. */
  reference: string | null;
}

/** Money sent on to a third party: a garnishment or a withheld deduction. */
export interface Remittance {
  remittanceId: string;
  deductionKind: DeductionKind;
  /** The stored payee it went to (see Deduction.payeeRef). Null when not tracked. */
  payeeRef: string | null;
  date: IsoDate;
  cents: Cents;
  /** An internal reference only, never a bank number. */
  reference: string | null;
}
