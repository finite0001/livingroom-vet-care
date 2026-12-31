import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addsUp,
  entryLabel,
  formatDay,
  formatHours,
  formatSigned,
  lapsedHours,
  leaveStatementSchema,
  personGaps,
  sickCommandSchema,
  sickProgress,
  type LeaveAccount,
  type SickPerson,
} from "../../src/hub/features/workforce/leave-model.ts";
const id = "11111111-1111-4111-8111-111111111111";
const account: LeaveAccount = {
  kind: "SICK",
  enrolled_on: "2026-01-01",
  carried_over: 10,
  earned: 20.33,
  used: 8,
  scheduled: 4,
  other: -2,
  available: 16.33,
  entries: [],
};
test("hours round down without losing exact hundredths", () => {
  assert.equal(formatHours(1.15), "1.15 hours"); // 1.15 * 100 is 114.99999999999999
  assert.equal(formatHours(0.29), "0.29 hours");
  assert.equal(formatHours(1.999), "1.99 hours");
  assert.equal(formatHours(1), "1 hour");
  assert.equal(formatHours(-0), "0 hours");
  assert.equal(formatHours(-0.37), "-0.37 hours");
  assert.equal(formatSigned(0.33), "+0.33 hours");
  assert.equal(formatSigned(-8), "-8 hours");
});
test("statement figures must add up to the available balance", () => {
  assert.equal(addsUp(account), true);
  assert.equal(addsUp({ ...account, available: 16.34 }), false);
  assert.equal(addsUp({ ...account, scheduled: 0 }), false);
});
test("progress to the next hour follows counted hours and stops at the yearly limit", () => {
  const sick = {
    worked_per_hour: 30,
    yearly_cap: 48,
    carryover_hours: 48,
    counted_hours: 70,
  };
  assert.equal(sickProgress(sick, 2.33), 20); // 70 = 2 full hours + 10
  assert.equal(sickProgress({ ...sick, counted_hours: 60 }, 2), 30);
  assert.equal(sickProgress({ ...sick, counted_hours: 1440 }, 48), null);
});
test("entries read differently when used, booked ahead, cancelled or corrected", () => {
  const today = "2026-12-23";
  const label = (
    category: "USED" | "EARNED" | "LAPSED",
    hours: number,
    date = today,
  ) => entryLabel({ category, hours, date }, today);
  assert.equal(label("USED", -8), "Used");
  assert.equal(label("USED", -8, "2026-12-24"), "Approved for later");
  assert.equal(label("USED", 8), "Leave cancelled");
  assert.equal(label("EARNED", 0.33), "Earned");
  assert.equal(label("EARNED", -0.2), "Earned, corrected");
  assert.equal(label("LAPSED", -2), "Over the carryover limit");
  assert.equal(formatDay("2027-01-01"), "Jan 1, 2027");
});
test("the rule form cannot go below Colorado's minimums", () => {
  const data = {
    version: 0,
    effective_from: "2027-01-01",
    worked_per_hour: 30,
    yearly_cap: 48,
    carryover_hours: 48,
    allow_negative: false,
  };
  const ok = (change: object) =>
    sickCommandSchema.safeParse({
      action: "rule",
      data: { ...data, ...change },
    }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ worked_per_hour: 25, yearly_cap: 60 }), true);
  assert.equal(ok({ worked_per_hour: 31 }), false);
  assert.equal(ok({ worked_per_hour: Number("") }), false);
  assert.equal(ok({ yearly_cap: 47 }), false);
  assert.equal(ok({ carryover_hours: 40 }), false);
  assert.equal(ok({ effective_from: "2027-01-15" }), false);
});
test("setup lists what is missing for each person", () => {
  const person: SickPerson = {
    staff_id: id,
    name: "Synthetic",
    active: true,
    enrolled_on: "2026-01-01",
    employment_type: "HOURLY",
    weekly_hours: null,
    counted_hours: 0,
    available: 0,
    departure: null,
  };
  assert.deepEqual(personGaps(person), []);
  assert.equal(
    personGaps({ ...person, enrolled_on: null, employment_type: null }).length,
    2,
  );
  assert.deepEqual(
    personGaps({ ...person, enrolled_on: null, employment_type: "OWNER" }),
    [],
  );
  assert.match(personGaps({ ...person, active: false })[0], /last day/);
});
test("a statement with an unknown entry type is rejected", () => {
  const statement = {
    staff_id: id,
    name: null,
    year: 2026,
    this_year: 2026,
    today: "2026-12-23",
    can_manage: false,
    staff: [],
    sick: null,
    accounts: [
      {
        ...account,
        entries: [
          { id, date: "2026-02-01", category: "EARNED", hours: 1, note: "x" },
        ],
      },
    ],
  };
  assert.equal(leaveStatementSchema.safeParse(statement).success, true);
  statement.accounts[0].entries[0].category = "MYSTERY";
  assert.equal(leaveStatementSchema.safeParse(statement).success, false);
});
test("hours over the carryover limit are totalled across corrections", () => {
  const entry = (category: "LAPSED" | "OPENING", hours: number) => ({
    id,
    date: "2026-12-31",
    category,
    hours,
    note: "x",
  });
  const entries = [
    entry("LAPSED", -2),
    entry("LAPSED", -8),
    entry("LAPSED", 0.37),
    entry("OPENING", 10),
  ];
  assert.equal(lapsedHours({ ...account, entries }), 9.63);
  assert.equal(lapsedHours(account), 0);
  assert.equal(
    entryLabel(entries[2], "2027-01-05"),
    "Carryover limit, corrected",
  );
});
