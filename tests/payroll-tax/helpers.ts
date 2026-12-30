// Synthetic test data only. No real person, employer, rate notice or pay rate.
import type {
  CoSuiRates,
  DenverOptInput,
  Dr0004,
  PayInput,
  PayResult,
  SupplementalWithholding,
  TaxLine,
  W4Current,
} from "../../supabase/functions/_shared/payroll/contract.ts";
import { coSuiCents } from "../../supabase/functions/_shared/payroll/contract.ts";

export function w4(over: Partial<W4Current> = {}): W4Current {
  return {
    version: "2020_OR_LATER",
    filingStatus: "SINGLE_OR_MFS",
    step2Checkbox: false,
    step3CreditsCents: 0,
    step4aOtherIncomeCents: 0,
    step4bDeductionsCents: 0,
    step4cExtraCents: 0,
    exempt: false,
    signedOn: "2027-01-04",
    ...over,
  };
}

/** A 2027 DR 0004 with line 2 filled in as zero unless overridden. */
export function dr(over: Partial<Dr0004> = {}): Dr0004 {
  return { formYear: 2027, annualAllowanceCents: 0, line2Blank: false, taxCreditAllowanceCents: 0, extraCents: 0, ...over };
}

/** Synthetic unemployment rates in millionths, all starting on the same day. */
export function suiRates(base: number, support = 0, solvency = 0, from = "2027-01-01"): CoSuiRates {
  return {
    base: { ratePerMillion: base, effectiveFrom: from },
    support: { ratePerMillion: support, effectiveFrom: from },
    solvency: { ratePerMillion: solvency, effectiveFrom: from },
  };
}

/** Synthetic biweekly paycheck. `cents` is one REGULAR line. */
export function pay(cents: number, over: Partial<PayInput> = {}): PayInput {
  return {
    staffId: "synthetic-staff-1",
    payday: "2027-05-14",
    periodStart: "2027-04-26",
    periodEnd: "2027-05-09",
    earnings: [{ kind: "REGULAR", hours: null, cents }],
    deductions: [],
    reimbursementCents: 0,
    yearToDate: {
      grossCents: 0,
      socialSecurityWagesCents: 0,
      medicareWagesCents: 0,
      futaWagesCents: 0,
      coSuiWagesCents: 0,
      coFamliWagesCents: 0,
      supplementalWagesCents: null,
      // No year-to-date tax: each percentage tax is rounded on the paycheck alone.
      taxCents: {},
    },
    profile: { staffId: "synthetic-staff-1", w4: w4(), dr0004: null, exemptFrom: [] },
    // Synthetic rate: 1.70% in all, the state's published 2027 rate for a new employer, all on the base line.
    employer: {
      payPeriodsPerYear: 26,
      coSuiRates: suiRates(17000),
      famliEmployerSharePaid: false,
      federalDepositSchedule: "MONTHLY",
      coloradoWithholdingFrequency: "QUARTERLY",
      denverOptEnabled: false,
    },
    supplemental: null,
    denverOpt: null,
    ...over,
  };
}

/** Sets the choices that are stored with the paycheck. */
export function choose(
  p: PayInput,
  c: { supplemental?: SupplementalWithholding; yearToDateSupplementalWagesCents?: number },
): PayInput {
  if (c.supplemental !== undefined) p.supplemental = c.supplemental;
  if (c.yearToDateSupplementalWagesCents !== undefined) p.yearToDate.supplementalWagesCents = c.yearToDateSupplementalWagesCents;
  return p;
}

/** Switches Denver tax on for the employer and gives the paycheck's Denver figures. */
export function denver(p: PayInput, d: DenverOptInput): PayInput {
  p.employer.denverOptEnabled = true;
  p.denverOpt = d;
  return p;
}

export function tax(r: PayResult, code: string): TaxLine {
  const l = [...r.employeeTaxes, ...r.employerTaxes].find((x) => x.code === code);
  if (!l) throw new Error(`no line ${code}`);
  return l;
}

/** The whole Colorado unemployment premium: the three lines added up. */
export function sui(r: PayResult): number {
  return coSuiCents(r.employerTaxes);
}

export function hasWarning(r: PayResult, re: RegExp): boolean {
  return r.warnings.some((w) => re.test(w));
}
