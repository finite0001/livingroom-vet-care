import { test } from "node:test";
import assert from "node:assert/strict";
import {
  breakCommandSchema,
  hoursByStaff,
  rulesCommandSchema,
  setupNeeds,
  shiftBreaksSchema,
  timeRulesSchema,
  workedHoursSchema,
} from "../../src/hub/features/workforce/time-rules-model.ts";
const ann = "11111111-1111-4111-8111-111111111111",
  bo = "22222222-2222-4222-8222-222222222222",
  shift = "33333333-3333-4333-8333-333333333333";
const row = (staff_id: string, work_day: string, w: number, r: number, o: number, m = 0) => ({
  staff_id, work_day, week_start: "2027-01-10", worked_hours: w, regular_hours: r, overtime_hours: o, rest_premium_hours: m,
});
test("hours are added up from server rows, with open and untyped staff marked", () => {
  const data = workedHoursSchema.parse({
    hours: [row(ann, "2027-01-11", 12, 12, 0.5, 0.5), row(ann, "2027-01-12", 8, 8, 0)],
    open: [bo], needs_type: [ann], breaks: [],
  });
  const [first, second] = hoursByStaff(data);
  assert.deepEqual(first, { staffId: ann, worked: 20, regular: 20, overtime: 0.5, missedRest: 0.5, open: false, needsType: true });
  assert.equal(second.staffId, bo);
  assert.equal(second.open, true);
  assert.equal(second.worked, 0);
});
test("malformed server hours are rejected, not shown", () => {
  for (const bad of [{ overtime_hours: -1 }, { worked_hours: "8" }, { work_day: "1/11/2027" }])
    assert.equal(workedHoursSchema.safeParse({ hours: [{ ...row(ann, "2027-01-11", 8, 8, 0), ...bad }], open: [], needs_type: [], breaks: [] }).success, false);
});
test("a shift with an open meal, or no shift, parses", () => {
  assert.equal(shiftBreaksSchema.parse({ entry: null, breaks: [], rest_due: 0 }).entry, null);
  const open = shiftBreaksSchema.parse({
    entry: { id: shift, clock_in_at: "2027-01-11T14:00:00+00:00", clock_out_at: null },
    breaks: [{ id: bo, staff_id: ann, entry_id: shift, kind: "MEAL", starts_at: "2027-01-11T19:00:00.123456+00:00", ends_at: null, version: 1 }],
    rest_due: 1,
  });
  assert.equal(open.breaks[0].ends_at, null);
});
test("break corrections need a reason, a meal end and the right order", () => {
  const data = { entry_id: shift, kind: "MEAL", starts_at: "2027-01-11T12:00:00-07:00", ends_at: "2027-01-11T19:30:00Z", version: null, reason: "Forgot" };
  const ok = (change: object) => breakCommandSchema.safeParse({ action: "correct", data: { ...data, ...change } }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ reason: " " }), false);
  assert.equal(ok({ ends_at: null }), false);
  assert.equal(ok({ ends_at: "2027-01-11T18:30:00Z" }), false);
  assert.equal(ok({ kind: "MISSED_REST", ends_at: null }), true);
});
const standard = {
  effective_from: "2027-01-01", effective_until: "2027-12-31", boulder_cents: 1817, boulder_source: "City of Boulder",
  colorado_cents: 1571, colorado_source: "PAY CALC", exempt_weekly_cents: 115123, exempt_source: "PAY CALC", version: 1,
};
test("wage standards need whole cents, ordered dates and a source", () => {
  const ok = (change: object) => rulesCommandSchema.safeParse({ action: "wage_standard", data: { ...standard, ...change } }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ boulder_cents: 1817.5 }), false);
  assert.equal(ok({ effective_until: "2026-12-31" }), false);
  assert.equal(ok({ exempt_source: null }), false);
  assert.equal(rulesCommandSchema.safeParse({ action: "employment_type", data: { staff_id: ann, effective_from: "2027-01-03", kind: "CONTRACTOR", version: null } }).success, false);
});
test("missing setup is named, including next year's minimum wage", () => {
  const rules = (today: string, current: string | null) =>
    timeRulesSchema.parse({ today, standards: [standard], types: [], staff: [{ id: ann, name: "Ann", current }] });
  assert.deepEqual(setupNeeds(rules("2027-06-01", "HOURLY")), []);
  assert.deepEqual(setupNeeds(rules("2027-06-01", null)), ["Employment type for Ann"]);
  assert.deepEqual(setupNeeds(rules("2027-11-15", "OWNER")), ["Minimum wage for 2028"]);
  assert.deepEqual(setupNeeds(rules("2028-02-01", "HOURLY")), ["Minimum wage for today", "Minimum wage for 2028"]);
});
