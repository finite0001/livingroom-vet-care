// Synthetic data. Final pay and first pay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePlanned, planFinalPay, planFirstPay, prorateSalary } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import type { FinalPayInput } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { CALENDAR, codes, EMPLOYER, staff, TODAY } from "./helpers.ts";

function finalPay(over: Partial<FinalPayInput> = {}): FinalPayInput {
  return {
    person: staff(), separation: "EMPLOYER_ENDED", lastDayWorked: TODAY, today: TODAY, nextRegularPayday: "2027-06-11",
    periodStart: "2027-05-24", periodEnd: TODAY,
    unpaidEarnings: [{ kind: "REGULAR", hours: 44, cents: 880_00 }],
    vacation: { hours: 12.5, hourlyRateCents: 2000 }, reimbursementCents: 31_40,
    employer: EMPLOYER, paymentSpeed: { method: "CHECK" }, bankCalendar: CALENDAR,
    ...over,
  };
}

test("final pay, clinic ended the job: due at once, vacation paid out, notice flagged", () => {
  const plan = planFinalPay(finalPay());
  assert.equal(plan.ok, true);
  assert.equal(plan.dueBy, TODAY);
  assert.match(plan.dueRule, /due right away.*6 hours.*24 hours/);
  assert.equal(plan.vacationPayoutCents, 250_00); // 12.5 hours x $20
  assert.deepEqual(plan.payInputs[0].input.earnings.map((e) => [e.kind, e.cents]), [["REGULAR", 880_00], ["PTO", 250_00]]);
  const r = calculatePlanned(plan.payInputs[0]);
  assert.equal(r.grossCents, 1130_00);
  assert.equal(r.reimbursementCents, 31_40);
  const notice = plan.afterwards.find((t) => t.kind === "NOTICE")!;
  assert.match(notice.forms[0], /Form 22-234/);
  assert.match(notice.source ?? "", /8-74-101/);
  assert.ok(plan.afterwards.some((t) => /sick leave.*6 months/.test(t.what)));
});

test("final pay: a bank deposit that misses the deadline is blocked with 'pay by check today'", () => {
  const plan = planFinalPay(finalPay({ paymentSpeed: { method: "ACH", bankingDaysNeeded: 2 } }));
  assert.deepEqual(codes(plan.blocks), ["MISSES_DEADLINE"]);
  assert.equal(plan.payByCheckToday, true);
  assert.equal(plan.payInputs.length, 0);
});

test("final pay, person quit: due on the next regular payday", () => {
  const plan = planFinalPay(finalPay({ separation: "EMPLOYEE_ENDED", paymentSpeed: { method: "ACH", bankingDaysNeeded: 2 } }));
  assert.equal(plan.ok, true);
  assert.equal(plan.dueBy, "2027-06-11");
  assert.equal(plan.payday, "2027-06-10");
  const late = planFinalPay(finalPay({ separation: "EMPLOYEE_ENDED", paymentSpeed: { method: "ACH", bankingDaysNeeded: 2 }, payday: "2027-06-14" }));
  assert.deepEqual(codes(late.blocks), ["MISSES_DEADLINE"]);
});

test("final pay: already late is a warning, not a dead end; no vacation entered is flagged", () => {
  const plan = planFinalPay(finalPay({ lastDayWorked: "2027-06-03", vacation: null }));
  assert.equal(plan.ok, true);
  assert.ok(codes(plan.warnings).includes("ALREADY_LATE"));
  assert.ok(codes(plan.warnings).includes("NO_VACATION_ENTERED"));
  assert.deepEqual(codes(planFinalPay(finalPay({ vacation: { hours: -1, hourlyRateCents: 2000 } })).blocks), ["BAD_AMOUNT"]);
});

test("proration: by workdays and by calendar days, rounded half up", () => {
  // Mon 2027-05-24 to Sun 2027-06-06 has 10 weekdays; starting Wed 2027-06-02 leaves 3.
  const work = prorateSalary({ periodSalaryCents: 2500_00, periodStart: "2027-05-24", periodEnd: "2027-06-06", firstDay: "2027-06-02", method: "WORKDAYS" });
  assert.deepEqual([work.daysPaid, work.daysInPeriod, work.cents], [3, 10, 750_00]);
  const cal = prorateSalary({ periodSalaryCents: 2500_00, periodStart: "2027-05-24", periodEnd: "2027-06-06", firstDay: "2027-06-02", method: "CALENDAR_DAYS" });
  assert.deepEqual([cal.daysPaid, cal.daysInPeriod, cal.cents], [5, 14, 892_86]); // 2,500 x 5 / 14 = 892.857
  assert.match(work.explain, /3 of 10 workdays/);
  assert.throws(() => prorateSalary({ periodSalaryCents: 1, periodStart: "2027-05-24", periodEnd: "2027-06-06", firstDay: "2027-06-07", method: "WORKDAYS" }), /after this pay period/);
});

test("first pay: salaried mid-period is prorated; hourly needs none; new-hire report is returned", () => {
  const base = { person: staff(), startDate: "2027-06-02", periodStart: "2027-05-24", periodEnd: "2027-06-06", payday: "2027-06-11", employer: EMPLOYER, newHireReported: false };
  const salaried = planFirstPay({ ...base, pay: { kind: "SALARY", periodSalaryCents: 2500_00 } });
  assert.equal(salaried.ok, true);
  assert.equal(salaried.proration?.cents, 750_00);
  assert.deepEqual(salaried.payInputs[0].input.earnings, [{ kind: "SALARY", hours: null, cents: 750_00 }]);
  assert.ok(calculatePlanned(salaried.payInputs[0]).netCents > 0);
  const report = salaried.afterwards.find((t) => t.kind === "NEW_HIRE_REPORT")!;
  assert.equal(report.dueBy, "2027-06-22"); // 20 days after the first day

  const hourly = planFirstPay({ ...base, newHireReported: true, pay: { kind: "HOURLY", earnings: [{ kind: "REGULAR", hours: 24, cents: 480_00 }] } });
  assert.equal(hourly.proration, null);
  assert.equal(hourly.payInputs[0].input.earnings[0].cents, 480_00);
  assert.ok(!hourly.afterwards.some((t) => t.kind === "NEW_HIRE_REPORT"));

  const fullPeriod = planFirstPay({ ...base, startDate: "2027-05-24", pay: { kind: "SALARY", periodSalaryCents: 2500_00 } });
  assert.equal(fullPeriod.proration, null);
  assert.equal(fullPeriod.payInputs[0].input.earnings[0].cents, 2500_00);
});

test("first pay: blocks a start after the period, and hourly with no hours", () => {
  const base = { person: staff(), periodStart: "2027-05-24", periodEnd: "2027-06-06", payday: "2027-06-11", employer: EMPLOYER, newHireReported: false };
  assert.deepEqual(codes(planFirstPay({ ...base, startDate: "2027-06-07", pay: { kind: "SALARY", periodSalaryCents: 2500_00 } }).blocks), ["NOT_STARTED"]);
  assert.deepEqual(codes(planFirstPay({ ...base, startDate: "2027-06-02", pay: { kind: "HOURLY", earnings: [] } }).blocks), ["NO_HOURS"]);
});

test("final pay: a later payday is stopped while a check today still meets the deadline, or is sooner", () => {
  for (const paymentSpeed of [{ method: "CHECK" }, { method: "ACH", bankingDaysNeeded: 2 }] as const) {
    const plan = planFinalPay(finalPay({ paymentSpeed, payday: "2027-06-11" }));
    assert.deepEqual([codes(plan.blocks), codes(plan.warnings), plan.payByCheckToday], [["MISSES_DEADLINE"], [], true]);
    assert.match(plan.blocks[0].fix!, /check.*today/i);
  }
  const today = planFinalPay(finalPay({ payday: TODAY }));
  assert.deepEqual([today.ok, codes(today.warnings).includes("ALREADY_LATE")], [true, false]);
});

test("final pay: the payday's year sets the rules, so December work can be paid in January", () => {
  const calendar = { ...CALENDAR, coversFrom: "2026-01-01" };
  const december = { bankCalendar: calendar, today: "2026-12-29", lastDayWorked: "2026-12-29", nextRegularPayday: "2027-01-08", periodStart: "2026-12-21", periodEnd: "2026-12-29" };
  const quit = planFinalPay(finalPay({ ...december, separation: "EMPLOYEE_ENDED", payday: "2027-01-08" }));
  assert.deepEqual([quit.ok, quit.payday, quit.payInputs.length], [true, "2027-01-08", 1]);
  // Paid in 2026 it would need the 2026 rules, which are not here.
  const early = planFinalPay(finalPay({ ...december, payday: "2026-12-29" }));
  assert.deepEqual([early.ok, codes(early.blocks)], [false, ["TAX_YEAR_NOT_READY"]]);
});
