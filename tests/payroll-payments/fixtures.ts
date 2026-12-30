// Synthetic test data only. Every name, id, routing number and account number
// here is made up. Routing numbers start with 9 (not a real Federal Reserve
// prefix) and still pass the check-digit rule.

import type { Agency, Liability, Paystub, TaxCode, TaxLine } from "../../supabase/functions/_shared/payroll/contract.ts";
import { EMPLOYEE_TAX_CODES, EMPLOYER_TAX_CODES } from "../../supabase/functions/_shared/payroll/contract.ts";
import type {
  AgencyAchConfig,
  AgencySiteConfig,
  BankAccount,
  BankCalendar,
  BuildPaymentBatchInput,
  Confirmed,
  ContractorPaymentInput,
  NachaFileInput,
  NachaOriginator,
  PaymentBatch,
  PayeeHistory,
  StaffPayee,
} from "../../supabase/functions/_shared/payroll/payments/index.ts";
import { buildPaymentBatch } from "../../supabase/functions/_shared/payroll/payments/index.ts";

export const RUN_ID = "synthetic-run-001";
export const TODAY = "2027-01-13"; // Wednesday
export const PAYDAY = "2027-01-15"; // Friday

export const SYNTHETIC_ROUTING_BANK = "999999992";
export const SYNTHETIC_ROUTING_A = "900000003";
export const SYNTHETIC_ROUTING_B = "912345675";
export const SYNTHETIC_ROUTING_AGENCY = "987654320";
export const SYNTHETIC_EIN = "000000001";

export const calendar: BankCalendar = {
  holidays: ["2027-01-01", "2027-01-18"],
  coversFrom: "2027-01-01",
  coversThrough: "2027-12-31",
  source: "Synthetic holiday list for tests",
};

/** The full set of tax lines every paystub carries, all at zero. */
const zeroLines = (codes: readonly TaxCode[]): TaxLine[] => codes.map((code) => ({ code, taxableWagesCents: 0, cents: 0 }));

export function stub(staffId: string, netCents: number, overrides: Partial<Paystub> = {}): Paystub {
  return {
    stubId: `synthetic-stub-${staffId}`,
    runId: RUN_ID,
    staffId,
    payday: PAYDAY,
    periodStart: "2026-12-27",
    periodEnd: "2027-01-09",
    earnings: [],
    grossCents: netCents,
    deductions: [],
    employeeTaxes: zeroLines(EMPLOYEE_TAX_CODES),
    employerTaxes: zeroLines(EMPLOYER_TAX_CODES),
    reimbursementCents: 0,
    netCents,
    tablesVersion: "SYNTHETIC",
    warnings: [],
    ...overrides,
  };
}

export const staff: StaffPayee[] = [
  {
    staffId: "staff-a",
    displayName: "Synthetic Person A",
    method: "ACH",
    destinations: [{ account: { accountId: "acct-a1", last4: "0001", fingerprint: "fp-a1" }, rule: { kind: "REMAINDER" } }],
  },
  {
    staffId: "staff-b",
    displayName: "Synthetic Person B",
    method: "ACH",
    destinations: [
      { account: { accountId: "acct-b1", last4: "0002", fingerprint: "fp-b1" }, rule: { kind: "FIXED", cents: 20000 } },
      { account: { accountId: "acct-b2", last4: "0003", fingerprint: "fp-b2" }, rule: { kind: "REMAINDER" } },
    ],
  },
];

export const accounts: Record<string, BankAccount> = {
  "acct-a1": { routingNumber: SYNTHETIC_ROUTING_A, accountNumber: "9990000001", accountType: "CHECKING", holder: "CONSUMER" },
  "acct-b1": { routingNumber: SYNTHETIC_ROUTING_B, accountNumber: "9990000002", accountType: "SAVINGS", holder: "CONSUMER" },
  "acct-b2": { routingNumber: SYNTHETIC_ROUTING_A, accountNumber: "9990000003", accountType: "CHECKING", holder: "CONSUMER" },
  "acct-c1": { routingNumber: SYNTHETIC_ROUTING_B, accountNumber: "9990000004", accountType: "CHECKING", holder: "BUSINESS" },
};

export const history: PayeeHistory[] = [
  { payeeId: "staff-a", paidAccountFingerprints: ["fp-a1"], recentAmountsCents: [120000, 125000, 123456] },
  { payeeId: "staff-b", paidAccountFingerprints: ["fp-b1", "fp-b2"], recentAmountsCents: [98000, 99000, 98765] },
  { payeeId: "contractor-c", paidAccountFingerprints: ["fp-c1"], recentAmountsCents: [50000, 50000, 50000] },
];

export const originator: NachaOriginator = {
  immediateDestination: SYNTHETIC_ROUTING_BANK,
  immediateDestinationName: "Synthetic Bank",
  immediateOrigin: "1000000001",
  immediateOriginName: "Synthetic Clinic",
  companyName: "Synthetic Clinic",
  companyId: "1000000001",
  companyDiscretionaryData: "",
  odfiRouting: SYNTHETIC_ROUTING_BANK,
  balanced: false,
  offsetAccount: null,
  lineEnding: "LF",
  contractorEntryDescription: "CONTRACTOR",
  referenceCode: "",
};

export function confirmed<T>(value: T, confirmedOn: string | null = "2027-01-04"): Confirmed<T> {
  return { value, source: "Synthetic source for tests", confirmedOn };
}

/** A made-up agency layout in the common TXP shape. Not any real agency's bank details. */
export function agencyAch(agency: Agency = "IRS_941"): AgencyAchConfig {
  return {
    agency,
    routingNumber: confirmed(SYNTHETIC_ROUTING_AGENCY),
    accountNumber: confirmed("99900000"),
    accountType: confirmed("CHECKING"),
    receivingName: confirmed("SYNTHETIC TAX AGENCY"),
    companyEntryDescription: confirmed("TAXPAYMENT"),
    taxTypeCode: confirmed("99905"),
    txpLayout: confirmed({
      fields: [{ kind: "TAXPAYER_ID", key: "EIN" }, { kind: "TAX_TYPE_CODE" }, { kind: "PERIOD_END", format: "YYMM01" }, { kind: "SUBCATEGORIES" }],
      subcategories: [
        { code: "1", taxCodes: ["SS_EE", "SS_ER"] },
        { code: "2", taxCodes: ["MED_EE", "MED_ER", "ADDL_MED"] },
        { code: "3", taxCodes: ["FIT"] },
      ],
      maxSubcategories: 3,
    }),
    identificationKey: confirmed("EIN"),
  };
}

export function agencySite(agency: Agency = "CO_DOR"): AgencySiteConfig {
  return {
    agency,
    siteName: confirmed("Synthetic Tax Portal"),
    siteUrl: confirmed("https://tax-portal.example"),
    taxTypeLabel: confirmed("Synthetic Wage Withholding"),
    periodLabelStyle: confirmed("MONTH"),
    steps: confirmed([
      "Sign in to {site}.",
      "Choose Make a Payment, then {taxType}.",
      "Choose the period {period}.",
      "Enter {amount} and pick {fundingAccount}.",
      "Set the payment date to {date} (due {dueDate}) and submit.",
    ]),
    extraFieldsToRecord: [],
  };
}

export function liability(agency: Agency, lines: Liability["lines"], runId = RUN_ID): Liability {
  // Synthetic: the payday is 2027-01-15, so the quarter ends 2027-03-31 and the year 2027-12-31.
  const returnPeriodEnd = agency === "IRS_940" || agency === "IRS_945" ? "2027-12-31" : "2027-03-31";
  return { runId, payday: PAYDAY, agency, returnPeriodEnd, lines, cents: lines.reduce((a, l) => a + l.cents, 0) };
}

/** A synthetic contractor payment with no backup withholding unless overridden. */
export function contractorPayment(paymentId: string, grossCents: number, overrides: Partial<ContractorPaymentInput> = {}): ContractorPaymentInput {
  return {
    paymentId,
    contractorId: "contractor-c",
    displayName: "Synthetic Contractor C",
    paidOn: PAYDAY,
    grossCents,
    reportableCents: grossCents,
    backupWithholdingCents: 0,
    netCents: grossCents,
    method: "ACH",
    account: { accountId: "acct-c1", last4: "0004", fingerprint: "fp-c1" },
    memo: "",
    ...overrides,
  };
}

export const liability941 = liability("IRS_941", [
  { code: "FIT", cents: 150000 },
  { code: "SS_EE", cents: 62000 },
  { code: "SS_ER", cents: 62000 },
  { code: "MED_EE", cents: 14500 },
  { code: "MED_ER", cents: 14500 },
]);

export function payrollInput(overrides: Partial<BuildPaymentBatchInput> = {}): BuildPaymentBatchInput {
  return {
    runId: RUN_ID,
    stubs: [stub("staff-a", 123456), stub("staff-b", 98765)],
    staff,
    contractorPayments: [],
    taxDeposits: [],
    ...overrides,
  };
}

export function mustBuild(input: BuildPaymentBatchInput): PaymentBatch {
  const result = buildPaymentBatch(input);
  if (!result.ok) throw new Error(`Batch did not build: ${result.problems.map((p) => p.message).join(" | ")}`);
  return result.batch;
}

export function nachaInput(batch: PaymentBatch, overrides: Partial<NachaFileInput> = {}): NachaFileInput {
  return {
    batch,
    risk: {
      approvedBatchHash: batch.hash,
      approvedTotalCents: batch.totals.totalCents,
      today: TODAY,
      calendar,
      history,
      maxOverAverageBasisPoints: 5000,
      minHistoryCount: 3,
      reviews: [],
    },
    originator,
    include: ["NET_PAY", "CONTRACTOR", "TAX"],
    accounts,
    agencies: {},
    taxpayerIds: { EIN: SYNTHETIC_EIN },
    agencyConfirmedOnOrAfter: "2027-01-01",
    sameDay: null,
    fileCreationTime: "0930",
    fileIdModifier: "A",
    ...overrides,
  };
}

export function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}
