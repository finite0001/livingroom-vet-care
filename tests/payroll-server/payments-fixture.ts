// Synthetic payment and filing records, built from a run calculated by the real handler.
import type { Liability, Paystub } from "../../supabase/functions/_shared/payroll/contract.ts";
import type { BuildPaymentBatchInput } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import { buildPaymentBatch } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import { createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";
import { ACCOUNT_A, ACCOUNT_B, ACCOUNT_ID_A, ACCOUNT_ID_B, calcInputs, EMPLOYER, fingerprintOf, PAYDAY, post, REQUEST, RUN, send, STAFF_A, STAFF_B, storedBank, storedSsn, SSN_A, SSN_B, world } from "./helpers.ts";
import type { Rpc } from "./helpers.ts";

export async function calculated(): Promise<{ stubs: Paystub[]; liabilities: Liability[] }> {
  const w = world({ handlers: { payroll_calc_inputs: () => calcInputs(), payroll_stubs_write: (a) => ({ run_id: a.p_run, stubs: (a.p_stubs as unknown[]).length, sha256: "b".repeat(64) }) } });
  const answer = await send(createCalculateHandler(w.deps), post({ runId: RUN, mode: "CALCULATE" }));
  if (answer.status !== 200) throw new Error(answer.text);
  const args = w.db.calls.find((c) => c.name === "payroll_stubs_write")!.args;
  return { stubs: args.p_stubs as Paystub[], liabilities: args.p_liabilities as Liability[] };
}

/** `taken_back` when no pay was taken back. */
export const NOBODY = { staffIds: [], paymentIds: [], afterApproval: { staffIds: [], paymentIds: [] } };

/** `method` is how person B is paid; person A is always paid by bank transfer. The federal deposit is paid on the agency's site. */
export async function paymentInputs(over: Record<string, unknown> = {}, method: "ACH" | "CHECK" = "ACH") {
  const { stubs, liabilities } = await calculated();
  const account = async (accountId: string, last4: string, number: string) => ({ accountId, last4, fingerprint: await fingerprintOf(number) });
  const a = await account(ACCOUNT_ID_A, "0001", ACCOUNT_A);
  const b = await account(ACCOUNT_ID_B, "0002", ACCOUNT_B);
  const pays = {
    runId: RUN, stubs, contractorPayments: [], staffCorrections: [], reissues: [], internationalTransfers: [],
    staff: [
      { staffId: STAFF_A, displayName: "Synthetic Person A", method: "ACH", destinations: [{ account: a, rule: { kind: "REMAINDER" } }] },
      { staffId: STAFF_B, displayName: "Synthetic Person B", method, destinations: method === "ACH" ? [{ account: b, rule: { kind: "REMAINDER" } }] : [] },
    ],
    taxDeposits: [{
      depositId: "deposit-1", agency: "IRS_941", taxPeriodEnd: "2027-06-30", dueDate: "2027-06-15", effectiveDate: "2027-06-14", method: "AGENCY_SITE",
      liabilities: liabilities.filter((l) => l.agency === "IRS_941"),
    }],
  };
  const built = buildPaymentBatch(pays as unknown as BuildPaymentBatchInput);
  if (!built.ok) throw new Error(built.problems.map((p) => p.message).join(" "));
  const nets = Object.fromEntries(stubs.map((s) => [s.staffId, s.netCents]));
  const confirmed = <T>(value: T) => ({ value, source: "Synthetic source", confirmedOn: "2027-05-01" });
  const detail = { accountType: "CHECKING", holder: "CONSUMER", confirmedAt: "2027-01-05T00:00:00Z", holdUntil: "2027-01-08T07:00:00+00:00" };
  const history = (id: string, print: string, net: number) => ({ payeeId: id, paidAccountFingerprints: [print], recentAmountsCents: [net, net, net] });
  const tax = built.batch.items.find((i) => i.purpose === "TAX")!;
  const inputs = {
    ...pays, kind: "REGULAR", payday: PAYDAY, approved: true, written: true, payment_started: false, sending_again: false, taken_back: NOBODY, approvalNeeded: false, approval: { batchHash: built.batch.hash, totalCents: built.batch.totals.totalCents },
    accounts: [{ ...a, ...detail, ownerId: STAFF_A, ownerName: "Synthetic Person A" }, { ...b, ...detail, ownerId: STAFF_B, ownerName: "Synthetic Person B" }],
    history: [history(STAFF_A, a.fingerprint, nets[STAFF_A]), history(STAFF_B, b.fingerprint, nets[STAFF_B]), history("IRS_941", "none", tax.amountCents), history(tax.payeeId, "none", tax.amountCents)],
    reviews: [], limits: { maxOverAverageBasisPoints: 5000, minHistoryCount: 3, agencyConfirmedOnOrAfter: "2027-01-01" },
    originator: {
      immediateDestination: "999999992", immediateDestinationName: "Synthetic Bank", immediateOrigin: "1000000001", immediateOriginName: "Synthetic Clinic", companyName: "Synthetic Clinic",
      companyId: "1000000001", companyDiscretionaryData: "", odfiRouting: "999999992", balanced: false, lineEnding: "LF", contractorEntryDescription: "CONTRACTOR", referenceCode: "",
    },
    bankLeadDays: 2, transferService: null, ein: "000000001", agencies: {},
    agencySites: {
      IRS_941: {
        agency: "IRS_941", siteName: confirmed("Synthetic Tax Site"), siteUrl: confirmed("https://tax.example.test"), taxTypeLabel: confirmed("Synthetic tax"), periodLabelStyle: confirmed("QUARTER"),
        steps: confirmed(["Open {site}.", "Choose {taxType} for {period}.", "Pay {amount} on {date} from {fundingAccount}."]), extraFieldsToRecord: [],
      },
    },
    checks: [{ payeeId: STAFF_B, checkNumber: "1001", addressLines: ["1 Example St", "Sampletown, CO 80000"] }], bankFilesToday: 0, ...over,
  };
  return { inputs, hash: built.batch.hash };
}

export async function bankRows() {
  return [...await storedBank(STAFF_A, ACCOUNT_A), ...await storedBank(STAFF_B, ACCOUNT_B)];
}

/** As payroll_payments_read answers for a run with no files yet. */
export const paymentsRead = (over: Record<string, unknown> = {}) => ({ payment_complete: false, outstanding: [], files: [], ...over });
/** A second person said yes to making a file with Social Security numbers. */
export const exportApproved = () => ({ id: REQUEST, approved_by: STAFF_B });

export const recordFile: Rpc = (a) => ({ id: a.p_id, sha256: a.p_sha256 });

export async function filingInputs(over: Record<string, unknown> = {}) {
  const { stubs } = await calculated();
  const address = { deliveryAddress: "1 Example St", city: "Sampletown", state: "CO", zip: "80000" };
  const person = (staffId: string, lastName: string) => ({ staffId, firstName: "Synthetic", lastName, ownerOrOfficer: false, address });
  return {
    stubs, contractorPayments: [], staffInfo: [], people: [person(STAFF_A, "Alpha"), person(STAFF_B, "Beta")], settings: EMPLOYER,
    employer: {
      ...address, ein: "123456780", legalName: "Synthetic Clinic LLC", contactName: "Synthetic Contact", contactPhone: "3035550100", contactEmail: "contact@example.test",
      ssaUserId: "ABCD1234", coWithholdingAccount: "12345670", coUiAccount: "12345671", coFamliId: null,
    },
    ...over,
  };
}
export const ssnRows = async () => [await storedSsn(STAFF_A, SSN_A), await storedSsn(STAFF_B, SSN_B)];

/** As payroll_employer_read answers. */
export const employerRead = (settings: Record<string, unknown> = {}) => ({
  settings: {
    pay_periods_per_year: 26, famli_employer_share_paid: false, federal_deposit_schedule: "MONTHLY", co_withholding_frequency: "QUARTERLY", denver_opt_enabled: false, denver_opt_frequency: null, ...settings,
  },
  co_sui_rates: ["BASE", "SUPPORT", "SOLVENCY"].map((component) => ({ component, rate_per_million: component === "BASE" ? 17_000 : 0, effective_from: "2027-01-01", effective_to: "2027-12-31", saved_at: "2027-01-02T00:00:00Z" })),
});
