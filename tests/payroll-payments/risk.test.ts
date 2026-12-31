import assert from "node:assert/strict";
import { test } from "node:test";
import { blockingProblems, checkPaymentRisks, hashPaymentBatch } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import type { PaymentBatch, RiskCheckInput } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import { calendar, history, mustBuild, payrollInput, stub, TODAY } from "./fixtures.ts";

function riskInput(batch: PaymentBatch, overrides: Partial<RiskCheckInput> = {}): RiskCheckInput {
  return {
    batch,
    approvedBatchHash: batch.hash,
    approvedTotalCents: batch.totals.totalCents,
    today: TODAY,
    calendar,
    history,
    maxOverAverageBasisPoints: 5000,
    minHistoryCount: 3,
    reviews: [],
    ...overrides,
  };
}

const codes = (input: RiskCheckInput) => checkPaymentRisks(input).map((p) => p.code);

test("a normal, approved batch has no problems", () => {
  assert.deepEqual(checkPaymentRisks(riskInput(mustBuild(payrollInput()))), []);
});

test("total not equal to the approved run total blocks", () => {
  const batch = mustBuild(payrollInput());
  const problems = checkPaymentRisks(riskInput(batch, { approvedTotalCents: batch.totals.totalCents - 1 }));
  assert.deepEqual(problems.map((p) => p.code), ["TOTAL_MISMATCH"]);
  assert.match(problems[0].message, /\$2,222\.21.*\$2,222\.20/);
  assert.ok(problems[0].blocking);
});

test("a batch edited after approval blocks", () => {
  const batch = mustBuild(payrollInput());
  const approvedHash = batch.hash;
  const edited = { ...batch, items: batch.items.map((i, n) => (n === 0 ? { ...i, accountId: "acct-thief", accountFingerprint: "fp-thief" } : i)) };
  assert.ok(codes(riskInput(edited, { approvedBatchHash: approvedHash })).includes("APPROVAL_HASH_MISMATCH"), "stale stored hash");
  const rehashed = { ...edited, hash: hashPaymentBatch(edited) };
  assert.ok(codes(riskInput(rehashed, { approvedBatchHash: approvedHash })).includes("APPROVAL_HASH_MISMATCH"), "fresh hash, old approval");
});

test("a new payee blocks until a named person reviews it", () => {
  const batch = mustBuild(payrollInput());
  const input = riskInput(batch, { history: history.filter((h) => h.payeeId !== "staff-a") });
  const problems = checkPaymentRisks(input);
  assert.deepEqual(problems.map((p) => [p.code, p.blocking]), [["NEW_PAYEE", true]]);
  assert.match(problems[0].message, /Synthetic Person A has not been paid before/);

  const reviewed = checkPaymentRisks({ ...input, reviews: [{ payeeId: "staff-a", code: "NEW_PAYEE", reviewedBy: "synthetic-manager" }] });
  assert.deepEqual(reviewed.map((p) => [p.code, p.blocking]), [["NEW_PAYEE", false]]);
  assert.deepEqual(blockingProblems(reviewed), []);
  const wrongReview = checkPaymentRisks({ ...input, reviews: [{ payeeId: "staff-b", code: "NEW_PAYEE", reviewedBy: "synthetic-manager" }] });
  assert.equal(blockingProblems(wrongReview).length, 1, "a review for someone else does not count");
});

test("an account changed since the last successful payment blocks, showing last four only", () => {
  const batch = mustBuild(payrollInput());
  const changed = history.map((h) => (h.payeeId === "staff-b" ? { ...h, paidAccountFingerprints: ["fp-b1", "fp-b2-old"] } : h));
  const problems = checkPaymentRisks(riskInput(batch, { history: changed }));
  assert.deepEqual(problems.map((p) => p.code), ["ACCOUNT_CHANGED"]);
  assert.match(problems[0].message, /account ending 0003 is new or changed/);
  assert.ok(problems[0].blocking);
});

test("an amount far above the recent average blocks, using the supplied threshold", () => {
  const batch = mustBuild(payrollInput({ stubs: [stub("staff-a", 200000), stub("staff-b", 98765)] }));
  const problems = checkPaymentRisks(riskInput(batch));
  assert.deepEqual(problems.map((p) => p.code), ["AMOUNT_ABOVE_AVERAGE"]);
  assert.match(problems[0].message, /Synthetic Person A: \$2,000\.00 is well above their recent average of \$1,228\.19/);
  assert.deepEqual(codes(riskInput(batch, { maxOverAverageBasisPoints: 10000 })), [], "a looser threshold lets it pass");
  assert.deepEqual(codes(riskInput(batch, { minHistoryCount: 4 })), [], "too little history to judge");
});

test("the average is judged on the person's whole pay, not each split", () => {
  const batch = mustBuild(payrollInput({ stubs: [stub("staff-b", 98765)] }));
  assert.deepEqual(codes(riskInput(batch)), []);
});

test("a duplicate idempotency key blocks", () => {
  const batch = mustBuild(payrollInput());
  const doubled = { ...batch, items: [...batch.items, { ...batch.items[0] }] };
  const withHash = { ...doubled, hash: hashPaymentBatch(doubled) };
  const result = codes(riskInput(withHash, { approvedBatchHash: withHash.hash, approvedTotalCents: withHash.items.reduce((a, i) => a + i.amountCents, 0) }));
  assert.ok(result.includes("DUPLICATE_KEY"));
});

test("a payment date in the past blocks", () => {
  const batch = mustBuild(payrollInput());
  const problems = checkPaymentRisks(riskInput(batch, { today: "2027-01-16" }));
  assert.deepEqual([...new Set(problems.map((p) => p.code))], ["DATE_IN_PAST"]);
  assert.equal(problems.length, 3);
});

test("a past payday only warns for a person's check, and payments that are finished with are not looked at again", () => {
  const batch = mustBuild(payrollInput());
  const [first, ...rest] = batch.items;
  const byHand = { ...batch, items: [{ ...first, method: "CHECK" as const }, ...rest] };
  const past = checkPaymentRisks(riskInput(byHand, { today: "2027-01-16" })).filter((p) => p.code === "DATE_IN_PAST");
  assert.deepEqual(past.map((p) => p.blocking), [false, true, true]);
  const settledKeys = new Set(batch.items.map((i) => i.idempotencyKey));
  assert.deepEqual(codes(riskInput(batch, { today: "2027-01-16", settledKeys })), []);
  // The whole batch must still be the approved one.
  assert.ok(codes(riskInput(batch, { settledKeys, approvedTotalCents: 1 })).length > 0);
});

test("a weekend or bank holiday blocks; a date the holiday list does not cover blocks", () => {
  const on = (payday: string) => mustBuild(payrollInput({ stubs: [stub("staff-a", 123456, { payday })] }));
  assert.deepEqual(codes(riskInput(on("2027-01-16"))), ["DATE_NOT_BUSINESS_DAY"], "Saturday");
  assert.deepEqual(codes(riskInput(on("2027-01-17"))), ["DATE_NOT_BUSINESS_DAY"], "Sunday");
  assert.deepEqual(codes(riskInput(on("2027-01-18"))), ["DATE_NOT_BUSINESS_DAY"], "listed holiday");
  assert.deepEqual(codes(riskInput(on("2027-01-19"))), [], "Tuesday");
  assert.deepEqual(codes(riskInput(on("2028-01-04"))), ["CALENDAR_NOT_COVERED"]);
});

test("date, total, approval and duplicate problems cannot be reviewed away", () => {
  const batch = mustBuild(payrollInput({ stubs: [stub("staff-a", 123456, { payday: "2027-01-16" })] }));
  const problems = checkPaymentRisks(riskInput(batch, {
    approvedTotalCents: 1,
    reviews: [{ payeeId: "staff-a", code: "NEW_PAYEE", reviewedBy: "synthetic-manager" }],
  }));
  assert.ok(problems.length >= 2);
  assert.ok(problems.every((p) => p.blocking));
});

test("the unusual-amount check must be set up", () => {
  const batch = mustBuild(payrollInput());
  for (const nonsense of [0, -5000, 99, 50.5, 1_000_001, NaN]) assert.ok(codes(riskInput(batch, { maxOverAverageBasisPoints: nonsense })).includes("INVALID_INPUT"), String(nonsense));
  for (const fine of [100, 5000, 1_000_000]) assert.ok(!codes(riskInput(batch, { maxOverAverageBasisPoints: fine })).includes("INVALID_INPUT"), String(fine));
});
