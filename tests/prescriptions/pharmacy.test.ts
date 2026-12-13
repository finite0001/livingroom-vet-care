import assert from "node:assert/strict";
import test from "node:test";
import {
  availableActions, destinationSchema, followUpRequired, initialFields, parsePage, parseReceipt, parseRoute,
  parsePortals, parseTarget, pharmacyAction, pharmacyPath, requiresClassification, sealLabel, validateFields,
} from "../../src/hub/features/pharmacy/model.ts";
import { addEvent, vetsource, vetcove, cvs, orderFixture, ownerPaper, rowFixture } from "./pharmacy-fixture.ts";
import { actor, client, id, pet } from "./fulfillment-fixture.ts";

test("a retail destination must be specific, method-matched and free of unreviewed addresses", () => {
  const { portals } = orderFixture();
  portals.vetsource = { enabled: true, revision: 1 };
  for (const value of [vetsource, vetcove, cvs, { ...cvs, method: "paper", fax: null }, { ...cvs, provider: "walgreens" },
    { ...cvs, provider: "other", name: "Test pharmacy", method: "external_erx", service: "Test service", fax: null }]) {
    assert.deepEqual(destinationSchema.parse(value), value);
  }
  for (const bad of [{ ...cvs, address: null }, { ...cvs, phone: "123" }, { ...cvs, method: "phone" },
    { ...cvs, fax: null }, { ...cvs, provider: "other" }, { ...cvs, method: "external_erx", fax: null },
    { ...vetsource, method: "fax" }, { ...vetsource, service: "https://example.test" }, { ...vetsource, url: "" },
    { ...cvs, address: "copy@example.test" }, { ...cvs, method: "practicehub", fax: null }]) {
    assert.throws(() => destinationSchema.parse(bad));
  }
  assert.deepEqual(validateFields({ ...initialFields(cvs), phone: "+1 (303) 555-0100", fax: "303.555.0101" }, portals).data, cvs);
  assert.equal(validateFields({ ...initialFields(cvs), phone: "call3035550100" }, portals).success, false);
  assert.deepEqual(validateFields({ ...initialFields(cvs), provider: "vetsource", method: "portal" }, portals).data, vetsource);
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
  r.portals.vetsource = { enabled: true, revision: 1 };
  const staff = orderFixture(false);
  staff.portals.vetsource = { enabled: true, revision: 1 };
  addEvent(staff, "prepared");
  assert.deepEqual(availableActions(staff), ["prepared"]);
  assert.throws(() => pharmacyAction(staff, "in_progress", null, "", true, true));
  assert.throws(() => pharmacyAction(r, "prepared", vetsource, "", false, false));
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
  addEvent(r, "submitted", vetsource, "Portal receipt");
  assert.deepEqual(availableActions(r), ["received", "declined"]);
  addEvent(r, "received", vetsource, "Confirmed");
  assert.deepEqual(availableActions(r), ["declined"]);
  assert.equal(followUpRequired(r), false);
  addEvent(r, "declined", vetsource, "Pharmacy confirmed no fill");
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
  for (const change of [{ id: id(99) }, { event_version: 4 }, { destination: vetsource }, { actor_id: id(73) },
    { prior_event_id: null }, { stage: "received", note: "Unverified" }, { authorization_id: id(66) }]) {
    const bad = { ...event, ...change };
    assert.throws(() => parseReceipt(bad, r, op));
    if (!("id" in change)) assert.throws(() => parseRoute({ ...next, events: [bad, prepared] }, actor, r));
  }
  assert.throws(() => parseRoute({ ...next, events: [event] }, actor, r));
});

test("portal settings are scoped to the administrator and reject unknown services", () => {
  const r = orderFixture();
  const data = { version: 1, actor_id: actor, portals: r.portals };
  assert.deepEqual(parsePortals(data, actor), r.portals);
  assert.throws(() => parsePortals(data, id(80)));
  assert.throws(() => parsePortals({ ...data, portals: { ...r.portals, chewy: { enabled: true, revision: 1 } } }, actor));
  assert.throws(() => parsePortals({ ...data, portals: { ...r.portals, vetcove: { enabled: true, revision: 0 } } }, actor));
  assert.throws(() => parseRoute({ ...r, portals: undefined }, actor, r));
});

test("the retired portal and manual aliases cannot be selected even when both approved portals are on", () => {
  const r = orderFixture();
  r.portals.vetsource = { enabled: true, revision: 1 };
  r.portals.vetcove = { enabled: true, revision: 1 };
  const old = { provider: "chewy", method: "practicehub", name: null, address: null, phone: null, fax: null, service: null };
  assert.throws(() => destinationSchema.parse(old));
  assert.throws(() => destinationSchema.parse({ ...vetsource, provider: "chewy" }));
  assert.throws(() => parseRoute({ ...r, previous_destination: old }, actor, r));
  for (const name of ["Chewy", "CHEWY Pharmacy", "Chew-y Health", "Practice Hub", "VET SOURCE", "Vetcove", "Ｃｈｅｗｙ"]) {
    assert.throws(() => destinationSchema.parse({ ...cvs, provider: "other", name }));
    assert.throws(() => destinationSchema.parse({ ...cvs, address: name }));
    assert.throws(() => destinationSchema.parse({ ...cvs, method: "external_erx", fax: null, service: name }));
  }
  // The block applies to the pharmacy, never to an animal's name.
  r.artifact.patient.name = "Chewy";
  assert.equal(parseRoute(r, actor, r).artifact.patient.name, "Chewy");
});

test("portals are independent, off by default and require a fresh choice after reactivation", () => {
  const r = orderFixture();
  assert.equal(validateFields(initialFields(vetsource), r.portals).success, false);
  assert.equal(validateFields(initialFields(vetcove), r.portals).success, false);
  assert.throws(() => pharmacyAction(r, "prepared", vetcove, "", true, false));
  assert.ok(pharmacyAction(r, "prepared", cvs, "", true, false));
  r.portals.vetcove = { enabled: true, revision: 1 };
  assert.ok(pharmacyAction(r, "prepared", vetcove, "", true, false));
  assert.throws(() => pharmacyAction(r, "prepared", vetsource, "", true, false));
  addEvent(r, "prepared", vetcove);
  assert.ok(availableActions(r).includes("in_progress"));
  r.previous_destination = vetcove;
  r.portals.vetcove = { enabled: false, revision: 2 };
  assert.equal(followUpRequired(r), true);
  assert.equal(followUpRequired({ ...r, state: "cancelled" }), false);
  assert.deepEqual(availableActions(r), ["prepared"]);
  assert.equal(parseRoute(r, actor, r).previous_destination, null);
  r.portals.vetcove = { enabled: true, revision: 3 };
  assert.equal(followUpRequired(r), true);
  assert.deepEqual(availableActions(r), ["prepared"]);
  assert.throws(() => pharmacyAction(r, "prepared", vetcove, "", true, false));
  const fresh = { ...vetcove, portal_revision: 3 };
  assert.deepEqual(validateFields(initialFields(vetcove), r.portals).data, fresh);
  assert.ok(pharmacyAction(r, "prepared", fresh, "", true, false));
  addEvent(r, "prepared", fresh);
  assert.equal(followUpRequired(r), false);
  assert.ok(availableActions(r).includes("in_progress"));
  addEvent(r, "in_progress", fresh);
  r.portals.vetcove = { enabled: false, revision: 4 };
  assert.deepEqual(availableActions(r), ["submitted", "not_sent"]);
  assert.deepEqual(parseRoute(r, actor, r).events, r.events);
});

test("a live paper submission requires a matching status, handoff and explicit full seal identity", () => {
  const route = orderFixture();
  addEvent(route, "prepared", ownerPaper);
  const event = addEvent(route, "in_progress", ownerPaper);
  const seal = {
    id: "af1689cb-1da7-4b47-9092-80d0aef4a170", event_id: event.id, issued_at: "2026-10-17T18:00:00Z",
    check_count: 0, last_checked_at: null, revoked_at: null,
  };
  const status = { version: 1 as const, actor_id: actor, authorization_id: route.authorization_id, seal };
  const prepare = (confirmation?: Parameters<typeof pharmacyAction>[6]) =>
    pharmacyAction(route, "submitted", null, "Given to the owner", true, false, confirmation);
  assert.equal(sealLabel(seal.id), "Seal ID AF1689CB");
  assert.throws(() => prepare());
  assert.throws(() => prepare({ status, confirmedId: null }));
  assert.throws(() => prepare({ status, confirmedId: seal.id.slice(0, 8) }));
  assert.throws(() => prepare({ status, confirmedId: seal.id.slice(0, 35) + "b" }));
  for (const wrong of [
    { ...status, actor_id: id(56) },
    { ...status, authorization_id: id(57) },
    { ...status, seal: { ...seal, event_id: route.events[1].id } },
    { ...status, seal: { ...seal, revoked_at: "2026-10-17T18:05:00Z" } },
  ]) assert.throws(() => prepare({ status: wrong, confirmedId: seal.id }));
  assert.equal(prepare({ status, confirmedId: seal.id }).payload.paper_seal_id, seal.id);
  for (const entry of [null, { ...seal, revoked_at: "2026-10-17T18:05:00Z" }]) {
    const manual = prepare({ status: { ...status, seal: entry }, confirmedId: null });
    assert.ok(!("paper_seal_id" in manual.payload));
  }
  assert.throws(() => pharmacyAction(route, "not_sent", null, "Unused", true, false, { status, confirmedId: seal.id }));
  addEvent(route, "not_sent", ownerPaper, "Voided paper");
  addEvent(route, "prepared", ownerPaper);
  assert.ok(!("paper_seal_id" in pharmacyAction(route, "submitted", null, "Historical", true, true).payload));
  addEvent(route, "in_progress", ownerPaper);
  assert.throws(() => prepare({ status, confirmedId: seal.id }));
  assert.ok(!("paper_seal_id" in prepare({ status, confirmedId: null }).payload));
});
