// Synthetic data. The run planners on the merged contract: the stored
// PayInput is enough to reproduce a paycheck, overtime premium is split into
// its federal and Colorado-only parts, and what a planner hands back goes
// straight into the payment batch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPaymentBatch } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import type { StaffPayee } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import {
  correctionPaymentsOf, hadIncomeTaxWithheld, overtimeTopUp, planExtraPayRun, planNonUsContractorPay, planReissue, planUnderpaidFix, priorRegularFrom, totalsOf, ytdFrom, zeroYtd, addYtd,
} from "../../supabase/functions/_shared/payroll/runs/index.ts";
import type { ApprovedPaycheck, ExtraPayInput, ExtraPayPerson, OriginalRun } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { approve, CALENDAR, EMPLOYER, history, payInput, staff, TODAY } from "./helpers.ts";

const NOT_FILED = { quarters: [], years: [] };
const run = (p: ApprovedPaycheck, over: Partial<OriginalRun> = {}): OriginalRun => ({ runId: p.stub.runId, payday: p.stub.payday, journalPosted: true, taxDepositsPaid: false, paymentStatuses: ["SETTLED"], ...over });
const PAYEE: StaffPayee = {
  staffId: "synthetic-staff-1",
  displayName: "Synthetic Person 1",
  method: "ACH",
  destinations: [{ account: { accountId: "synthetic-account-1", last4: "0001", fingerprint: "synthetic-fingerprint-1" }, rule: { kind: "REMAINDER" } }],
};

const lastRegular = approve(payInput(2000_00), "synthetic-stub-1", "synthetic-run-1");
function person(over: Partial<ExtraPayPerson> = {}): ExtraPayPerson {
  return {
    ...staff("synthetic-staff-1"),
    amount: { kind: "GROSS", cents: 200_00 },
    lastRegularPay: priorRegularFrom(lastRegular.stub),
    incomeTaxWithheldFromRegularWagesThisOrLastYear: hadIncomeTaxWithheld([lastRegular.stub]),
    earnsOvertime: false,
    ...over,
  };
}
function extra(over: Partial<ExtraPayInput> = {}): ExtraPayInput {
  return {
    payType: "BONUS", discretionary: true, people: [person()],
    workPeriod: { periodStart: "2027-05-24", periodEnd: "2027-06-06", regular: true },
    today: TODAY, paymentSpeed: { method: "CHECK" }, bankCalendar: CALENDAR, employer: EMPLOYER,
    ...over,
  };
}

test("overtime top-up is split: hours over 40 are federal, the rest is Colorado-only", () => {
  // One week of 45 hours with 7 overtime hours: 5 over 40 in the week (federal)
  // and 2 that only Colorado's daily rule makes overtime. Bonus share 90.00.
  // Whole top-up: 90.00 / 45 hours x 0.5 x 7 = 7.00. Federal part: x 5 = 5.00. Colorado-only: 2.00.
  const weeks = [{ weekStart: "2027-05-24", hourlyRateCents: 2000, totalHoursWorked: 45, overtimeHours: 7, federalOvertimeHours: 5 }];
  const topUp = overtimeTopUp(90_00, weeks, "EQUAL_PER_WEEK");
  assert.deepEqual([topUp.totalCents, topUp.flsaCents, topUp.coCents], [7_00, 5_00, 2_00]);
  assert.deepEqual([topUp.weeks[0].topUpFlsaCents, topUp.weeks[0].topUpCoCents], [5_00, 2_00]);

  const plan = planExtraPayRun(extra({ discretionary: false, people: [person({ earnsOvertime: true, weeks, amount: { kind: "GROSS", cents: 90_00 } })] }));
  assert.equal(plan.ok, true, JSON.stringify(plan.blocks));
  assert.deepEqual(plan.payInputs[0].input.earnings.map((e) => [e.kind, e.cents]), [["BONUS", 90_00], ["OVERTIME_PREMIUM_FLSA", 5_00], ["OVERTIME_PREMIUM_CO", 2_00]]);
  assert.equal(plan.lines[0].result.grossCents, 97_00);

  // A week of 40 hours or fewer with daily overtime: all of the top-up is Colorado-only.
  // 80.00 / 40 hours x 0.5 x 2 = 2.00.
  const daily = overtimeTopUp(80_00, [{ weekStart: "2027-05-24", hourlyRateCents: 2000, totalHoursWorked: 40, overtimeHours: 2, federalOvertimeHours: 0 }], "EQUAL_PER_WEEK");
  assert.deepEqual([daily.totalCents, daily.flsaCents, daily.coCents], [2_00, 0, 2_00]);
  assert.throws(() => overtimeTopUp(80_00, [{ weekStart: "2027-05-24", hourlyRateCents: 2000, totalHoursWorked: 40, overtimeHours: 2, federalOvertimeHours: 3 }], "EQUAL_PER_WEEK"), /Federal overtime hours cannot be more/);
});

test("a commission is paid on a COMMISSION line and taxed the same way as a bonus", () => {
  const bonus = planExtraPayRun(extra({ payType: "BONUS" }));
  const commission = planExtraPayRun(extra({ payType: "COMMISSION" }));
  assert.equal(commission.ok, true, JSON.stringify(commission.blocks));
  assert.deepEqual(commission.payInputs[0].input.earnings, [{ kind: "COMMISSION", hours: null, cents: 200_00 }]);
  assert.deepEqual(commission.payInputs[0].input.supplemental, bonus.payInputs[0].input.supplemental);
  assert.equal(commission.lines[0].result.netCents, bonus.lines[0].result.netCents);
  assert.deepEqual(commission.lines[0].result.employeeTaxes, bonus.lines[0].result.employeeTaxes);
  // It counts toward the year's bonus-and-commission total.
  assert.equal(ytdFrom(commission.lines[0].result).supplementalWagesCents, 200_00);
});

test("the stored PayInput alone reproduces a paycheck: the bonus method is inside it", () => {
  for (const taxMethod of ["AGGREGATE", "FLAT"] as const) {
    const plan = planExtraPayRun(extra({ taxMethod }));
    assert.equal(plan.ok, true, JSON.stringify(plan.blocks));
    const planned = plan.payInputs[0];
    assert.deepEqual(planned.options, {});
    assert.equal(planned.input.supplemental!.method, taxMethod === "FLAT" ? "FLAT_RATE" : "AGGREGATE");
    // Through JSON and back, as a stored record would be.
    const stored = JSON.parse(JSON.stringify(planned.input));
    assert.deepEqual(calculatePay(stored), plan.lines[0].result);
  }
});

test("correcting a flat-rate bonus re-figures it with the stored method, and later paychecks follow by tax code", () => {
  // A 500.00 bonus taxed at the flat rate should have been 800.00; a regular paycheck followed it.
  const start = zeroYtd();
  const bonusInput = payInput(500_00, {
    payday: "2027-05-14",
    earnings: [{ kind: "BONUS", hours: null, cents: 500_00 }],
    yearToDate: start,
    supplemental: { method: "FLAT_RATE", incomeTaxWithheldFromRegularWages: true },
  });
  const bonus = approve(bonusInput, "synthetic-stub-1", "synthetic-run-1");
  const later = approve(payInput(3000_00, { payday: "2027-05-28", yearToDate: addYtd(start, ytdFrom(bonus.stub)) }), "synthetic-stub-2", "synthetic-run-2");
  const corrected = { ...bonus.input, earnings: [{ kind: "BONUS" as const, hours: null, cents: 800_00 }] };
  const plan = planUnderpaidFix({ run: run(bonus), fixes: [{ original: bonus, corrected, later: [later] }], correctionRunId: "synthetic-fix-9", filed: NOT_FILED, today: "2027-06-28", paymentSpeed: { method: "CHECK" }, bankCalendar: CALENDAR });
  assert.equal(plan.ok, true, JSON.stringify(plan.blocks));

  // The correct history, built the same way from scratch.
  const rightBonus = approve({ ...bonusInput, earnings: corrected.earnings }, "r1", "r1");
  const rightLater = approve(payInput(3000_00, { payday: "2027-05-28", yearToDate: addYtd(start, ytdFrom(rightBonus.stub)) }), "r2", "r2");
  const got = totalsOf([bonus.stub, later.stub, ...plan.records.map((r) => r.stub)]);
  assert.deepEqual(got, totalsOf([rightBonus.stub, rightLater.stub]));
  // The replacement kept the flat method: its income tax is the flat-rate figure, not the table figure.
  const replacement = plan.records.find((r) => r.role === "REPLACEMENT" && r.originalStubId === "synthetic-stub-1")!.stub;
  assert.equal(replacement.employeeTaxes.find((l) => l.code === "FIT")!.cents, rightBonus.stub.employeeTaxes.find((l) => l.code === "FIT")!.cents);

  // What the fix owes goes straight into the payment batch as a correction amount.
  const owed = correctionPaymentsOf(plan, "synthetic-fix-9");
  assert.equal(owed.length, 1);
  assert.equal(owed[0].amountCents, plan.payToStaff[0].cents);
  const batch = buildPaymentBatch({ runId: "synthetic-fix-9", stubs: [], staff: [PAYEE], contractorPayments: [], taxDeposits: [], staffCorrections: owed });
  assert.ok(batch.ok, JSON.stringify(batch));
  assert.deepEqual([batch.batch.items.length, batch.batch.items[0].amountCents, batch.batch.items[0].accountId], [1, plan.payToStaff[0].cents, "synthetic-account-1"]);
  // A blocked fix owes nothing.
  assert.deepEqual(correctionPaymentsOf({ ...plan, ok: false }, "synthetic-fix-9"), []);
});

test("a reissue plan goes straight into the payment batch, to the corrected account", () => {
  const actual = history([2000_00]);
  const plan = planReissue({
    run: run(actual[0], { paymentStatuses: ["RETURNED"] }),
    requests: [{ stub: actual[0].stub, label: "Synthetic Person 1", originalStatus: "RETURNED", moneyReachedPerson: "NO", newMethod: "ACH", newAccount: { accountId: "synthetic-account-2", last4: "0002", fingerprint: "synthetic-fingerprint-2" }, reissueNumber: 1 }],
    today: TODAY, paymentSpeed: { method: "ACH", bankingDaysNeeded: 1 }, bankCalendar: CALENDAR,
  });
  assert.equal(plan.ok, true, JSON.stringify(plan.blocks));
  const batch = buildPaymentBatch({ runId: actual[0].stub.runId, stubs: [], staff: [PAYEE], contractorPayments: [], taxDeposits: [], reissues: plan.reissues });
  assert.ok(batch.ok, JSON.stringify(batch));
  const item = batch.batch.items[0];
  assert.deepEqual([item.amountCents, item.accountId, item.accountFingerprint, item.method], [actual[0].stub.netCents, "synthetic-account-2", "synthetic-fingerprint-2", "ACH"]);
});

test("a non-US contractor payment is an instruction on the batch, never a bank-file entry", () => {
  const plan = planNonUsContractorPay({
    contractor: { contractorId: "synthetic-contractor-z", label: "Synthetic Contractor Z", w8OnFile: "W-8BEN" },
    allWorkDoneOutsideUs: "YES",
    amountMinorUnits: 1500_00,
    currency: "CAD",
    feePayer: "CLINIC",
    transferService: "Synthetic Transfer Service",
    paymentId: "synthetic-bill-z",
    today: TODAY,
  });
  assert.equal(plan.ok, true, JSON.stringify(plan.blocks));
  const batch = buildPaymentBatch({ runId: "synthetic-run-z", stubs: [], staff: [], contractorPayments: [], taxDeposits: [], internationalTransfers: [plan.transfer!] });
  assert.ok(batch.ok, JSON.stringify(batch));
  assert.equal(batch.batch.items.length, 0);
  assert.deepEqual([batch.batch.internationalTransfers[0].currency, batch.batch.internationalTransfers[0].amountMinorUnits], ["CAD", 1500_00]);
  assert.equal(batch.batch.totals.totalCents, 0);
  // The bank-file side is covered in tests/payroll-payments/review-fixes.test.ts.
});
