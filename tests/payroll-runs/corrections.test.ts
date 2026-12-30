// Synthetic data. Fixing a payroll mistake: every case must leave the totals
// exactly where the correct run would have left them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { journalForRun, suggestedMapping } from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import type { PayResult } from "../../supabase/functions/_shared/payroll/contract.ts";
import {
  correctionJournal, overpaymentRecoveryLimit, planCancelRun, planOverpaidFix, planReissue, planReverseRun, planUnderpaidFix, totalsOf,
} from "../../supabase/functions/_shared/payroll/runs/index.ts";
import type { ApprovedPaycheck, FixPlan, OriginalRun } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { CALENDAR, codes, history, TODAY } from "./helpers.ts";

const NOT_FILED = { quarters: [], years: [] };
const run = (p: ApprovedPaycheck, over: Partial<OriginalRun> = {}): OriginalRun => ({ runId: p.stub.runId, payday: p.stub.payday, journalPosted: true, taxDepositsPaid: false, paymentStatuses: ["SETTLED"], ...over });
const corrected = (p: ApprovedPaycheck, cents: number) => ({ ...p.input, earnings: [{ kind: "REGULAR" as const, hours: null, cents }] });
const allPay = (actual: ApprovedPaycheck[], plan: FixPlan): PayResult[] => [...actual.map((a) => a.stub), ...plan.records.map((r) => r.stub)];

test("underpaid: pays the difference; totals equal the correct run exactly", () => {
  const actual = history([2000_00]);
  const plan = planUnderpaidFix({ run: run(actual[0]), fixes: [{ original: actual[0], corrected: corrected(actual[0], 2300_00), later: [] }], correctionRunId: "synthetic-fix-1", filed: NOT_FILED, today: TODAY, paymentSpeed: { method: "CHECK" }, bankCalendar: CALENDAR });
  assert.equal(plan.ok, true);
  const right = history([2300_00]);
  assert.deepEqual(totalsOf(allPay(actual, plan)), totalsOf(right.map((r) => r.stub)));
  assert.equal(plan.payToStaff[0].cents, right[0].stub.netCents - actual[0].stub.netCents);
  assert.deepEqual(plan.records.map((r) => r.role), ["REVERSAL", "REPLACEMENT"]);
  // Linked, never edited: new ids, new run, pointing back at the original.
  for (const r of plan.records) {
    assert.equal(r.originalStubId, "synthetic-stub-1");
    assert.equal(r.stub.runId, "synthetic-fix-1");
    assert.equal(r.stub.payday, TODAY); // make-up pay is wages on the day it is paid
  }
  assert.equal(plan.records[0].stub.netCents, -actual[0].stub.netCents);
  assert.ok(plan.afterwards.some((t) => t.kind === "PAY_STAFF"));
  assert.ok(plan.taxChange.find((t) => t.agency === "IRS_941")!.cents > 0);
});

test("underpaid across a yearly cap: later paychecks are re-figured so year-to-date matches the correct history", () => {
  for (const trackTaxes of [false, true]) {
    // 3,000 + 3,000 + 3,000 crosses the federal unemployment wage cap on the third paycheck.
    const actual = history([3000_00, 3000_00, 3000_00], { trackTaxes });
    const plan = planUnderpaidFix({ run: run(actual[0]), fixes: [{ original: actual[0], corrected: corrected(actual[0], 3500_00), later: actual.slice(1) }], correctionRunId: "synthetic-fix-2", filed: NOT_FILED, today: "2027-06-28", paymentSpeed: { method: "CHECK" }, bankCalendar: CALENDAR });
    assert.equal(plan.ok, true, JSON.stringify(plan.blocks));
    const right = history([3500_00, 3000_00, 3000_00], { trackTaxes });
    const got = totalsOf(allPay(actual, plan));
    const want = totalsOf(right.map((r) => r.stub));
    assert.deepEqual(got, want);
    // The naive "difference only" answer would have been wrong: the third paycheck's unemployment tax changed.
    assert.ok(plan.records.some((r) => r.originalStubId === "synthetic-stub-3"));
    assert.notEqual(want.taxCents.FUTA, totalsOf(actual.map((a) => a.stub)).taxCents.FUTA + calculatePay({ ...actual[0].input, earnings: [{ kind: "REGULAR", hours: null, cents: 500_00 }] }).employerTaxes.find((l) => l.code === "FUTA")!.cents);
    // The employee is owed the change in take-home pay across all of it.
    assert.equal(plan.payToStaff[0].cents, want.netCents - totalsOf(actual.map((a) => a.stub)).netCents);
  }
});

test("underpaid: blocks when not underpaid, when nothing changed, when saved details do not reproduce, and across years", () => {
  const actual = history([2000_00]);
  const base = { run: run(actual[0]), correctionRunId: "synthetic-fix-3", filed: NOT_FILED, today: TODAY, paymentSpeed: { method: "CHECK" as const }, bankCalendar: CALENDAR };
  assert.deepEqual(codes(planUnderpaidFix({ ...base, fixes: [{ original: actual[0], corrected: corrected(actual[0], 1500_00), later: [] }] }).blocks), ["NOT_UNDERPAID"]);
  assert.deepEqual(codes(planUnderpaidFix({ ...base, fixes: [{ original: actual[0], corrected: corrected(actual[0], 2000_00), later: [] }] }).blocks), ["NOTHING_CHANGED"]);
  const tampered = { ...actual[0], stub: { ...actual[0].stub, netCents: actual[0].stub.netCents + 1 } };
  const blocked = planUnderpaidFix({ ...base, fixes: [{ original: tampered, corrected: corrected(actual[0], 2300_00), later: [] }] });
  assert.deepEqual(codes(blocked.blocks), ["CANNOT_REPRODUCE"]);
  assert.equal(blocked.records.length, 0);
  const moved = { ...corrected(actual[0], 2300_00), yearToDate: { ...actual[0].input.yearToDate, grossCents: 1 } };
  assert.deepEqual(codes(planUnderpaidFix({ ...base, fixes: [{ original: actual[0], corrected: moved, later: [] }] }).blocks), ["YTD_CHANGED"]);
});

test("overpaid, same year, repaid by the person: totals equal the correct run; records land in the original quarter", () => {
  const actual = history([2600_00, 2000_00]);
  const plan = planOverpaidFix({ run: run(actual[0]), fix: { original: actual[0], corrected: corrected(actual[0], 2000_00), later: actual.slice(1) }, correctionRunId: "synthetic-fix-4", filed: { quarters: ["2027-Q2"], years: [] }, today: "2027-07-12", method: "REPAYMENT", repaymentDate: "2027-07-15" });
  assert.equal(plan.ok, true);
  const right = history([2000_00, 2000_00]);
  assert.deepEqual(totalsOf(allPay(actual, plan)), totalsOf(right.map((r) => r.stub)));
  assert.equal(plan.recoverFromStaff[0].cents, actual[0].stub.netCents - right[0].stub.netCents);
  assert.ok(plan.records.every((r) => r.stub.payday === actual[0].stub.payday));
  assert.ok(plan.taxChange.every((t) => t.cents < 0));
  const amended = plan.afterwards.find((t) => t.kind === "AMENDED_FILING")!;
  assert.ok(amended.forms.includes("Form 941-X"));
  assert.ok(plan.afterwards.some((t) => t.kind === "JOURNAL_REVERSAL"));
});

test("overpaid, taken from the next paycheck: Colorado's conditions are all required", () => {
  const actual = history([2600_00]);
  const next = { payday: "2027-06-25", periodStart: "2027-06-07", periodEnd: "2027-06-20", grossCents: 2000_00, netBeforeRecoveryCents: 1600_00, hoursWorked: 80 };
  const base = { run: run(actual[0]), fix: { original: actual[0], corrected: corrected(actual[0], 2000_00), later: [] }, correctionRunId: "synthetic-fix-5", filed: NOT_FILED, today: TODAY, method: "NEXT_PAYCHECK" as const, nextPaycheck: next, minimumWage: { centsPerHour: 1500, source: "Synthetic" } };
  assert.deepEqual(codes(planOverpaidFix(base).blocks), ["NO_WRITTEN_AGREEMENT", "NO_WRITTEN_NOTICE"]);
  // Notice given inside the pay period the money would come from: not allowed.
  assert.deepEqual(codes(planOverpaidFix({ ...base, writtenAgreementOnFile: true, writtenAgreementSignedOn: "2027-06-08", writtenNoticeGivenOn: "2027-06-08" }).blocks), ["SAME_PERIOD_AS_NOTICE"]);
  // The agreement must come after the notice that says how much, and before the payday.
  const signed = (on: string | null) => codes(planOverpaidFix({ ...base, writtenAgreementOnFile: true, writtenAgreementSignedOn: on, writtenNoticeGivenOn: "2027-06-04" }).blocks);
  assert.deepEqual([signed("2027-06-03"), signed(null), signed("2027-06-25"), signed("2027-06-07")], [["AGREEMENT_BEFORE_NOTICE"], ["NO_AGREEMENT_DATE"], ["AGREEMENT_AFTER_PAYDAY"], []]);
  const ok = planOverpaidFix({ ...base, writtenAgreementOnFile: true, writtenAgreementSignedOn: "2027-06-04", writtenNoticeGivenOn: "2027-06-04" });
  assert.equal(ok.ok, true);
  assert.equal(ok.recovery!.takeCents, ok.recoverFromStaff[0].cents);
  assert.equal(ok.recovery!.leftCents, 0);
  assert.deepEqual(ok.recovery!.deduction!.lowers, []); // after-tax: the records already corrected the taxes
  assert.equal(planOverpaidFix({ ...base, writtenAgreementOnFile: true, writtenAgreementSignedOn: "2027-06-04", writtenNoticeGivenOn: "2027-06-04" }).records.length, 2);
});

test("overpayment recovery limits: never below minimum wage, never more than take-home pay", () => {
  const paycheck = { payday: "2027-06-25", periodStart: "2027-06-07", periodEnd: "2027-06-20", grossCents: 1300_00, netBeforeRecoveryCents: 1050_00, hoursWorked: 80 };
  const wage = { centsPerHour: 1500, source: "Synthetic" };
  // Minimum wage for 80 hours is 1,200, so only 100 of gross pay is free to take.
  const limited = overpaymentRecoveryLimit({ owedCents: 400_00, paycheck, minimumWage: wage, label: "Synthetic Person 1" });
  assert.deepEqual([limited.takeCents, limited.leftCents, limited.limitedBy], [100_00, 300_00, "MINIMUM_WAGE"]);
  const atFloor = overpaymentRecoveryLimit({ owedCents: 400_00, paycheck: { ...paycheck, grossCents: 1200_00 }, minimumWage: wage, label: "Synthetic Person 1" });
  assert.deepEqual([atFloor.takeCents, atFloor.deduction], [0, null]);
  const small = overpaymentRecoveryLimit({ owedCents: 50_00, paycheck, minimumWage: wage, label: "Synthetic Person 1" });
  assert.deepEqual([small.takeCents, small.leftCents, small.limitedBy], [50_00, 0, "NOTHING"]);
  const byNet = overpaymentRecoveryLimit({ owedCents: 5000_00, paycheck: { ...paycheck, grossCents: 4000_00, netBeforeRecoveryCents: 900_00, hoursWorked: 10 }, minimumWage: wage, label: "Synthetic Person 1" });
  assert.deepEqual([byNet.takeCents, byNet.leftCents, byNet.limitedBy], [900_00, 4100_00, "TAKE_HOME_PAY"]);

  const actual = history([2600_00]);
  const plan = planOverpaidFix({ run: run(actual[0]), fix: { original: actual[0], corrected: corrected(actual[0], 2000_00), later: [] }, correctionRunId: "synthetic-fix-6", filed: NOT_FILED, today: TODAY, method: "NEXT_PAYCHECK", nextPaycheck: paycheck, minimumWage: wage, writtenAgreementOnFile: true, writtenAgreementSignedOn: "2027-06-04", writtenNoticeGivenOn: "2027-06-04" });
  assert.equal(plan.ok, true);
  assert.equal(plan.recovery!.takeCents, 100_00);
  assert.ok(codes(plan.warnings).includes("LIMITED_BY_MINIMUM_WAGE"));
  assert.ok(codes(plan.warnings).includes("FINISH_THIS_YEAR"));
});

test("overpaid, repaid in a later year: nothing is recorded and it is marked for the CPA", () => {
  const actual = history([2600_00]);
  const plan = planOverpaidFix({ run: run(actual[0]), fix: { original: actual[0], corrected: corrected(actual[0], 2000_00), later: [] }, correctionRunId: "synthetic-fix-7", filed: NOT_FILED, today: "2027-12-20", method: "REPAYMENT", repaymentDate: "2028-01-10" });
  assert.equal(plan.markForCpa, true);
  assert.equal(plan.records.length, 0);
  assert.ok(codes(plan.warnings).includes("LATER_YEAR_REPAYMENT"));
  const cpa = plan.afterwards.find((t) => t.kind === "CPA_REVIEW")!;
  assert.deepEqual(cpa.forms, ["Form 941-X", "Form W-2c", "Form W-3c"]);
  assert.match(cpa.what, /never box 1/);
});

test("wrong payment method or account: same take-home pay again, no tax change", () => {
  const actual = history([2000_00]);
  const request = { stub: actual[0].stub, label: "Synthetic Person 1", originalStatus: "RETURNED" as const, moneyReachedPerson: "NO" as const, newMethod: "ACH" as const, newAccount: { accountId: "synthetic-account-2", last4: "0002", fingerprint: "synthetic-fingerprint-2" }, reissueNumber: 1 };
  const base = { run: run(actual[0], { paymentStatuses: ["RETURNED"] }), today: TODAY, paymentSpeed: { method: "ACH" as const, bankingDaysNeeded: 1 }, bankCalendar: CALENDAR };
  const plan = planReissue({ ...base, requests: [request] });
  assert.equal(plan.ok, true);
  assert.equal(plan.reissues[0].amountCents, actual[0].stub.netCents);
  assert.equal(plan.reissues[0].keyPart, "synthetic-stub-1:reissue-1");
  assert.equal(plan.reissues[0].effectiveDate, "2027-06-08");
  assert.deepEqual([plan.records.length, plan.taxChange.length, plan.payInputs.length], [0, 0, 0]);
  assert.equal(plan.applies.payrollTaxes, false);
  // Sent to the wrong place and not back yet: pay again now, and chase the first payment.
  const out = planReissue({ ...base, requests: [{ ...request, originalStatus: "SETTLED", newMethod: "CHECK", newAccount: null }] });
  assert.equal(out.ok, true);
  assert.ok(out.afterwards.some((t) => t.kind === "RECOVER_MONEY"));
  assert.deepEqual(codes(planReissue({ ...base, requests: [{ ...request, moneyReachedPerson: "YES" }] }).blocks), ["ALREADY_PAID"]);
  assert.deepEqual(codes(planReissue({ ...base, requests: [{ ...request, moneyReachedPerson: "UNSURE" }] }).blocks), ["FIND_OUT_FIRST"]);
  assert.deepEqual(codes(planReissue({ ...base, requests: [{ ...request, newAccount: null }] }).blocks), ["NO_ACCOUNT"]);
});

test("cancel a run not yet sent: every paycheck reversed, nothing to collect; refuses once sent", () => {
  const actual = history([2000_00]);
  const input = { run: run(actual[0], { paymentStatuses: ["APPROVED"], journalPosted: false }), paychecks: [actual[0]], laterByStaff: {}, correctionRunId: "synthetic-fix-8", filed: NOT_FILED, today: TODAY, reason: "Synthetic: wrong period picked" };
  const plan = planCancelRun(input);
  assert.equal(plan.ok, true);
  const t = totalsOf(allPay(actual, plan));
  assert.deepEqual([t.grossCents, t.netCents, ...Object.values(t.taxCents), ...Object.values(t.taxableWagesCents)].filter((v) => v !== 0), []);
  assert.equal(plan.recoverFromStaff.length, 0);
  assert.ok(plan.afterwards.some((x) => x.kind === "CANCEL_PAYMENT"));
  assert.deepEqual(codes(planCancelRun({ ...input, run: run(actual[0]) }).blocks), ["ALREADY_SENT"]);
  assert.deepEqual(codes(planCancelRun({ ...input, reason: " " }).blocks), ["NO_REASON"]);
});

test("reverse a run already sent: full negative run, money to recover, amended forms named, later paychecks re-figured", () => {
  const actual = history([3000_00, 3000_00, 3000_00]);
  const input = { run: run(actual[0], { taxDepositsPaid: true }), paychecks: [actual[0]], laterByStaff: { "synthetic-staff-1": actual.slice(1) }, correctionRunId: "synthetic-fix-9", filed: { quarters: ["2027-Q2"], years: [2027] }, today: "2027-07-12", reason: "Synthetic: run was a duplicate" };
  const plan = planReverseRun(input);
  assert.equal(plan.ok, true, JSON.stringify(plan.blocks));
  // As if the first run never happened.
  const right = history([3000_00, 3000_00]);
  const got = totalsOf(allPay(actual, plan));
  const want = totalsOf(right.map((r) => r.stub));
  assert.deepEqual(got, want);
  assert.equal(plan.recoverFromStaff[0].cents, totalsOf(actual.map((a) => a.stub)).netCents - want.netCents);
  const forms = plan.afterwards.filter((x) => x.kind === "AMENDED_FILING").flatMap((x) => x.forms);
  for (const f of ["Form 941-X", "Form W-2c", "Form W-3c", "Form 940 (amended)"]) assert.ok(forms.includes(f), f);
  assert.ok(plan.afterwards.some((x) => x.kind === "RECOVER_MONEY"));
  assert.ok(plan.afterwards.some((x) => x.kind === "CPA_REVIEW"));
  assert.ok(codes(plan.warnings).includes("MONEY_ALREADY_OUT"));

  assert.deepEqual(codes(planReverseRun({ ...input, run: run(actual[0], { paymentStatuses: ["APPROVED"] }) }).blocks), ["NOT_SENT"]);
});

test("reverse a run after its year has ended: refused and sent to the CPA", () => {
  const actual = history([3000_00]);
  const plan = planReverseRun({ run: run(actual[0]), paychecks: [actual[0]], laterByStaff: {}, correctionRunId: "synthetic-fix-10", filed: NOT_FILED, today: "2028-01-10", reason: "Synthetic" });
  assert.deepEqual(codes(plan.blocks), ["DIFFERENT_YEAR"]);
  assert.equal(plan.markForCpa, true);
  assert.equal(plan.records.length, 0);
  assert.match(plan.blocks[0].fix ?? "", /Form 941-X and Form W-2c and Form W-3c/);
});

test("journals: a correction reverses the original entry and posts a replacement, never an edit", () => {
  const actual = history([2600_00]);
  const mapping = suggestedMapping();
  const originalEntry = journalForRun([actual[0].stub], mapping);
  const plan = planOverpaidFix({ run: run(actual[0]), fix: { original: actual[0], corrected: corrected(actual[0], 2000_00), later: [] }, correctionRunId: "synthetic-fix-11", filed: NOT_FILED, today: TODAY, method: "REPAYMENT", repaymentDate: TODAY });
  const replacementStub = { ...plan.records.find((r) => r.role === "REPLACEMENT")!.stub, runId: actual[0].stub.runId };
  const j = correctionJournal({ originalEntry, date: TODAY, correctedRunStubs: [replacementStub], mapping });
  assert.equal(j.reversal.reverses, originalEntry.docNumber);
  assert.equal(j.replacement!.replaces, originalEntry.docNumber);
  assert.equal(j.replacement!.version, 2);
  assert.equal(correctionJournal({ originalEntry, date: TODAY, correctedRunStubs: [], mapping }).replacement, null);
});
