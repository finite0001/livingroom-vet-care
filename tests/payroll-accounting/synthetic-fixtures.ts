// Synthetic test data only. No real people, pay rates, accounts or agencies' numbers.
import type { Agency, Deduction, EarningLine, Liability, Paystub, TaxCode, TaxDeposit, TaxLine } from "../../supabase/functions/_shared/payroll/contract.ts";
import { AGENCY_OF, EMPLOYEE_TAX_CODES, EMPLOYER_TAX_CODES } from "../../supabase/functions/_shared/payroll/contract.ts";
import type { AccountMapping } from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import { suggestedMapping } from "../../supabase/functions/_shared/payroll/accounting/index.ts";

export const RUN_ID = "5f0c2a9e-1111-4222-8333-abcdef012345"; // Synthetic
export const PAYDAY = "2027-01-15";

interface StubSeed {
  stubId: string;
  staffId: string;
  earnings: EarningLine[];
  deductions?: Deduction[];
  employeeTaxes: [TaxLine["code"], number][];
  employerTaxes: [TaxLine["code"], number][];
  reimbursementCents?: number;
}

export function makeStub(seed: StubSeed, runId = RUN_ID, payday = PAYDAY): Paystub {
  const grossCents = seed.earnings.reduce((sum, line) => sum + line.cents, 0);
  const deductions = seed.deductions ?? [];
  // Every paycheck carries every line, in the contract's order; the ones not seeded are zero.
  const lines = (codes: readonly TaxCode[], seeded: [TaxCode, number][]): TaxLine[] => {
    for (const [code] of seeded) if (!codes.includes(code)) throw new Error(`Fixture error: ${code} is on the wrong side.`);
    return codes.map((code) => ({ code, cents: seeded.find(([c]) => c === code)?.[1] ?? 0, taxableWagesCents: grossCents }));
  };
  const employeeTaxes = lines(EMPLOYEE_TAX_CODES, seed.employeeTaxes);
  const reimbursementCents = seed.reimbursementCents ?? 0;
  return {
    stubId: seed.stubId,
    runId,
    staffId: seed.staffId,
    payday,
    periodStart: "2026-12-27",
    periodEnd: "2027-01-09",
    earnings: seed.earnings,
    grossCents,
    deductions,
    employeeTaxes,
    employerTaxes: lines(EMPLOYER_TAX_CODES, seed.employerTaxes),
    reimbursementCents,
    netCents:
      grossCents -
      employeeTaxes.reduce((sum, line) => sum + line.cents, 0) -
      deductions.reduce((sum, line) => sum + line.cents, 0) +
      reimbursementCents,
    tablesVersion: "SYNTHETIC-2027.1",
    warnings: [],
  };
}

/** Synthetic mixed run: bonus, overtime, reimbursement, pre-tax deductions, garnishment, employer-only taxes. */
export function syntheticRun(): Paystub[] {
  return [
    makeStub({
      stubId: "syn-stub-a",
      staffId: "syn-staff-1",
      earnings: [
        { kind: "REGULAR", hours: 80, cents: 200000 },
        { kind: "OVERTIME_BASE", hours: 5, cents: 12500 },
        { kind: "OVERTIME_PREMIUM_FLSA", hours: 5, cents: 6250 },
        { kind: "BONUS", hours: null, cents: 50000 },
      ],
      deductions: [
        { kind: "RETIREMENT_PRETAX", label: "Synthetic retirement", cents: 10000, lowers: ["FIT", "CO_SIT"] },
        { kind: "GARNISHMENT", label: "Synthetic garnishment", cents: 15000, lowers: [] },
      ],
      employeeTaxes: [["FIT", 30000], ["SS_EE", 16663], ["MED_EE", 3897], ["CO_SIT", 11000], ["CO_FAMLI_EE", 1209]],
      // Unemployment itemised: 4,112 base + 457 support = 4,569.
      employerTaxes: [["SS_ER", 16663], ["MED_ER", 3897], ["FUTA", 1613], ["CO_SUI_BASE", 4112], ["CO_SUI_SUPPORT", 457]],
      reimbursementCents: 4321,
    }),
    makeStub({
      stubId: "syn-stub-b",
      staffId: "syn-staff-2",
      earnings: [{ kind: "SALARY", hours: null, cents: 500000 }],
      deductions: [{ kind: "HEALTH_PRETAX", label: "Synthetic health plan", cents: 20000, lowers: ["FIT", "SS_EE", "MED_EE"] }],
      employeeTaxes: [["FIT", 80000], ["SS_EE", 29760], ["MED_EE", 6960], ["CO_SIT", 20000], ["CO_FAMLI_EE", 2250]],
      employerTaxes: [["SS_ER", 29760], ["MED_ER", 6960], ["CO_SUI_BASE", 8100], ["CO_SUI_SUPPORT", 900]],
    }),
    makeStub({
      stubId: "syn-stub-c",
      staffId: "syn-staff-3",
      earnings: [
        { kind: "REGULAR", hours: 72, cents: 150001 },
        { kind: "PTO", hours: 4, cents: 7999 },
      ],
      employeeTaxes: [["FIT", 12345], ["SS_EE", 9796], ["MED_EE", 2291], ["CO_SIT", 6001], ["CO_FAMLI_EE", 711]],
      employerTaxes: [["SS_ER", 9796], ["MED_ER", 2291], ["FUTA", 948], ["CO_SUI_BASE", 2417], ["CO_SUI_SUPPORT", 269]],
    }),
  ];
}

export const GROUP_OF: Record<string, string> = {
  "syn-staff-1": "TECHNICIANS",
  "syn-staff-2": "VETERINARIANS",
  "syn-staff-3": "FRONT_DESK",
};

/** Synthetic return periods for a January 2027 payday: the quarter, or the year for the yearly federal forms. */
const RETURN_PERIOD_END: Record<Agency, string> = {
  IRS_941: "2027-03-31",
  IRS_940: "2027-12-31",
  IRS_945: "2027-12-31",
  CO_DOR: "2027-03-31",
  CO_UI: "2027-03-31",
  CO_FAMLI: "2027-03-31",
  DENVER_OPT: "2027-03-31",
};

export function liabilitiesOf(stubs: Paystub[]): Liability[] {
  const byAgency = new Map<string, Liability>();
  for (const stub of stubs) {
    for (const line of [...stub.employeeTaxes, ...stub.employerTaxes]) {
      // Paychecks carry every line; a liability lists only what is owed.
      if (line.cents === 0) continue;
      const agency = AGENCY_OF[line.code];
      let liability = byAgency.get(agency);
      if (!liability) {
        liability = { runId: stub.runId, payday: stub.payday, agency, returnPeriodEnd: RETURN_PERIOD_END[agency], lines: [], cents: 0 };
        byAgency.set(agency, liability);
      }
      const existing = liability.lines.find((item) => item.code === line.code);
      if (existing) existing.cents += line.cents;
      else liability.lines.push({ code: line.code, cents: line.cents });
      liability.cents += line.cents;
    }
  }
  return [...byAgency.values()];
}

export function depositFor(liability: Liability, index: number): TaxDeposit {
  return {
    depositId: `syn-deposit-${index}`,
    agency: liability.agency,
    period: "2027-01",
    periodStart: "2027-01-01",
    periodEnd: "2027-01-31",
    dueDate: "2027-02-16",
    settlementDate: "2027-02-12",
    method: "ACH",
    lines: liability.lines.map((line) => ({ ...line })),
    cents: liability.cents,
    confirmationNumber: `27021200000000${index}`, // Synthetic, 15 digits
  };
}

/** The suggested chart with made-up ids, as if linked to an accounting company. */
export function linkedMapping(): AccountMapping {
  const mapping = suggestedMapping("synthetic-linked-1");
  const ids = new Map<string, string>();
  for (const account of Object.values(mapping.accounts)) {
    if (!ids.has(account.name)) ids.set(account.name, String(100 + ids.size));
    account.id = ids.get(account.name)!;
  }
  return mapping;
}
