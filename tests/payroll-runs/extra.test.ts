// Synthetic data. Extra pay: tax methods, gross-up, overtime top-up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import { grossUpToNet, hadIncomeTaxWithheld, overtimeTopUp, planExtraPayRun, priorRegularFrom } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import type { ExtraPayInput, ExtraPayPerson } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { approve, CALENDAR, codes, EMPLOYER, payInput, staff, TODAY } from "./helpers.ts";

const lastRegular = approve(payInput(2000_00), "synthetic-stub-1", "synthetic-run-1");

function person(over: Partial<ExtraPayPerson> = {}): ExtraPayPerson {
  return {
    ...staff("synthetic-staff-1"),
    amount: { kind: "GROSS", cents: 1000_00 },
    lastRegularPay: priorRegularFrom(lastRegular.stub),
    incomeTaxWithheldFromRegularWagesThisOrLastYear: hadIncomeTaxWithheld([lastRegular.stub]),
    earnsOvertime: false,
    ...over,
  };
}

function run(over: Partial<ExtraPayInput> = {}): ExtraPayInput {
  return {
    payType: "BONUS", discretionary: true, people: [person()],
    workPeriod: { periodStart: "2027-05-24", periodEnd: "2027-06-06", regular: true },
    today: TODAY, paymentSpeed: { method: "CHECK" }, bankCalendar: CALENDAR, employer: EMPLOYER,
    ...over,
  };
}

const fit = (r: { employeeTaxes: { code: string; cents: number }[] }) => r.employeeTaxes.find((l) => l.code === "FIT")!.cents;

test("extra pay: default is together with regular pay, and matches the engine's aggregate method", () => {
  const plan = planExtraPayRun(run());
  assert.equal(plan.ok, true);
  assert.equal(plan.taxMethod, "AGGREGATE");
  assert.equal(plan.payInputs[0].fitMethod, "AGGREGATE");
  // Tax on (2,000 + 1,000) as one payment, less the tax already taken from the 2,000.
  const together = calculatePay(payInput(3000_00));
  assert.equal(fit(plan.lines[0].result), fit(together) - fit(lastRegular.stub));
  assert.equal(plan.applies.benefits, false);
  assert.equal(plan.flatRateAllowed, true);
});

test("extra pay: flat rate only when the IRS condition is met", () => {
  const flat = planExtraPayRun(run({ taxMethod: "FLAT" }));
  assert.equal(flat.ok, true);
  assert.equal(flat.payInputs[0].fitMethod, "FLAT_SUPPLEMENTAL");
  assert.equal(fit(flat.lines[0].result), 220_00); // the engine's flat rate on 1,000
  const notAllowed = planExtraPayRun(run({ taxMethod: "FLAT", people: [person({ incomeTaxWithheldFromRegularWagesThisOrLastYear: false })] }));
  assert.deepEqual(codes(notAllowed.blocks), ["FLAT_RATE_NOT_ALLOWED"]);
  assert.equal(notAllowed.flatRateAllowed, false);
  assert.ok(!notAllowed.questions.find((q) => q.id === "taxMethod")!.choices!.some((c) => c.value === "FLAT"));
});

test("extra pay: no earlier regular paycheck blocks the aggregate method", () => {
  const plan = planExtraPayRun(run({ people: [person({ lastRegularPay: null })] }));
  assert.deepEqual(codes(plan.blocks), ["NO_REGULAR_PAY_TO_COMBINE"]);
});

test("gross-up: the take-home amount is hit to the cent, for both methods and odd amounts", () => {
  for (const taxMethod of ["AGGREGATE", "FLAT"] as const) {
    for (const target of [1000_00, 750_01, 123_45, 2499_99]) {
      const plan = planExtraPayRun(run({ taxMethod, people: [person({ amount: { kind: "NET", cents: target } })] }));
      assert.equal(plan.ok, true, `${taxMethod} ${target}`);
      const line = plan.lines[0];
      assert.equal(line.result.netCents, target);
      assert.equal(line.grossedUpFromNetCents, target);
      assert.ok(line.grossCents > target);
      // The stored input reproduces it.
      assert.equal(calculatePay(plan.payInputs[0].input, plan.payInputs[0].options).netCents, target);
    }
  }
});

test("gross-up: fails clearly when it cannot converge", () => {
  const stopped = planExtraPayRun(run({ people: [person({ amount: { kind: "NET", cents: 1000_00 } })], grossUp: { maxIterations: 2 } }));
  assert.deepEqual(codes(stopped.blocks), ["GROSS_UP_FAILED"]);
  assert.match(stopped.blocks[0].message, /Could not find a gross amount that nets exactly \$1,000\.00/);
  assert.equal(stopped.lines.length, 0);

  // A net that only ever lands on even cents can never equal an odd target.
  const never = grossUpToNet(1001, (g) => Math.floor((g * 7) / 20) * 2, { maxIterations: 300 });
  assert.equal(never.ok, false);
  if (!never.ok) {
    assert.equal(never.reason, "NO_EXACT_GROSS");
    assert.ok(Math.abs(never.closestNetCents! - 1001) === 1);
  }
  const tooHigh = grossUpToNet(1000_00, (g) => Math.floor(g / 10));
  assert.equal(tooHigh.ok === false && tooHigh.reason, "OVER_LIMIT");
  const bad = grossUpToNet(0, (g) => g);
  assert.equal(bad.ok === false && bad.reason, "BAD_TARGET");
  // A net that steps back by a dollar now and then (as Colorado rounding does) still converges.
  const steps = grossUpToNet(70_000, (g) => g - Math.floor(g / 5) - Math.round(g / 2300) * 100);
  assert.equal(steps.ok && steps.netCents, 70_000);
});

test("overtime top-up: a promised bonus raises the overtime rate for the weeks it covers", () => {
  const weeks = [
    { weekStart: "2027-05-24", hourlyRateCents: 2000, totalHoursWorked: 45, overtimeHours: 5, federalOvertimeHours: 5 },
    { weekStart: "2027-05-31", hourlyRateCents: 2000, totalHoursWorked: 40, overtimeHours: 0, federalOvertimeHours: 0 },
  ];
  // 200 over two weeks = 100 a week. Week 1: 100 / 45 hours x 0.5 x 5 overtime hours = 5.56.
  const even = overtimeTopUp(200_00, weeks, "EQUAL_PER_WEEK");
  assert.deepEqual(even.weeks.map((w) => [w.bonusShareCents, w.topUpCents]), [[100_00, 5_56], [100_00, 0]]);
  assert.equal(even.totalCents, 5_56);
  // By hour: week 1 gets 200 x 45/85 = 105.88; 105.88 / 45 x 0.5 x 5 = 5.88.
  const byHour = overtimeTopUp(200_00, weeks, "EQUAL_PER_HOUR");
  assert.deepEqual(byHour.weeks.map((w) => w.bonusShareCents), [105_88, 94_12]);
  assert.equal(byHour.totalCents, 5_88);
  assert.throws(() => overtimeTopUp(200_00, weeks, "BY_WEEK"), /do not add up/);

  const plan = planExtraPayRun(run({ discretionary: false, people: [person({ earnsOvertime: true, weeks, amount: { kind: "GROSS", cents: 200_00 } })] }));
  assert.equal(plan.ok, true);
  assert.equal(plan.lines[0].overtimeTopUp?.totalCents, 5_56);
  assert.deepEqual(plan.payInputs[0].input.earnings.map((e) => [e.kind, e.cents]), [["BONUS", 200_00], ["OVERTIME_PREMIUM_FLSA", 5_56]]);
  assert.ok(codes(plan.warnings).includes("OVERTIME_TOP_UP"));
  assert.equal(plan.lines[0].result.grossCents, 205_56);

  // A surprise gift does not count toward overtime.
  const gift = planExtraPayRun(run({ discretionary: true, people: [person({ earnsOvertime: true, weeks, amount: { kind: "GROSS", cents: 200_00 } })] }));
  assert.equal(gift.lines[0].overtimeTopUp, null);
  // Promised pay to someone who earns overtime cannot go out without the weeks.
  const missing = planExtraPayRun(run({ discretionary: false, people: [person({ earnsOvertime: true })] }));
  assert.deepEqual(codes(missing.blocks), ["OVERTIME_WEEKS_NEEDED"]);
});

test("gross-up with an overtime top-up still lands on the take-home amount", () => {
  const weeks = [{ weekStart: "2027-05-24", hourlyRateCents: 2000, totalHoursWorked: 45, overtimeHours: 5, federalOvertimeHours: 5 }];
  const plan = planExtraPayRun(run({ taxMethod: "FLAT", discretionary: false, people: [person({ earnsOvertime: true, weeks, amount: { kind: "NET", cents: 500_00 } })] }));
  assert.equal(plan.ok, true);
  assert.equal(plan.lines[0].result.netCents, 500_00);
  assert.ok(plan.lines[0].overtimeTopUp!.totalCents > 0);
});

test("extra pay: blocks a zero amount and a payday the bank cannot meet", () => {
  assert.deepEqual(codes(planExtraPayRun(run({ people: [person({ amount: { kind: "GROSS", cents: 0 } })] })).blocks), ["BAD_AMOUNT"]);
  assert.deepEqual(codes(planExtraPayRun(run({ paymentSpeed: { method: "ACH", bankingDaysNeeded: 2 }, payday: TODAY })).blocks), ["PAYDAY_TOO_SOON"]);
});
