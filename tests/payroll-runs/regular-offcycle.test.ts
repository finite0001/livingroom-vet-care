// Synthetic data. Regular run, skip a run, off-cycle run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePlanned, offCycleDefaults, planOffCycleRun, planRegularRun, planSkipRun, runRulesFor } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import type { OffCycleInput } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { CALENDAR, codes, EMPLOYER, staff, TODAY } from "./helpers.ts";

test("rules: a year with no table throws", () => {
  assert.equal(runRulesFor("2027-05-14").year, 2027);
  assert.throws(() => runRulesFor("2028-01-07"), /pay rules for 2028 are not in the app yet/);
  assert.throws(() => runRulesFor("soon"), /date like/);
});

test("regular run: one paycheck per person, all deductions, calculable", () => {
  const plan = planRegularRun({
    periodStart: "2027-05-24", periodEnd: "2027-06-06", payday: "2027-06-11", employer: EMPLOYER,
    staff: [
      { ...staff("synthetic-staff-1", { regularDeductions: [{ kind: "GARNISHMENT", label: "Synthetic order", cents: 50_00, lowers: [], noPercentageLimit: true }] }), earnings: [{ kind: "REGULAR", hours: 80, cents: 2000_00 }], reimbursementCents: 25_00 },
      { ...staff("synthetic-staff-2"), earnings: [{ kind: "SALARY", hours: null, cents: 3000_00 }, { kind: "BONUS", hours: null, cents: 100_00 }], reimbursementCents: 0 },
    ],
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.payInputs.length, 2);
  assert.equal(plan.payInputs[0].input.deductions[0].kind, "GARNISHMENT");
  for (const p of plan.payInputs) assert.ok(calculatePlanned(p).netCents > 0);
  assert.ok(plan.steps.length > 0 && plan.afterwards.some((t) => t.kind === "PAY_STAFF"));
});

test("regular run: blocks an empty run and a duplicate; warns on a late payday", () => {
  const empty = planRegularRun({ periodStart: "2027-05-24", periodEnd: "2027-06-06", payday: "2027-06-11", employer: EMPLOYER, staff: [] });
  assert.deepEqual(codes(empty.blocks), ["NOBODY_TO_PAY"]);
  const one = { ...staff(), earnings: [{ kind: "REGULAR" as const, hours: 80, cents: 2000_00 }], reimbursementCents: 0 };
  const twice = planRegularRun({ periodStart: "2027-05-24", periodEnd: "2027-06-06", payday: "2027-06-18", employer: EMPLOYER, staff: [one, one] });
  assert.ok(codes(twice.blocks).includes("LISTED_TWICE"));
  assert.ok(codes(twice.warnings).includes("PAYDAY_LATE")); // more than 10 days after the period closes
});

test("skip a run: records the reason when nobody is owed", () => {
  const plan = planSkipRun({ periodStart: "2027-05-24", periodEnd: "2027-06-06", payday: "2027-06-11", reason: " Clinic not open yet ", work: [{ staffId: "synthetic-staff-1", label: "Synthetic Person 1", unpaidHours: 0, unpaidCents: 0 }] });
  assert.equal(plan.ok, true);
  assert.equal(plan.record?.reason, "Clinic not open yet");
  assert.equal(plan.payInputs.length, 0);
});

test("skip a run: refuses when anyone has unpaid hours, and when no reason is given", () => {
  const plan = planSkipRun({ periodStart: "2027-05-24", periodEnd: "2027-06-06", payday: "2027-06-11", reason: "", work: [{ staffId: "synthetic-staff-1", label: "Synthetic Person 1", unpaidHours: 6.5, unpaidCents: 0 }, { staffId: "synthetic-staff-2", label: "Synthetic Person 2", unpaidHours: 0, unpaidCents: 1500_00 }] });
  assert.equal(plan.ok, false);
  assert.deepEqual(codes(plan.blocks), ["NO_REASON", "UNPAID_WORK", "UNPAID_WORK"]);
  assert.equal(plan.record, null);
});

function offCycle(over: Partial<OffCycleInput> = {}): OffCycleInput {
  return {
    reason: "OTHER", otherType: "MISSED_WAGES",
    people: [{ ...staff("synthetic-staff-1", { regularDeductions: [
      { kind: "RETIREMENT_PRETAX", label: "Synthetic plan", cents: 100_00, lowers: ["FIT", "CO_SIT"] },
      { kind: "OTHER_POSTTAX", label: "Synthetic uniform", cents: 10_00, lowers: [] },
    ] }), earnings: [{ kind: "REGULAR", hours: 40, cents: 1000_00 }], reimbursementCents: 0 }],
    workPeriod: { periodStart: "2027-05-24", periodEnd: "2027-06-06", regular: true },
    today: TODAY, paymentSpeed: { method: "ACH", bankingDaysNeeded: 2 }, bankCalendar: CALENDAR, employer: EMPLOYER,
    ...over,
  };
}

test("off-cycle: earliest payday follows the payment speed and skips the bank holiday", () => {
  const plan = planOffCycleRun(offCycle());
  assert.equal(plan.ok, true);
  assert.equal(plan.earliestPayday, "2027-06-10"); // Mon + 2 banking days, Wed is a (synthetic) holiday
  assert.equal(plan.payday, "2027-06-10");
  assert.equal(planOffCycleRun(offCycle({ paymentSpeed: { method: "CHECK" } })).payday, TODAY);
  const tooSoon = planOffCycleRun(offCycle({ payday: "2027-06-08" }));
  assert.deepEqual(codes(tooSoon.blocks), ["PAYDAY_TOO_SOON"]);
  assert.match(tooSoon.blocks[0].fix ?? "", /check/);
});

test("off-cycle: defaults per reason, and the switches override them", () => {
  assert.deepEqual([offCycleDefaults("FIX_MISTAKE", null).benefits, offCycleDefaults("EXTRA_PAY", null).benefits, offCycleDefaults("OTHER", "MISSED_WAGES").benefits], [false, false, true]);
  const missed = planOffCycleRun(offCycle());
  assert.equal(missed.payInputs[0].input.deductions.length, 2);
  const fixes = { runId: "synthetic-run", stubIds: ["synthetic-stub"] };
  const fix = planOffCycleRun(offCycle({ reason: "FIX_MISTAKE", otherType: null, fixes }));
  assert.equal(fix.payInputs[0].input.deductions.length, 0);
  const fixWithBenefits = planOffCycleRun(offCycle({ reason: "FIX_MISTAKE", otherType: null, fixes, applyBenefits: true }));
  assert.deepEqual(fixWithBenefits.payInputs[0].input.deductions.map((d) => d.kind), ["RETIREMENT_PRETAX"]);
  assert.ok(fix.name.startsWith("Make-up pay"));
  // Make-up pay names the paycheck that was short.
  assert.deepEqual(codes(planOffCycleRun(offCycle({ reason: "FIX_MISTAKE", otherType: null })).blocks), ["NO_ORIGINAL_PAYCHECK"]);
  assert.equal(planOffCycleRun(offCycle({ name: "Synthetic name" })).name, "Synthetic name");
  assert.ok(missed.questions.some((q) => q.id === "applyBenefits" && q.defaultValue === "yes"));
});

test("off-cycle: reimbursement has no taxes and refuses wages", () => {
  const person = { ...staff(), earnings: [], reimbursementCents: 84_20 };
  const plan = planOffCycleRun(offCycle({ otherType: "REIMBURSEMENT", people: [person] }));
  assert.equal(plan.ok, true);
  assert.equal(plan.applies.payrollTaxes, false);
  const r = calculatePlanned(plan.payInputs[0]);
  assert.equal(r.netCents, 84_20);
  assert.equal(r.employeeTaxes.reduce((s, l) => s + l.cents, 0), 0);
  assert.ok(!plan.afterwards.some((t) => t.kind === "TAX_DEPOSIT"));
  const withWages = planOffCycleRun(offCycle({ otherType: "REIMBURSEMENT" }));
  assert.deepEqual(codes(withWages.blocks), ["WAGES_ON_REIMBURSEMENT"]);
});

test("off-cycle: blocks a period over a year ahead, a missing type, nobody, and an unsigned advance", () => {
  assert.deepEqual(codes(planOffCycleRun(offCycle({ workPeriod: { periodStart: "2028-06-01", periodEnd: "2028-06-08", regular: false } })).blocks), ["PERIOD_TOO_FAR_AHEAD"]);
  assert.equal(planOffCycleRun(offCycle({ workPeriod: { periodStart: "2028-05-01", periodEnd: "2028-06-06", regular: false } })).ok, true); // exactly a year ahead
  assert.deepEqual(codes(planOffCycleRun(offCycle({ otherType: null })).blocks), ["NO_TYPE"]);
  assert.deepEqual(codes(planOffCycleRun(offCycle({ people: [] })).blocks), ["NOBODY_TO_PAY"]);
  assert.deepEqual(codes(planOffCycleRun(offCycle({ otherType: "ADVANCE" })).blocks), ["ADVANCE_NEEDS_AGREEMENT"]);
  const advance = planOffCycleRun(offCycle({ otherType: "ADVANCE", advanceAgreementSigned: true }));
  assert.equal(advance.ok, true);
  assert.ok(advance.afterwards.some((t) => t.kind === "CPA_REVIEW"));
});

test("off-cycle: a garnishment is never copied; the amount must be entered", () => {
  const withOrder = staff("synthetic-staff-1", { regularDeductions: [{ kind: "GARNISHMENT", label: "Synthetic order", cents: 75_00, lowers: [] }] });
  const base = { ...withOrder, earnings: [{ kind: "REGULAR" as const, hours: 40, cents: 1000_00 }], reimbursementCents: 0 };
  const unset = planOffCycleRun(offCycle({ people: [base] }));
  assert.ok(codes(unset.warnings).includes("GARNISHMENT_NOT_SET"));
  assert.equal(unset.payInputs[0].input.deductions.length, 0);
  const set = planOffCycleRun(offCycle({ people: [{ ...base, garnishmentCents: 40_00 }] }));
  assert.deepEqual(set.payInputs[0].input.deductions.map((d) => d.cents), [40_00]);
  // The order's own answer about its limit goes with the amount; with none, the paycheck is refused.
  assert.throws(() => calculatePlanned(set.payInputs[0]), /no percentage limit on file/);
  const order = withOrder.regularDeductions[0];
  const taken = (regularDeductions: (typeof order)[]) => planOffCycleRun(offCycle({ people: [{ ...base, regularDeductions, garnishmentCents: 40_00 }] })).payInputs[0].input.deductions[0];
  const limits = (d: typeof order) => [d.maxDisposableBasisPoints, d.noPercentageLimit];
  assert.deepEqual(limits(taken([{ ...order, maxDisposableBasisPoints: 1000 }, { ...order, maxDisposableBasisPoints: 2500 }])), [2500, undefined]);
  assert.deepEqual(limits(taken([{ ...order, maxDisposableBasisPoints: 1000 }, { ...order, noPercentageLimit: true }])), [undefined, true]);
  assert.deepEqual(limits(taken([{ ...order, noPercentageLimit: true }, order])), [undefined, undefined]);
});

test("off-cycle: a bonus-only extra pay needs the last regular paycheck", () => {
  const person = { ...staff(), earnings: [{ kind: "BONUS" as const, hours: null, cents: 500_00 }], reimbursementCents: 0 };
  const none = planOffCycleRun(offCycle({ reason: "EXTRA_PAY", otherType: null, people: [person] }));
  assert.deepEqual(codes(none.blocks), ["NO_REGULAR_PAY_TO_COMBINE"]);
  const ok = planOffCycleRun(offCycle({ reason: "EXTRA_PAY", otherType: null, people: [{ ...person, lastRegularPay: { fitTaxableWagesCents: 2000_00, fitWithheldCents: 150_00 } }] }));
  assert.equal(ok.ok, true);
  assert.equal(ok.payInputs[0].fitMethod, "AGGREGATE");
  assert.ok(calculatePlanned(ok.payInputs[0]).netCents > 0);
});
