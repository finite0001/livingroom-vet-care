import test from "node:test";
import assert from "node:assert/strict";
import type { StaffDeparture } from "../../src/shared/clinic-settings-schemas.ts";
import { departureLines } from "../../src/hub/features/clinic-settings/departure-lines.ts";

const nothing: StaffDeparture = {
  staff: { id: "s", name: "Synthetic Staff", active: true }, reminder_approvals: [], reminder_wording: [],
  visits_assigned: { count: 0, next: [] }, visits_last_saved: 0, care_reminders: 0, invoice_reminders: 0,
  queued_messages: 0, secure_links: { documents: 0, payments: 0, estimates: 0, forms: 0 }, active_seals: 0, price_permission: false,
};

test("someone with nothing attached has an empty list", () => {
  assert.deepEqual(departureLines(nothing), { toDo: [], stops: [] });
});

test("every kind of thing that stops is named", () => {
  // Saving a visit last no longer matters to its reminders, so it is not listed.
  const counts = { visits_last_saved: 1, care_reminders: 2, invoice_reminders: 1, queued_messages: 3, active_seals: 1, price_permission: true };
  const { toDo, stops } = departureLines({
    ...nothing, ...counts,
    reminder_approvals: [{ policy_id: "p", source_kind: "vaccine", channel: "EMAIL" }],
    visits_assigned: { count: 2, next: [{ id: "v", scheduled_at: "2026-12-29T16:00:00Z", visit_type: "clinic" }] },
    secure_links: { documents: 1, payments: 0, estimates: 2, forms: 1 },
  } as StaffDeparture);
  assert.deepEqual(toDo.map((line) => line.title), [
    "Automatic reminders stop", "2 visits need another veterinarian", "2 care reminders stop",
    "1 unpaid invoice stops sending reminders", "3 messages waiting to send will not go out", "Links they sent to clients stop opening",
  ]);
  assert.match(toDo[0].detail, /Vaccines by email/);
  assert.match(toDo[1].detail, /Tue, Dec 29, 9:00/);
  assert.match(toDo[5].detail, /^1 document, 2 estimates, 1 visit form\..*signed again/);
  assert.deepEqual(stops.map((line) => line.title), ["1 prescription seal", "Permission to change prices"]);
});
