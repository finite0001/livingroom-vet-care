import assert from "node:assert/strict";
import { test } from "node:test";
import { clinicCost, allSent, finishStep, fixFor, holdsApproval, toCents, todayInDenver, type FinishFacts } from "../../src/hub/features/payroll/run/model.ts";
import { bonusWeeks, guide, realChoice } from "../../src/hub/features/payroll/run/requests.ts";
import { linkedStub, statementOf, type StubRow } from "../../src/hub/features/payroll/stubs/model.ts";

const facts: FinishFacts = { kind: "REGULAR", approved: false, written: false, paymentsApproved: false, nothingToPay: false, fileMade: false, uploaded: false };

test("the finish flow moves one step at a time", () => {
  assert.equal(finishStep(facts), "APPROVE");
  assert.equal(finishStep({ ...facts, approved: true }), "LOCK");
  assert.equal(finishStep({ ...facts, approved: true, written: true }), "PAYMENTS");
  assert.equal(finishStep({ ...facts, approved: true, written: true, paymentsApproved: true }), "BANK_FILE");
  assert.equal(finishStep({ ...facts, approved: true, written: true, fileMade: true }), "BANK_FILE");
  assert.equal(finishStep({ ...facts, approved: true, written: true, fileMade: true, uploaded: true }), "DONE");
  assert.equal(finishStep({ ...facts, approved: true, written: true, nothingToPay: true }), "DONE");
  assert.equal(finishStep({ ...facts, kind: "SKIP" }), "APPROVE");
  assert.equal(finishStep({ ...facts, kind: "SKIP", approved: true }), "DONE");
});

test("paid partly by deposit and partly by check needs both said", () => {
  const file = (kind: string, status: string) => ({ kind, status });
  const both = ["ACH", "CHECK", "AGENCY_SITE"];
  assert.equal(allSent([file("BANK_FILE", "SENT")], both), false);
  assert.equal(allSent([file("BANK_FILE", "SENT"), file("CHECKS", "MADE")], both), false);
  assert.equal(allSent([file("BANK_FILE", "SENT"), file("CHECKS", "SENT")], both), true);
  assert.equal(allSent([file("BANK_FILE", "SENT")], ["ACH"]), true);
  assert.equal(allSent([file("BANK_FILE", "SENT"), file("CHECKS", "MADE")], undefined), false);
  assert.equal(allSent([], undefined), false);
});

test("cost, amounts, dates and fix links", () => {
  assert.equal(clinicCost({ people: 1, grossCents: 1000, employeeTaxCents: 100, deductionCents: 50, reimbursementCents: 20, netCents: 870, employerTaxCents: 80 }), 1100);
  assert.equal(toCents("$1,200.5"), 120050);
  assert.equal(toCents("12.345"), null);
  assert.equal(toCents("-4"), null);
  assert.equal(todayInDenver(new Date("2027-01-01T03:00:00Z")), "2026-12-31");
  assert.equal(fixFor("TWO_STEP_NEEDED")?.to, "/hub/account/two-step");
  assert.equal(fixFor("MISSING_ACCOUNT")?.to, "/hub/team/payroll/people-setup");
  assert.equal(fixFor("BANK_NOT_SET_UP")?.to, "/hub/team/payroll/setup");
  assert.equal(fixFor("NOT_APPROVED", "Approve this run first."), null);
  const problem = { code: "NEW_PAYEE", message: "", about: "a", blocking: true, reviewable: true, file: "BANK_FILE" };
  assert.equal(holdsApproval(problem), true);
  assert.equal(holdsApproval({ ...problem, reviewable: false }), false);
});

test("every kind of run shows the planner's own steps and questions", () => {
  for (const kind of ["OFF_CYCLE", "EXTRA_PAY", "FINAL_PAY", "FIRST_PAY", "US_CONTRACTOR", "NON_US_CONTRACTOR", "EXTERNAL_PAY", "SKIP"] as const) {
    const g = guide(kind);
    assert.ok(g.steps.length > 0, `${kind} steps`);
    assert.ok(g.questions.length > 0, `${kind} questions`);
  }
  const tax = (flatAllowed: boolean) => guide("EXTRA_PAY", { flatAllowed }).questions.find((q) => q.id === "taxMethod");
  assert.equal(realChoice(tax(false)), false);
  assert.equal(realChoice(tax(true)), true);
});

test("bonus weeks come from the pay period's hours", () => {
  const line = { staff_id: "a", week_from: "2027-01-03", basis: "HOURLY", amount_cents: 2000, worked_hours: 45, overtime_hours: 6 };
  assert.deepEqual(bonusWeeks([line, { ...line, staff_id: "b" }], "a"), [
    { weekStart: "2027-01-03", hourlyRateCents: 2000, totalHoursWorked: 45, overtimeHours: 6, federalOvertimeHours: 5 },
  ]);
});

const stub = (id: string, payday: string, extra: Partial<StubRow> = {}): StubRow => ({
  id, run_id: id, staff_id: "a", payday, superseded: false, run_kind: "REGULAR", correction_role: null, corrects_stub_id: null, corrected: false,
  content: {
    stubId: id, runId: id, staffId: "a", payday, periodStart: payday, periodEnd: payday,
    earnings: [
      { kind: "REGULAR", hours: 40, cents: 80000 },
      { kind: "OVERTIME_BASE", hours: 2, cents: 4000 },
      { kind: "OVERTIME_PREMIUM_FLSA", hours: 2, cents: 2000 },
    ],
    grossCents: 86000, deductions: [], employeeTaxes: [{ code: "FIT", taxableWagesCents: 86000, cents: 6000 }], employerTaxes: [],
    reimbursementCents: 0, netCents: 80000, tablesVersion: "synthetic", warnings: [],
  },
  ...extra,
});

test("a paystub shows hours worked once, the rate, and year-to-date without reversed runs", () => {
  const all = [stub("1", "2027-01-08"), stub("2", "2027-01-22"), stub("3", "2027-02-05"), stub("4", "2027-01-15", { superseded: true }), stub("5", "2026-12-25")];
  const s = statementOf(all[1], all);
  assert.equal(s.hoursWorked, 42);
  assert.equal(s.regularRateCents, 2000);
  assert.equal(s.gross.ytdCents, 172000);
  assert.equal(s.net.cents, 80000);
  assert.equal(s.taxes[0].ytdCents, 12000);
});

test("a corrected stub links to its correction and back", () => {
  const old = stub("1", "2027-01-08", { corrected: true });
  const fix = stub("2", "2027-01-22", { correction_role: "REPLACEMENT", corrects_stub_id: "1" });
  assert.equal(linkedStub(old, [old, fix])?.id, "2");
  assert.equal(linkedStub(fix, [old, fix])?.id, "1");
});

test("never Done while something is still to be paid or recorded", () => {
  const paid: FinishFacts = { kind: "REGULAR", approved: true, written: true, paymentsApproved: true, fileMade: true, nothingToPay: false, uploaded: true, outstanding: true };
  assert.equal(finishStep(paid), "BANK_FILE");
  assert.equal(finishStep({ ...paid, fileMade: false, nothingToPay: true, uploaded: false }), "BANK_FILE");
  assert.equal(finishStep({ ...paid, outstanding: false }), "DONE");
});
