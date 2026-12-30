// Synthetic test data only. No real person, employer, pay rate, tax id or bank number.
import type { EmployerTaxSettings, PayInput, Paystub, W4Current, YearToDate } from "../../supabase/functions/_shared/payroll/contract.ts";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import type { CalculateOptions } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import type { BankCalendar } from "../../supabase/functions/_shared/payroll/payments/calendar.ts";
import type { ApprovedPaycheck, StaffForRun } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { addYtd, ytdFrom, ZERO_YTD, zeroYtd } from "../../supabase/functions/_shared/payroll/runs/index.ts";

export const TODAY = "2027-06-07"; // a Monday

/** Synthetic bank calendar: one made-up holiday so the tests do not depend on a real list. */
export const CALENDAR: BankCalendar = {
  holidays: ["2027-06-09"],
  coversFrom: "2027-01-01",
  coversThrough: "2028-12-31",
  source: "Synthetic",
};

// Synthetic rate.
const rate = (ratePerMillion: number) => ({ ratePerMillion, effectiveFrom: "2027-01-01" });
export const EMPLOYER: EmployerTaxSettings = {
  payPeriodsPerYear: 26,
  coSuiRates: { base: rate(17000), support: rate(0), solvency: rate(0) },
  famliEmployerSharePaid: false,
  federalDepositSchedule: "MONTHLY",
  coloradoWithholdingFrequency: "QUARTERLY",
  denverOptEnabled: false,
};

export function w4(over: Partial<W4Current> = {}): W4Current {
  return { version: "2020_OR_LATER", filingStatus: "SINGLE_OR_MFS", step2Checkbox: false, step3CreditsCents: 0, step4aOtherIncomeCents: 0, step4bDeductionsCents: 0, step4cExtraCents: 0, exempt: false, signedOn: "2027-01-04", ...over };
}

export function staff(id = "synthetic-staff-1", over: Partial<StaffForRun> = {}): StaffForRun {
  return {
    staffId: id,
    label: `Synthetic Person ${id.slice(-1)}`,
    profile: { staffId: id, w4: w4(), dr0004: null, exemptFrom: [] },
    yearToDate: { ...ZERO_YTD },
    regularDeductions: [],
    ...over,
  };
}

export function payInput(cents: number, over: Partial<PayInput> = {}): PayInput {
  const id = over.staffId ?? "synthetic-staff-1";
  return {
    staffId: id,
    payday: "2027-05-14",
    periodStart: "2027-04-26",
    periodEnd: "2027-05-09",
    earnings: [{ kind: "REGULAR", hours: null, cents }],
    deductions: [],
    reimbursementCents: 0,
    yearToDate: { ...ZERO_YTD },
    profile: { staffId: id, w4: w4(), dr0004: null, exemptFrom: [] },
    employer: EMPLOYER,
    supplemental: null,
    denverOpt: null,
    ...over,
  };
}

export function approve(input: PayInput, stubId: string, runId: string, options: CalculateOptions = {}): ApprovedPaycheck {
  const stub: Paystub = { ...calculatePay(input, options), stubId, runId };
  return { stub, input, options, label: "Synthetic Person 1" };
}

/**
 * A synthetic pay history: one paycheck per gross amount, two weeks apart,
 * each starting from the year-to-date totals the ones before it left.
 */
export function history(grossCents: number[], opts: { trackTaxes?: boolean; startYtd?: YearToDate } = {}): ApprovedPaycheck[] {
  const out: ApprovedPaycheck[] = [];
  // With trackTaxes the year-to-date carries every tax by code (the engine then
  // trues each one up); without it the taxes are "not known" and stay that way.
  let ytd = opts.startYtd ?? (opts.trackTaxes ? zeroYtd() : { ...ZERO_YTD });
  const paydays = ["2027-05-14", "2027-05-28", "2027-06-11", "2027-06-25"];
  grossCents.forEach((cents, i) => {
    const input = payInput(cents, { payday: paydays[i], periodStart: "2027-04-26", periodEnd: "2027-05-09", yearToDate: { ...ytd } });
    const p = approve(input, `synthetic-stub-${i + 1}`, `synthetic-run-${i + 1}`);
    out.push(p);
    ytd = addYtd(ytd, ytdFrom(p.stub));
  });
  return out;
}

export function codes(list: { code: string }[]): string[] {
  return list.map((p) => p.code);
}
