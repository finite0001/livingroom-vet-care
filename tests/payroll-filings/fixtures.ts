// Synthetic test data only. No real people, pay rates, tax IDs or bank numbers.
// The tax math here is a simple stand-in for the real tax module.

import type { ContractorPayment, Deduction, EarningLine, Liability, Paystub, TaxCode, TaxLine } from "../../supabase/functions/_shared/payroll/contract.ts";
import { addDays } from "../../supabase/functions/_shared/payroll/schedule/dates.ts";

export const P = "../../supabase/functions/_shared/payroll";

const round = (n: number) => Math.round(n);

export interface StubSpec {
  staffId: string;
  payday: string;
  periodStart?: string;
  periodEnd?: string;
  regularCents: number;
  overtimeBaseCents?: number;
  /** The federal (over 40 hours in the week) overtime premium. */
  overtimePremiumCents?: number;
  /** Overtime premium only Colorado requires (a day over 12 hours). */
  overtimePremiumCoCents?: number;
  retirementCents?: number;
  /** Year-to-date wages before this paycheck, for caps. */
  ytdCents?: number;
  runId?: string;
}

/** Synthetic paystub with simple, consistent tax lines. */
export function makeStub(spec: StubSpec): Paystub {
  const earnings: EarningLine[] = [{ kind: "REGULAR", hours: 80, cents: spec.regularCents }];
  if (spec.overtimeBaseCents) earnings.push({ kind: "OVERTIME_BASE", hours: 4, cents: spec.overtimeBaseCents });
  if (spec.overtimePremiumCents) earnings.push({ kind: "OVERTIME_PREMIUM_FLSA", hours: 4, cents: spec.overtimePremiumCents });
  if (spec.overtimePremiumCoCents) earnings.push({ kind: "OVERTIME_PREMIUM_CO", hours: 2, cents: spec.overtimePremiumCoCents });
  const gross = earnings.reduce((s, e) => s + e.cents, 0);
  const deductions: Deduction[] = spec.retirementCents
    ? [{ kind: "RETIREMENT_PRETAX", label: "Synthetic retirement", cents: spec.retirementCents, lowers: ["FIT", "CO_SIT"] }]
    : [];
  const incomeWages = gross - (spec.retirementCents ?? 0);
  const ytd = spec.ytdCents ?? 0;
  const capped = (cap: number) => Math.max(0, Math.min(gross, cap - ytd));
  const ss = capped(19_230_000);
  const futa = capped(700_000);
  const sui = capped(3_210_000);
  const employeeTaxes: TaxLine[] = [
    { code: "FIT", taxableWagesCents: incomeWages, cents: round(incomeWages * 0.1) },
    { code: "SS_EE", taxableWagesCents: ss, cents: round(ss * 0.062) },
    { code: "MED_EE", taxableWagesCents: gross, cents: round(gross * 0.0145) },
    { code: "ADDL_MED", taxableWagesCents: 0, cents: 0 },
    { code: "CO_SIT", taxableWagesCents: incomeWages, cents: Math.round((incomeWages * 0.04) / 100) * 100 },
    { code: "CO_FAMLI_EE", taxableWagesCents: gross, cents: round(gross * 0.0043) },
    { code: "DEN_OPT_EE", taxableWagesCents: 0, cents: 0 },
  ];
  const employerTaxes: TaxLine[] = [
    { code: "SS_ER", taxableWagesCents: ss, cents: round(ss * 0.062) },
    { code: "MED_ER", taxableWagesCents: gross, cents: round(gross * 0.0145) },
    { code: "FUTA", taxableWagesCents: futa, cents: round(futa * 0.006) },
    // Synthetic rates: base 1.53%, support surcharge 0.17%, no solvency surcharge. Each part is rounded on its own.
    { code: "CO_SUI_BASE", taxableWagesCents: sui, cents: round(sui * 0.0153) },
    { code: "CO_SUI_SUPPORT", taxableWagesCents: sui, cents: round(sui * 0.0017) },
    { code: "CO_SUI_SOLVENCY", taxableWagesCents: sui, cents: 0 },
    // The employer FAMLI share is off (under 10 employees) and Denver tax is off: the lines are still there.
    { code: "CO_FAMLI_ER", taxableWagesCents: gross, cents: 0 },
    { code: "DEN_OPT_ER", taxableWagesCents: 0, cents: 0 },
  ];
  const taxes = employeeTaxes.reduce((s, t) => s + t.cents, 0);
  return {
    stubId: `stub-${spec.staffId}-${spec.payday}`,
    runId: spec.runId ?? `run-${spec.payday}`,
    staffId: spec.staffId,
    payday: spec.payday,
    periodStart: spec.periodStart ?? addDays(spec.payday, -18),
    periodEnd: spec.periodEnd ?? addDays(spec.payday, -5),
    earnings,
    grossCents: gross,
    deductions,
    employeeTaxes,
    employerTaxes,
    reimbursementCents: 0,
    netCents: gross - taxes - (spec.retirementCents ?? 0),
    tablesVersion: "SYNTHETIC",
    warnings: [],
  };
}

/** Biweekly paydays from the first payday through the end of 2027. */
export function paydays2027(first = "2027-05-14"): string[] {
  const out: string[] = [];
  for (let d = first; d <= "2027-12-31"; d = addDays(d, 14)) out.push(d);
  return out;
}

export const SYNTHETIC_STAFF = [
  { staffId: "synthetic-a", regularCents: 320_000, overtimeBaseCents: 12_000, overtimePremiumCents: 6_000 },
  { staffId: "synthetic-b", regularCents: 240_000, retirementCents: 10_000 },
  { staffId: "synthetic-c", regularCents: 180_000 },
  { staffId: "synthetic-d", regularCents: 410_000 },
];

/** A synthetic clinic year: four staff paid every two weeks from May 14, 2027. */
export function syntheticYear(): Paystub[] {
  const stubs: Paystub[] = [];
  const ytd = new Map<string, number>();
  for (const payday of paydays2027()) {
    for (const s of SYNTHETIC_STAFF) {
      const stub = makeStub({ ...s, payday, ytdCents: ytd.get(s.staffId) ?? 0 });
      ytd.set(s.staffId, (ytd.get(s.staffId) ?? 0) + stub.grossCents);
      stubs.push(stub);
    }
  }
  return stubs;
}

/** The last day of the quarter a payday falls in. Worked out here on its own, not with the module under test. */
function quarterEndOf(payday: string): string {
  const q = Math.floor((Number(payday.slice(5, 7)) - 1) / 3);
  return `${payday.slice(0, 4)}-${["03-31", "06-30", "09-30", "12-31"][q]}`;
}

/** One synthetic liability with a single line. The return period is the quarter (the year for Forms 940 and 945). */
export function liability(agency: Liability["agency"], payday: string, cents: number): Liability {
  const codes: Record<Liability["agency"], TaxCode> = {
    IRS_941: "FIT", IRS_940: "FUTA", IRS_945: "BACKUP_WH", CO_DOR: "CO_SIT", CO_UI: "CO_SUI_BASE", CO_FAMLI: "CO_FAMLI_EE", DENVER_OPT: "DEN_OPT_EE",
  };
  const yearly = agency === "IRS_940" || agency === "IRS_945";
  return {
    runId: `run-${payday}`, payday, agency,
    returnPeriodEnd: yearly ? `${payday.slice(0, 4)}-12-31` : quarterEndOf(payday),
    lines: [{ code: codes[agency], cents }], cents,
  };
}

export const MONTHLY_NEW_EMPLOYER = { federalDepositSchedule: "MONTHLY", coloradoWithholdingFrequency: "MONTHLY" } as const;

/** One synthetic contractor payment by bank transfer, nothing withheld unless said. */
export function contractorPayment(contractorId: string, paidOn: string, cents: number, over: Partial<ContractorPayment> = {}): ContractorPayment {
  const backup = over.backupWithholdingCents ?? 0;
  return {
    paymentId: `synthetic-pay-${contractorId}-${paidOn}`,
    contractorId, paidOn,
    grossCents: cents, reportableCents: cents, backupWithholdingCents: backup, netCents: cents - backup,
    method: "ACH",
    account: { accountId: `synthetic-acct-${contractorId}`, last4: "0000", fingerprint: `synthetic-fp-${contractorId}` },
    memo: "Synthetic contractor payment",
    ...over,
  };
}

/** Synthetic identities. The SSNs are made-up numbers in valid form. */
export const SYNTHETIC_PEOPLE = [
  { staffId: "synthetic-a", ssn: "123456789", firstName: "Synthetic", middleName: "A", lastName: "Alpha" },
  { staffId: "synthetic-b", ssn: "234567891", firstName: "Synthetic", lastName: "Bravo" },
  { staffId: "synthetic-c", ssn: "345678912", firstName: "Synthetic", lastName: "Charlie" },
  { staffId: "synthetic-d", ssn: "456789123", firstName: "Synthetic", lastName: "O'Delta-Echo" },
];

export const SYNTHETIC_ADDRESS = { deliveryAddress: "100 Synthetic Street", city: "Sampletown", state: "CO", zip: "80000" };

export const SYNTHETIC_SUBMITTER = {
  ...SYNTHETIC_ADDRESS,
  ein: "123456789",
  userId: "SYNTH001",
  companyName: "Synthetic Clinic LLC",
  contactName: "Synthetic Contact",
  contactPhone: "303-555-0100",
  contactEmail: "payroll@example.com",
};

export const SYNTHETIC_EMPLOYER = {
  ...SYNTHETIC_ADDRESS,
  ein: "123456789",
  name: "Synthetic Clinic LLC",
  contactName: "Synthetic Contact",
  contactPhone: "3035550100",
};
