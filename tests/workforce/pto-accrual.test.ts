import { test } from "node:test";
import assert from "node:assert/strict";
import { ptoSentences } from "../../src/hub/features/workforce/leave-model.ts";
import {
  inForce,
  limitBelowYear,
  personTerms,
  ptoCommandSchema,
  ptoSetupSchema,
  setupNotes,
  versionOn,
  yearOfEarning,
  type PtoPerson,
  type PtoSetupData,
} from "../../src/hub/features/workforce/pto-model.ts";
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const person: PtoPerson = {
  staff_id: id(1),
  name: "Synthetic One",
  active: true,
  enrolled_on: "2027-01-01",
  employment_type: "HOURLY",
  assignments: [
    {
      effective_from: "2027-01-01",
      group_id: id(9),
      part_time: false,
      cap_hours: null,
      version: 1,
    },
  ],
  rate: 0.025,
  cap: 60,
  gap: null,
  gap_from: null,
  monthly_due: false,
  available: 0,
  at_limit: false,
  limit_since: null,
  departure: null,
};
const setup: PtoSetupData = {
  today: "2027-02-10",
  switch_on: "2027-01-01",
  job_active: false,
  state: {
    active: false,
    waiting_days: 0,
    last_run_at: null,
    last_error: null,
  },
  allow_negative: false,
  rules: [
    {
      effective_from: "2027-01-01",
      overtime: "COUNT",
      exempt: "NONE",
      version: 1,
    },
  ],
  groups: [
    {
      id: id(9),
      name: "Group A",
      rates: [
        {
          effective_from: "2027-01-01",
          hours_per_hour: 0.025,
          cap_hours: 60,
          version: 1,
        },
      ],
    },
  ],
  people: [person],
};
test("a finished setup has nothing left to do", () => {
  assert.equal(ptoSetupSchema.safeParse(setup).success, true);
  assert.deepEqual(setupNotes(setup), []);
  assert.equal(
    personTerms(setup, person),
    "Group A · 0.025 per hour worked · limit 60 hours",
  );
});
test("an empty setup lists each undecided setting", () => {
  const notes = setupNotes({
    ...setup,
    switch_on: null,
    rules: [],
    groups: [],
    people: [],
    state: { ...setup.state, waiting_days: null },
  });
  assert.equal(notes.length, 3);
  assert.match(notes[0].title, /Switch date and how overtime counts/);
  assert.match(notes[1].title, /exempt/);
  assert.match(notes[2].title, /Waiting period/);
});
test("people with a gap are named, and owners and leavers are not", () => {
  const without = {
    ...person,
    assignments: [],
    rate: null,
    cap: null,
    gap: "GROUP" as const,
  };
  const notes = setupNotes({
    ...setup,
    people: [
      { ...without, name: "Synthetic Two" },
      { ...without, name: "Synthetic Three" },
      { ...without, name: "Owner", employment_type: "OWNER", gap: null },
      {
        ...without,
        name: "Left",
        departure: {
          id: id(5),
          separated_on: "2027-02-01",
          booked_after: false,
        },
      },
      {
        ...person,
        name: "Part",
        gap: "PART_TIME_LIMIT",
        cap: null,
      },
      { ...person, name: "Late", gap_from: "2027-01-01" },
      { ...person, name: "Inactive", active: false, available: 3 },
    ],
  });
  assert.deepEqual(
    notes.map((n) => n.names),
    [["Synthetic Two", "Synthetic Three"], ["Part"], ["Late"], ["Inactive"]],
  );
  assert.match(notes[2].title, /Hours from Jan 1, 2027/);
});
test("a group without a rate or limit is named", () => {
  const notes = setupNotes({
    ...setup,
    groups: [
      { ...setup.groups[0], name: "No rate", rates: [] },
      {
        ...setup.groups[0],
        name: "No limit",
        rates: [{ ...setup.groups[0].rates[0], cap_hours: null }],
      },
    ],
  });
  assert.deepEqual(
    notes.map((n) => n.names),
    [["No rate"], ["No limit"]],
  );
});
test("a limit under a year of full-time earning is flagged", () => {
  assert.equal(yearOfEarning(0.025), 52); // 0.025 x 2,080
  assert.equal(limitBelowYear(0.025, 52), false);
  assert.equal(limitBelowYear(0.025, 51.99), true);
  assert.equal(limitBelowYear(0.025, null), false);
});
test("saving over a date uses that row's version, and a new date has none", () => {
  const rows = [
    { effective_from: "2027-03-01", version: 1 },
    { effective_from: "2027-01-01", version: 4 },
  ];
  assert.equal(versionOn(rows, "2027-01-01"), 4);
  assert.equal(versionOn(rows, "2027-02-01"), null);
  assert.equal(versionOn(undefined, "2027-02-01"), null);
  assert.equal(inForce(rows, "2027-02-10")?.version, 4);
  assert.equal(inForce(rows, "2026-12-31"), undefined);
});
test("blank and impossible values are refused, and undecided ones stay null", () => {
  const ok = (action: string, data: object) =>
    ptoCommandSchema.safeParse({ action, data }).success;
  const rate = {
    group_id: id(9),
    effective_from: "2027-01-01",
    hours_per_hour: 0.025,
    cap_hours: null,
    version: null,
  };
  assert.equal(ok("rate", rate), true);
  assert.equal(ok("rate", { ...rate, hours_per_hour: Number("") }), false);
  assert.equal(ok("rate", { ...rate, hours_per_hour: 25 }), false);
  assert.equal(ok("rate", { ...rate, cap_hours: 0 }), false);
  const rule = {
    version: 0,
    effective_from: "2027-01-01",
    overtime: "COUNT",
    exempt: null,
    allow_negative: false,
  };
  assert.equal(ok("rule", rule), true);
  assert.equal(ok("rule", { ...rule, overtime: "WEEK_40" }), true);
  assert.equal(ok("rule", { ...rule, overtime: "" }), false);
  assert.equal(ok("waiting", { days: null }), true);
  assert.equal(ok("waiting", { days: 1.5 }), false);
  assert.equal(ok("group", { group_id: null, name: "  " }), false);
});
test("the employee sees the rate, the limit and what happens at it", () => {
  const pto = {
    switch_on: "2027-01-01",
    group: "Group A",
    rate: 0.025,
    cap: 60,
    earns: true,
    needs_setup: false,
    normal_week: false,
    overtime_counts: true,
    week_40: false,
    usable_from: null,
    counted_hours: 400,
    at_limit: false,
    limit_since: null,
  };
  const at = { today: "2027-02-10", year: 2027, this_year: 2027 };
  const text = (change: object, when: object = {}) =>
    ptoSentences({ ...at, ...when, pto: { ...pto, ...change } }).join(" ");
  assert.deepEqual(ptoSentences({ ...at, pto: null }), []);
  assert.equal(
    text({}),
    "You earn 0.025 hours of PTO for every hour worked, until you have 60 hours banked. Earned PTO does not expire.",
  );
  assert.match(
    text({ at_limit: true, limit_since: "2027-02-03" }),
    /You reached the limit on Feb 3, 2027\. You keep what you have/,
  );
  assert.match(text({ overtime_counts: false }), /Overtime hours do not earn/);
  assert.match(text({ week_40: true }), /banked\. Up to 40 hours a week count\. Earned PTO/);
  assert.match(text({ usable_from: "2027-04-01" }), /from Apr 1, 2027/);
  assert.match(
    text({}, { today: "2026-12-23", year: 2026, this_year: 2026 }),
    /^From Jan 1, 2027, you earn/,
  );
  assert.match(text({ needs_setup: true, earns: false }), /ask a manager/);
  assert.equal(text({ earns: false }), "Your role does not earn PTO.");
});
