import assert from "node:assert/strict";
import test from "node:test";
import { currentConfirmations, describeConfirmation } from "../../src/hub/features/scheduling/client-confirmation.ts";
import { completionGaps, listNames } from "../../src/hub/features/scheduling/completion-check.ts";

const row = { appointment_id: "a", version: 1, confirmed: true, method: "phone", recorded_at: "2026-12-23T16:10:00Z", profiles: { full_name: "Synthetic Staff" } };

test("only the latest record says whether the client confirmed", () => {
  const cleared = { ...row, version: 2, confirmed: false, method: null };
  const again = { ...row, version: 3, method: "text" };
  assert.equal(currentConfirmations([row]).get("a")?.confirmed, true);
  assert.equal(currentConfirmations([cleared, row]).get("a")?.confirmed, false);
  assert.equal(currentConfirmations([row, again, cleared]).get("a")?.version, 3);
  assert.equal(currentConfirmations([row]).get("b"), undefined);
});

test("a confirmation says how, who and when in Denver time", () => {
  assert.equal(describeConfirmation(row), "Confirmed by phone. Recorded by Synthetic Staff, Dec 23, 9:10 AM.");
  assert.equal(describeConfirmation({ ...row, method: "in_person", profiles: null }), "Confirmed in person. Recorded by a staff member, Dec 23, 9:10 AM.");
});

const item = { name: "Dental cleaning", consent: "approved", authorization_id: "x", history: [] as { current: boolean; outcome: string }[] };
test("completing names a missing note and each consent that is not approved", () => {
  assert.deepEqual(completionGaps({ encounter_id: "e", procedures: [item] }), { note: false, consents: [] });
  assert.deepEqual(completionGaps({ encounter_id: null, procedures: [{ ...item, consent: "unconfigured", authorization_id: null }] }), { note: true, consents: [] });
  assert.deepEqual(completionGaps({ encounter_id: "e", procedures: [
    { ...item, consent: "needed", authorization_id: null },
    { ...item, name: "Spay", consent: "declined" },
    { ...item, name: "Nail trim", consent: "approved", authorization_id: null },
  ] }).consents, ["Dental cleaning", "Spay", "Nail trim"]);
});

test("a procedure that was put off or skipped needs no consent", () => {
  const needed = { ...item, consent: "needed", authorization_id: null };
  for (const outcome of ["deferred", "skipped"])
    assert.deepEqual(completionGaps({ encounter_id: "e", procedures: [{ ...needed, history: [{ current: true, outcome }] }] }).consents, []);
  assert.deepEqual(completionGaps({ encounter_id: "e", procedures: [{ ...needed, history: [{ current: false, outcome: "skipped" }, { current: true, outcome: "performed" }] }] }).consents, ["Dental cleaning"]);
});

test("names read as a sentence", () => {
  assert.equal(listNames(["Spay"]), "Spay");
  assert.equal(listNames(["Spay", "Nail trim"]), "Spay and Nail trim");
  assert.equal(listNames(["Exam", "Spay", "Nail trim"]), "Exam, Spay and Nail trim");
});
