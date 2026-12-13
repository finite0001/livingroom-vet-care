import assert from "node:assert/strict";
import test from "node:test";
import {
  availableActions, destinationSchema, followUpRequired, initialFields, parsePage, parseReceipt, parseRoute,
  parseTarget, pharmacyAction, pharmacyPath, requiresClassification, validateFields,
} from "../../src/hub/features/pharmacy/model.ts";
import { addEvent, chewy, cvs, orderFixture, rowFixture } from "./pharmacy-fixture.ts";
import { actor, client, id, pet } from "./fulfillment-fixture.ts";

test("a retail destination must be specific, method-matched and free of unreviewed addresses", () => {
  for (const value of [chewy, cvs, { ...cvs, method: "paper", fax: null }, { ...cvs, provider: "walgreens" },
    { ...cvs, provider: "other", name: "Test pharmacy", method: "external_erx", service: "Test service", fax: null }]) {
    assert.deepEqual(destinationSchema.parse(value), value);
  }
  for (const bad of [{ ...cvs, address: null }, { ...cvs, phone: "123" }, { ...cvs, method: "phone" },
    { ...cvs, fax: null }, { ...cvs, provider: "other" }, { ...cvs, method: "external_erx", fax: null },
    { ...chewy, method: "fax" }, { ...chewy, service: "https://example.test" }, { ...chewy, url: "" },
    { ...cvs, address: "copy@example.test" }, { ...cvs, method: "practicehub", fax: null }]) {
    assert.throws(() => destinationSchema.parse(bad));
  }
  assert.deepEqual(validateFields({ ...initialFields(cvs), phone: "+1 (303) 555-0100", fax: "303.555.0101" }).data, cvs);
  assert.equal(validateFields({ ...initialFields(cvs), phone: "call3035550100" }).success, false);
  assert.deepEqual(validateFields({ ...initialFields(cvs), provider: "chewy", method: "practicehub" }).data, chewy);
});

test("deep links, signed artifacts, queue pages and review context are bound to exact identities", () => {
  const r = orderFixture();
  const params = new URL(pharmacyPath(r.authorization_id, pet, client), "https://example.test").searchParams;
  const target = parseTarget(params)!;
  assert.deepEqual(parseRoute(r, actor, target), r);
  params.append("pet", id(77));
  assert.equal(parseTarget(params), null);
  assert.equal(parseTarget(new URLSearchParams("order=not-an-id")), null);
  const value = { version: 1, actor_id: actor, items: [rowFixture(r)], next_after: null };
  assert.deepEqual(parsePage(value, actor, null), value);
  for (const bad of [{ ...value, actor_id: id(33) }, { ...value, next_after: r.authorization_id },
    { ...value, items: [...value.items, ...value.items] }]) assert.throws(() => parsePage(bad, actor, null));
  assert.throws(() => parsePage(value, actor, r.authorization_id));
  for (const bad of [{ ...r, actor_id: id(42) }, { ...r, client_id: id(51) }, { ...r, state: "replaced" },
    { ...r, artifact: { ...r.artifact, fulfillment_mode: "practice_stock" } },
    { ...r, artifact: { ...r.artifact, authorization_hash: "b".repeat(64) } },
    { ...r, artifact: { ...r.artifact, patient: { ...r.artifact.patient, id: id(99) } } }]) {
    assert.throws(() => parseRoute(bad, actor, target));
  }
});

test("only a reviewed, noncontrolled, original-signer handoff can advance to delivery tracking", () => {
  const r = orderFixture();
  assert.deepEqual(availableActions(r), ["prepared"]);
  const staff = orderFixture(false);
  addEvent(staff, "prepared");
  assert.deepEqual(availableActions(staff), ["prepared"]);
  assert.throws(() => pharmacyAction(staff, "in_progress", null, "", true, true));
  assert.throws(() => pharmacyAction(r, "prepared", chewy, "", false, false));
  addEvent(r, "prepared");
  assert.throws(() => pharmacyAction(r, "in_progress", null, "", true, false));
  assert.throws(() => pharmacyAction(r, "submitted", null, "Earlier handoff", true, false));
  assert.equal(requiresClassification(r, "submitted"), true);
  assert.ok(pharmacyAction(r, "submitted", null, "Earlier handoff", true, true));
  assert.ok(pharmacyAction(r, "in_progress", null, "", true, true));
  addEvent(r, "in_progress");
  assert.equal(followUpRequired(r), true);
  assert.deepEqual(availableActions(r), ["submitted", "not_sent"]);
  assert.throws(() => pharmacyAction(r, "prepared", cvs, "", true, false));
  assert.throws(() => pharmacyAction(r, "submitted", null, "", true, false));
  assert.throws(() => pharmacyAction(r, "submitted", null, "https://example.test", true, false));
  assert.deepEqual(parseRoute(r, actor, r), r);
  addEvent(r, "submitted", chewy, "Portal receipt");
  assert.deepEqual(availableActions(r), ["received", "declined"]);
  addEvent(r, "received", chewy, "Confirmed");
  assert.deepEqual(availableActions(r), ["declined"]);
  assert.equal(followUpRequired(r), false);
  addEvent(r, "declined", chewy, "Pharmacy confirmed no fill");
  assert.deepEqual(availableActions(r), ["prepared"]);
  assert.deepEqual(parseRoute(r, actor, r), r);
});

test("uncertain delivery blocks rerouting and an earlier unresolved cancellation blocks its replacement", () => {
  const r = orderFixture();
  for (const state of ["future", "inactive", "expired", "cancelled", "replaced"] as const) {
    assert.deepEqual(availableActions({ ...r, state }), []);
  }
  assert.deepEqual(availableActions({ ...r, blocked_by: id(97) }), []);
  addEvent(r, "prepared", cvs);
  addEvent(r, "in_progress", cvs);
  r.state = "cancelled";
  assert.equal(followUpRequired(r), true);
  assert.deepEqual(availableActions(r), []);
  const covered = { ...r, actor_id: id(90), signer_eligible: false, can_resolve: true };
  assert.deepEqual(availableActions(covered), ["resolved"]);
  addEvent(covered, "resolved", cvs, "Cancelled with store");
  assert.equal(followUpRequired(covered), false);
  assert.deepEqual(parseRoute(covered, covered.actor_id, covered), covered);
});

test("a recovered save must match the frozen action and immutable pharmacy history", () => {
  const r = orderFixture();
  const prepared = addEvent(r, "prepared", cvs);
  const op = pharmacyAction(r, "in_progress", null, "", true, true);
  const next = structuredClone(r);
  const event = addEvent(next, "in_progress", cvs);
  event.id = op.id;
  assert.deepEqual(parseReceipt(event, r, op), event);
  assert.deepEqual(parseRoute(next, actor, r), next);
  for (const change of [{ id: id(99) }, { event_version: 4 }, { destination: chewy }, { actor_id: id(73) },
    { prior_event_id: null }, { stage: "received", note: "Unverified" }, { authorization_id: id(66) }]) {
    const bad = { ...event, ...change };
    assert.throws(() => parseReceipt(bad, r, op));
    if (!("id" in change)) assert.throws(() => parseRoute({ ...next, events: [bad, prepared] }, actor, r));
  }
  assert.throws(() => parseRoute({ ...next, events: [event] }, actor, r));
});
