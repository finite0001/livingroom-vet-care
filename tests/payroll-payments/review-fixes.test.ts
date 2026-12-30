// Synthetic data only. Payment batch additions: correction amounts owed to
// staff, reissued paychecks, contractor payments with backup withholding,
// international transfers kept out of the bank file, and the two new agencies.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { InternationalTransfer } from "../../supabase/functions/_shared/payroll/contract.ts";
import { buildNachaFile, buildPaymentBatch, hashPaymentBatch, idempotencyKey } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import type { ReissueInput, StaffCorrectionInput } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import { accounts, contractorPayment, liability, mustBuild, nachaInput, PAYDAY, payrollInput, RUN_ID, staff, stub, text } from "./fixtures.ts";

const refusal = (input: ReturnType<typeof payrollInput>): string => {
  const result = buildPaymentBatch(input);
  assert.ok(!result.ok, "expected the batch to be refused");
  assert.ok(result.problems.every((p) => p.blocking));
  return result.problems.map((p) => p.message).join(" ");
};

const correction = (staffId: string, amountCents: number, over: Partial<StaffCorrectionInput> = {}): StaffCorrectionInput => ({
  correctionId: `synthetic-correction-${staffId}`,
  staffId,
  amountCents,
  effectiveDate: PAYDAY,
  sourceIds: [`synthetic-stub-${staffId}`],
  memo: "Correction: pay owed for 2026-12-27 to 2027-01-09",
  ...over,
});

test("a correction amount owed to staff is paid the person's usual way, to the account that takes the rest", () => {
  // Person B splits pay: a fixed 200.00 to one account, the rest to another. A 45.67 correction goes whole to the second.
  const batch = mustBuild(payrollInput({ stubs: [], staffCorrections: [correction("staff-a", 12345), correction("staff-b", 4567)] }));
  assert.equal(batch.items.length, 2);
  const [a, b] = batch.items;
  assert.deepEqual([a.purpose, a.payeeKind, a.method, a.accountId, a.amountCents], ["NET_PAY", "STAFF", "ACH", "acct-a1", 12345]);
  assert.deepEqual([b.accountId, b.accountLast4, b.accountFingerprint, b.amountCents], ["acct-b2", "0003", "fp-b2", 4567]);
  assert.deepEqual(a.sourceIds, ["synthetic-stub-staff-a"]);
  assert.equal(a.idempotencyKey, idempotencyKey(RUN_ID, "NET_PAY", "staff-a", "correction:synthetic-correction-staff-a"));
  assert.equal(batch.totals.netPayCents, 12345 + 4567);
  // Paid by check when that is how the person is paid.
  const byCheck = mustBuild(payrollInput({ stubs: [], staff: [{ ...staff[0], method: "CHECK", destinations: [] }], staffCorrections: [correction("staff-a", 12345)] }));
  assert.deepEqual([byCheck.items[0].method, byCheck.items[0].accountId], ["CHECK", null]);
  // The same correction can sit beside the person's regular paycheck without colliding.
  const both = mustBuild(payrollInput({ stubs: [stub("staff-a", 100000)], staffCorrections: [correction("staff-a", 12345)] }));
  assert.equal(both.items.length, 2);
  assert.notEqual(both.items[0].idempotencyKey, both.items[1].idempotencyKey);
});

test("correction amounts that are zero, negative, unknown or unexplained are refused", () => {
  assert.match(refusal(payrollInput({ stubs: [], staffCorrections: [correction("staff-a", 0)] })), /must be more than zero\. Money a person owes back is not collected from here; "Fix a payroll mistake"/);
  assert.match(refusal(payrollInput({ stubs: [], staffCorrections: [correction("staff-a", -500)] })), /must be more than zero/);
  assert.match(refusal(payrollInput({ stubs: [], staffCorrections: [correction("staff-x", 500)] })), /no payment details were supplied/);
  assert.match(refusal(payrollInput({ stubs: [], staffCorrections: [correction("staff-a", 500, { sourceIds: [] })] })), /does not say which paycheck it corrects/);
  assert.match(refusal(payrollInput({ stubs: [], staffCorrections: [correction("staff-a", 500), correction("staff-a", 500)] })), /appears twice/);
});

const reissue = (over: Partial<ReissueInput> = {}): ReissueInput => ({
  staffId: "staff-a",
  stubId: "synthetic-stub-staff-a",
  amountCents: 123456,
  method: "ACH",
  account: { accountId: "acct-a9", last4: "0009", fingerprint: "fp-a9" },
  effectiveDate: "2027-01-19",
  keyPart: "synthetic-stub-staff-a:reissue-1",
  memo: "Reissued pay for 2026-12-27 to 2027-01-09",
  ...over,
});

test("a reissue sends the same amount to the corrected account, under its own key", () => {
  const original = mustBuild(payrollInput({ stubs: [stub("staff-a", 123456)] }));
  const batch = mustBuild(payrollInput({ stubs: [], reissues: [reissue()] }));
  const item = batch.items[0];
  assert.deepEqual([item.purpose, item.method, item.accountId, item.accountLast4, item.accountFingerprint], ["NET_PAY", "ACH", "acct-a9", "0009", "fp-a9"]);
  assert.equal(item.amountCents, original.items[0].amountCents);
  assert.deepEqual(item.sourceIds, ["synthetic-stub-staff-a"]);
  assert.notEqual(item.idempotencyKey, original.items[0].idempotencyKey);
  // A second reissue of the same paycheck gets another key.
  const second = mustBuild(payrollInput({ stubs: [], reissues: [reissue({ keyPart: "synthetic-stub-staff-a:reissue-2" })] }));
  assert.notEqual(second.items[0].idempotencyKey, item.idempotencyKey);
  // By check: no account is carried even if one was given.
  const check = mustBuild(payrollInput({ stubs: [], reissues: [reissue({ method: "CHECK" })] }));
  assert.deepEqual([check.items[0].method, check.items[0].accountId, check.items[0].accountFingerprint], ["CHECK", null, null]);
});

test("a reissue that could pay twice, or has no destination, is refused", () => {
  assert.match(refusal(payrollInput({ stubs: [stub("staff-a", 123456)], reissues: [reissue()] })), /as a first payment and as a reissue/);
  assert.match(refusal(payrollInput({ stubs: [], reissues: [reissue({ account: null })] })), /no bank account picked for the new payment/);
  assert.match(refusal(payrollInput({ stubs: [], reissues: [reissue({ keyPart: "synthetic-stub-staff-a:acct-a1" })] })), /missing its paycheck or its reissue number/);
  assert.match(refusal(payrollInput({ stubs: [], reissues: [reissue({ amountCents: 0 })] })), /must be more than zero/);
  assert.match(refusal(payrollInput({ stubs: [], reissues: [reissue(), reissue()] })), /appears twice/);
});

test("contractor payment with backup withholding: the net is sent and the held-back tax is its own deposit", () => {
  // Synthetic amounts: billed 1,000.00, 240.00 held back, 760.00 sent.
  const held = contractorPayment("synthetic-bill-3", 100000, { backupWithholdingCents: 24000, netCents: 76000 });
  const result = buildPaymentBatch(payrollInput({
    stubs: [],
    contractorPayments: [held],
    taxDeposits: [{
      depositId: "synthetic-deposit-945",
      agency: "IRS_945",
      taxPeriodEnd: "2027-12-31",
      dueDate: "2027-02-16",
      effectiveDate: "2027-02-12",
      method: "ACH",
      liabilities: [liability("IRS_945", [{ code: "BACKUP_WH", cents: 24000 }])],
    }],
  }));
  assert.ok(result.ok);
  const [toContractor, toIrs] = result.batch.items;
  assert.deepEqual([toContractor.purpose, toContractor.amountCents, toContractor.accountId], ["CONTRACTOR", 76000, "acct-c1"]);
  assert.deepEqual([toIrs.purpose, toIrs.payeeId, toIrs.amountCents], ["TAX", "IRS_945", 24000]);
  assert.match(toIrs.payeeName, /Form 945/);
  assert.deepEqual(toIrs.tax!.lines, [{ code: "BACKUP_WH", cents: 24000 }]);
  // Net plus the deposit is exactly what was billed.
  assert.equal(result.batch.totals.contractorCents + result.batch.totals.taxCents, 100000);
  assert.ok(result.notes.some((n) => /\$240\.00 of backup withholding was held back from \$1,000\.00\. It is owed to the IRS \(Form 945\)/.test(n)));
  // Backup withholding cannot be mixed into a Form 941 deposit.
  assert.match(
    refusal(payrollInput({ stubs: [], taxDeposits: [{ depositId: "d", agency: "IRS_941", taxPeriodEnd: "2027-03-31", dueDate: "2027-02-16", effectiveDate: "2027-02-12", method: "ACH", liabilities: [{ ...liability("IRS_941", [{ code: "BACKUP_WH", cents: 24000 }]) }] }] })),
    /do not add up or belong to another agency/,
  );
});

test("contractor amounts that do not add up, or were paid elsewhere, are refused", () => {
  assert.match(refusal(payrollInput({ stubs: [], contractorPayments: [contractorPayment("b", 100000, { backupWithholdingCents: 24000, netCents: 100000 })] })), /not the payment less backup withholding/);
  assert.match(refusal(payrollInput({ stubs: [], contractorPayments: [contractorPayment("b", 100000, { backupWithholdingCents: 100001, netCents: -1 })] })), /backup withholding no larger than the payment/);
  assert.match(refusal(payrollInput({ stubs: [], contractorPayments: [contractorPayment("b", 0)] })), /must be more than zero/);
  assert.match(refusal(payrollInput({ stubs: [], contractorPayments: [contractorPayment("b", 100000, { method: "CARD_OR_PAYMENT_APP", account: null })] })), /already been paid elsewhere/);
  assert.match(refusal(payrollInput({ stubs: [], contractorPayments: [contractorPayment("b", 100000, { account: null })] })), /no bank account on file/);
});

const transfer: InternationalTransfer = {
  paymentId: "synthetic-bill-9",
  contractorId: "contractor-z",
  payeeName: "Synthetic Contractor Z",
  amountMinorUnits: 150000,
  currency: "EUR",
  feePayer: "CLINIC",
  service: "Synthetic Transfer Service",
  sendOn: PAYDAY,
  memo: "Contractor payment synthetic-bill-9",
};

test("an international transfer is an instruction on the batch and can never enter the domestic bank file", () => {
  const batch = mustBuild(payrollInput({ internationalTransfers: [transfer] }));
  // Not an item: the bank file, checks and agency instructions are built from items alone.
  assert.equal(batch.items.length, 3);
  assert.ok(batch.items.every((i) => i.payeeId !== "contractor-z"));
  assert.equal(batch.internationalTransfers.length, 1);
  const t = batch.internationalTransfers[0];
  assert.deepEqual([t.amountMinorUnits, t.currency, t.service, t.status, t.runId], [150000, "EUR", "Synthetic Transfer Service", "PENDING", RUN_ID]);
  assert.ok(!("accountId" in t), "a transfer abroad carries no domestic account fields");
  // Dollar totals do not add in another currency.
  assert.equal(batch.totals.totalCents, 123456 + 98765);
  assert.equal(batch.totals.internationalTransferCount, 1);

  // The file holds the payroll entries only, and the summary says where the transfer went.
  const withTransfer = buildNachaFile(nachaInput(batch));
  const without = buildNachaFile(nachaInput(mustBuild(payrollInput())));
  assert.ok(withTransfer.ok && without.ok);
  assert.ok(!text(withTransfer.bytes).includes("SYNTHETIC CONTRACTOR Z"));
  assert.equal(text(withTransfer.bytes).split("\n").filter((l) => l.startsWith("6")).length, 3);
  assert.deepEqual(withTransfer.summary.leftOut.map((l) => [l.payeeName, l.reason]), [
    ["Synthetic Contractor Z", "sent abroad through the transfer service, never in a direct deposit file"],
  ]);
  // Even with every purpose selected and bank details supplied for the payee, it stays out.
  const forced = buildNachaFile(nachaInput(batch, { include: ["NET_PAY", "CONTRACTOR", "TAX"], accounts: { ...accounts, "contractor-z": accounts["acct-a1"] } }));
  assert.ok(forced.ok);
  assert.equal(text(forced.bytes).split("\n").filter((l) => l.startsWith("6")).length, 3);
});

test("a payment abroad given as an ordinary contractor payment is refused", () => {
  assert.match(
    refusal(payrollInput({ stubs: [], contractorPayments: [contractorPayment("b", 100000, { method: "INTERNATIONAL_TRANSFER", account: null })] })),
    /cannot go in a domestic direct deposit file or be paid by check from here\. Give it as an international transfer/,
  );
  // Even when a domestic account is attached to it.
  assert.match(
    refusal(payrollInput({ stubs: [], contractorPayments: [contractorPayment("b", 100000, { method: "INTERNATIONAL_TRANSFER" })] })),
    /cannot go in a domestic direct deposit file/,
  );
});

test("international transfers are part of the approval hash; a batch without any hashes as before", () => {
  const plain = mustBuild(payrollInput());
  const withTransfer = mustBuild(payrollInput({ internationalTransfers: [transfer] }));
  assert.notEqual(withTransfer.hash, plain.hash);
  assert.equal(hashPaymentBatch(withTransfer), withTransfer.hash);
  const edited = { ...withTransfer, internationalTransfers: [{ ...withTransfer.internationalTransfers[0], amountMinorUnits: 150001 }] };
  assert.notEqual(hashPaymentBatch(edited), withTransfer.hash);
  // No transfers: the hash covers the items alone, exactly as it did before transfers existed.
  assert.equal(plain.hash, hashPaymentBatch({ runId: plain.runId, items: plain.items }));
  assert.deepEqual(plain.internationalTransfers, []);
});

test("bad international transfers are refused in plain words", () => {
  assert.match(refusal(payrollInput({ stubs: [], internationalTransfers: [{ ...transfer, amountMinorUnits: 0 }] })), /transfer amount must be more than zero/);
  assert.match(refusal(payrollInput({ stubs: [], internationalTransfers: [{ ...transfer, currency: "euro" }] })), /three-letter code/);
  assert.match(refusal(payrollInput({ stubs: [], internationalTransfers: [{ ...transfer, service: "" }] })), /A domestic direct deposit file cannot pay someone abroad/);
  assert.match(refusal(payrollInput({ stubs: [], internationalTransfers: [transfer, transfer] })), /appears twice for the same international transfer/);
});

test("a Denver occupational privilege tax deposit is its own agency", () => {
  // Synthetic: one employee, 5.75 withheld and 4.00 owed by the business.
  const batch = mustBuild(payrollInput({
    stubs: [],
    taxDeposits: [{
      depositId: "synthetic-deposit-den",
      agency: "DENVER_OPT",
      taxPeriodEnd: "2027-03-31",
      dueDate: "2027-04-30",
      effectiveDate: "2027-04-28",
      method: "AGENCY_SITE",
      liabilities: [liability("DENVER_OPT", [{ code: "DEN_OPT_EE", cents: 575 }, { code: "DEN_OPT_ER", cents: 400 }])],
    }],
  }));
  assert.deepEqual([batch.items[0].payeeId, batch.items[0].amountCents, batch.items[0].method], ["DENVER_OPT", 975, "AGENCY_SITE"]);
  assert.match(batch.items[0].payeeName, /Denver/);
});
