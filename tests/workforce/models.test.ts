import { test } from "node:test";
import assert from "node:assert/strict";
import {
  commandSchema,
  settingsSchema,
} from "../../src/hub/features/workforce/model.ts";
import {
  csvCell,
  dollarsToCents,
} from "../../src/hub/features/workforce/people-model.ts";
const id = "11111111-1111-4111-8111-111111111111",
  pet = "22222222-2222-4222-8222-222222222222",
  encounter = "33333333-3333-4333-8333-333333333333";
const settings = settingsSchema.parse({
  singleton: true,
  version: 1,
  workweek_start: 1,
  weekly_hours: 40,
  daily_hours: 8,
  auto_close_hours: null,
  late_grace_minutes: null,
  payroll_provider: null,
  updated_at: "2026-01-01T00:00:00Z",
});
test("unknown policy values and invalid leave ranges cannot become implied defaults", () => {
  assert.equal(
    commandSchema.safeParse({
      action: "request_leave",
      data: {
        kind: "PTO",
        starts_on: "2026-02-20",
        ends_on: "2026-02-19",
        hours: 8,
        reason: "",
      },
    }).success,
    false,
  );
  assert.equal(
    commandSchema.safeParse({
      action: "settings",
      data: {
        ...settings,
        version: 1,
        workweek_start: null,
        weekly_hours: null,
      },
    }).success,
    true,
  );
});
test("payroll CSV neutralizes formulas and preserves embedded delimiters", () => {
  assert.equal(csvCell("=cmd()"), '"\'=cmd()"');
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  assert.equal(csvCell(25), "25");
});
const source = {
  patient: { id: pet, name: "Synthetic", species: "Dog" },
  sources: [{ source_ref: encounter, content: { plan: "Rest tonight." } }],
};
const result = {
  claims: [
    {
      text: "Rest tonight.",
      citations: [{ source_ref: encounter, quote: "Rest tonight." }],
    },
  ],
  review_flags: [],
};
test("money inputs preserve exact cents and reject hidden rounding", () => {
  assert.equal(dollarsToCents("25.01"), 2501);
  assert.throws(() => dollarsToCents("25.005"));
});
