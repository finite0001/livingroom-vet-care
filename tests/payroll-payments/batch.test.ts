import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildPaymentBatch,
  hashPaymentBatch,
  idempotencyKey,
  splitNetPay,
  withStatus,
} from "../../supabase/functions/_shared/payroll/payments/index.ts";
import { contractorPayment, liability, liability941, mustBuild, payrollInput, RUN_ID, staff, stub } from "./fixtures.ts";

test("net pay becomes one payment per account, with splits adding up to net pay", () => {
  const batch = mustBuild(payrollInput());
  assert.equal(batch.items.length, 3);
  assert.deepEqual(batch.items.map((i) => [i.payeeId, i.accountId, i.amountCents]), [
    ["staff-a", "acct-a1", 123456],
    ["staff-b", "acct-b1", 20000],
    ["staff-b", "acct-b2", 78765],
  ]);
  assert.equal(batch.totals.totalCents, 123456 + 98765);
  assert.equal(batch.totals.netPayCents, 222221);
  assert.ok(batch.items.every((i) => i.status === "PENDING" && i.effectiveDate === "2027-01-15" && i.method === "ACH"));
});

test("net pay already includes reimbursements and is paid as given", () => {
  const batch = mustBuild(payrollInput({ stubs: [stub("staff-a", 105000, { grossCents: 100000, reimbursementCents: 5000 })] }));
  assert.equal(batch.items[0].amountCents, 105000);
});

test("split rules: fixed first, then percent of the whole, then the rest; never more than net pay", () => {
  const d = (accountId: string, rule: Parameters<typeof splitNetPay>[1][number]["rule"]) => ({ account: { accountId, last4: "0000", fingerprint: accountId }, rule });
  assert.deepEqual(
    splitNetPay(100001, [d("rest", { kind: "REMAINDER" }), d("pct", { kind: "PERCENT", basisPoints: 2500 }), d("fix", { kind: "FIXED", cents: 30000 })]),
    [{ accountId: "rest", cents: 45001 }, { accountId: "pct", cents: 25000 }, { accountId: "fix", cents: 30000 }],
  );
  const small = splitNetPay(15000, [d("fix", { kind: "FIXED", cents: 20000 }), d("rest", { kind: "REMAINDER" })]);
  assert.deepEqual(small, [{ accountId: "fix", cents: 15000 }, { accountId: "rest", cents: 0 }]);
  const batch = mustBuild(payrollInput({ stubs: [stub("staff-b", 15000)] }));
  assert.deepEqual(batch.items.map((i) => i.amountCents), [15000], "a zero-dollar split leaves no payment");
});

test("idempotency keys are stable, distinct and bounded", () => {
  const first = mustBuild(payrollInput());
  const again = mustBuild(payrollInput());
  assert.deepEqual(first.items.map((i) => i.idempotencyKey), again.items.map((i) => i.idempotencyKey));
  assert.equal(new Set(first.items.map((i) => i.idempotencyKey)).size, 3);
  assert.ok(first.items.every((i) => /^p1-[0-9a-f]{40}$/.test(i.idempotencyKey)));
  assert.notEqual(idempotencyKey("run-1", "NET_PAY", "a", "x"), idempotencyKey("run-2", "NET_PAY", "a", "x"));
  assert.notEqual(idempotencyKey("run-1", "NET_PAY", "a", "x"), idempotencyKey("run-1", "CONTRACTOR", "a", "x"));
  assert.notEqual(idempotencyKey("run-1", "NET_PAY", "a", "x"), idempotencyKey("run-1", "NET_PAY", "b", "x"));
  assert.notEqual(idempotencyKey("ab", "NET_PAY", "c", "x"), idempotencyKey("a", "NET_PAY", "bc", "x"), "parts cannot run together");
});

test("the batch hash binds the approval: any edit changes it, status tracking does not", () => {
  const batch = mustBuild(payrollInput());
  assert.match(batch.hash, /^[0-9a-f]{64}$/);
  assert.equal(hashPaymentBatch(batch), batch.hash);
  const key = batch.items[0].idempotencyKey;
  assert.equal(hashPaymentBatch(withStatus(batch, key, "SETTLED")), batch.hash);

  const edits: ((i: (typeof batch.items)[number]) => void)[] = [
    (i) => (i.amountCents += 1),
    (i) => (i.accountId = "acct-other"),
    (i) => (i.accountFingerprint = "fp-other"),
    (i) => (i.effectiveDate = "2027-01-19"),
    (i) => (i.payeeName = "Synthetic Person Z"),
    (i) => (i.method = "CHECK"),
  ];
  for (const edit of edits) {
    const copy = { ...batch, items: batch.items.map((i) => ({ ...i })) };
    edit(copy.items[0]);
    assert.notEqual(hashPaymentBatch(copy), batch.hash);
  }
  const reordered = { ...batch, items: [...batch.items].reverse() };
  assert.equal(hashPaymentBatch(reordered), batch.hash, "order of rows does not matter");
  assert.notEqual(hashPaymentBatch({ ...batch, items: batch.items.slice(1) }), batch.hash, "removing a payment matters");
});

test("a person paid by check gets one check payment with no account", () => {
  const batch = mustBuild(payrollInput({ staff: [{ ...staff[0], method: "CHECK", destinations: [] }, staff[1]] }));
  const check = batch.items.find((i) => i.payeeId === "staff-a")!;
  assert.equal(check.method, "CHECK");
  assert.equal(check.accountId, null);
  assert.equal(check.amountCents, 123456);
});

test("zero net pay sends nothing and says so; negative net pay is refused", () => {
  const zero = buildPaymentBatch(payrollInput({ stubs: [stub("staff-a", 0)] }));
  assert.ok(zero.ok);
  assert.equal(zero.batch.items.length, 0);
  assert.match(zero.notes[0], /nothing to send/);
  const negative = buildPaymentBatch(payrollInput({ stubs: [stub("staff-a", -1)] }));
  assert.ok(!negative.ok);
  assert.match(negative.problems[0].message, /below zero/);
  // The message is plain and points to the correction path; nothing is collected from here.
  assert.match(negative.problems[0].message, /cannot be paid and nothing will be collected from here\. Use "Fix a payroll mistake"/);
  assert.ok(negative.problems[0].blocking);
});

test("bad input is refused in plain words", () => {
  const cases: [ReturnType<typeof payrollInput>, RegExp][] = [
    [payrollInput({ stubs: [stub("staff-a", 100, { runId: "another-run" })] }), /different pay run/],
    [payrollInput({ stubs: [stub("staff-x", 100)] }), /No payment details/],
    [payrollInput({ staff: [{ ...staff[0], destinations: [] }] , stubs: [stub("staff-a", 100)] }), /no bank account on file/],
    [payrollInput({ staff: [{ ...staff[0], destinations: [{ ...staff[0].destinations[0], rule: { kind: "FIXED", cents: 100 } }] }], stubs: [stub("staff-a", 100)] }), /exactly one account must take the rest/],
    [payrollInput({ stubs: [stub("staff-a", 100), stub("staff-a", 100)] }), /appears twice/],
  ];
  for (const [input, pattern] of cases) {
    const result = buildPaymentBatch(input);
    assert.ok(!result.ok);
    assert.match(result.problems.map((p) => p.message).join(" "), pattern);
    assert.ok(result.problems.every((p) => p.blocking));
  }
});

test("contractor payments carry their own id, date and account", () => {
  const batch = mustBuild(payrollInput({
    stubs: [],
    contractorPayments: [
      contractorPayment("synthetic-bill-1", 50000, { memo: "Synthetic relief shift" }),
      contractorPayment("synthetic-bill-2", 25000, { method: "CHECK" }),
    ],
  }));
  assert.equal(batch.totals.contractorCents, 75000);
  assert.equal(batch.items[0].purpose, "CONTRACTOR");
  assert.equal(batch.items[1].accountId, null, "a check carries no bank account");
  assert.notEqual(batch.items[0].idempotencyKey, batch.items[1].idempotencyKey);
});

test("a tax deposit is the sum of its liabilities, kept by tax line", () => {
  const second = liability("IRS_941", [{ code: "FIT", cents: 1000 }, { code: "ADDL_MED", cents: 90 }], "synthetic-run-000");
  const batch = mustBuild(payrollInput({
    stubs: [],
    taxDeposits: [{ depositId: "synthetic-deposit-1", agency: "IRS_941", taxPeriodEnd: "2027-03-31", dueDate: "2027-02-16", effectiveDate: "2027-02-12", method: "ACH", liabilities: [liability941, second] }],
  }));
  const item = batch.items[0];
  assert.equal(item.amountCents, 303000 + 1090);
  assert.equal(item.payeeKind, "AGENCY");
  assert.equal(item.tax!.lines.reduce((a, l) => a + l.cents, 0), item.amountCents);
  assert.equal(item.tax!.lines.find((l) => l.code === "FIT")!.cents, 151000);
  assert.deepEqual(item.sourceIds, ["synthetic-run-000", RUN_ID]);
  assert.equal(batch.totals.taxCents, 304090);
});

test("tax deposits that do not add up, mix agencies, or pay after the due date are refused", () => {
  const base = { depositId: "synthetic-deposit-1", agency: "IRS_941" as const, taxPeriodEnd: "2027-03-31", dueDate: "2027-02-16", effectiveDate: "2027-02-12", method: "ACH" as const };
  const wrongSum = { ...liability941, cents: liability941.cents + 1 };
  const wrongAgency = liability("CO_DOR", [{ code: "CO_SIT", cents: 100 }]);
  for (const deposit of [
    { ...base, liabilities: [wrongSum] },
    { ...base, liabilities: [wrongAgency] },
    { ...base, liabilities: [liability941], effectiveDate: "2027-02-17" },
  ]) {
    const result = buildPaymentBatch(payrollInput({ stubs: [], taxDeposits: [deposit] }));
    assert.ok(!result.ok);
  }
});
