import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import { createPaperPrescription, PaperFormatError } from "../../src/hub/features/pharmacy/paper-prescription.ts";
import { availableActions, destinationSchema, initialFields, parseRoute, stageLabel, validateFields } from "../../src/hub/features/pharmacy/model.ts";
import { addEvent, cvs, orderFixture, ownerPaper, vetsource } from "./pharmacy-fixture.ts";
import { actor, id } from "./fulfillment-fixture.ts";

function reviewed() {
  const route = orderFixture();
  addEvent(route, "prepared", ownerPaper);
  addEvent(route, "in_progress", ownerPaper);
  const status = {
    authorization_id: route.authorization_id, authorization_hash: route.authorization_hash, checked_at: "2026-10-17T18:30:00Z",
    state: "active" as const, reason: null, replacement_id: null,
  };
  return { route, bundle: { prescription: route.artifact, status, dispense: null } };
}

test("a paper original for the owner requires no store, accepts no contact override and records no pharmacy fill", () => {
  const { route } = reviewed();
  assert.deepEqual(validateFields(initialFields(ownerPaper), route.portals).data, ownerPaper);
  for (const change of [{ name: "Unknown" }, { address: "Street" }, { phone: "3035550101" }, { fax: "3035550111" },
    { method: "portal" }, { method: "external_erx" }, { portal_revision: 1 }, { service: "Unreviewed" }]) {
    assert.throws(() => destinationSchema.parse({ ...ownerPaper, ...change }));
  }
  assert.deepEqual(parseRoute(route, actor, route), route);
  assert.equal(parseRoute({ ...route, previous_destination: ownerPaper }, actor, route).previous_destination, null);
  addEvent(route, "submitted", ownerPaper, "Handed to test owner, 9 am");
  assert.equal(stageLabel("submitted", "owner"), "Original given to owner");
  assert.deepEqual(availableActions(route), ["received", "declined"]);
  assert.deepEqual(parseRoute(route, actor, route), route);
});

test("a checked order produces one letter-sized, unsigned PDF without changing order history", async () => {
  const { route, bundle } = reviewed();
  bundle.prescription.medication.directions = "Sample instructions with ½, µ and é.\nSecond line.";
  const before = structuredClone(route);
  const data = await createPaperPrescription(route, bundle);
  assert.deepEqual(route, before);
  const pdf = await PDFDocument.load(data);
  assert.equal(pdf.getTitle(), "Veterinary prescription for handwritten signature");
  assert.equal(pdf.getPageCount(), 1);
  assert.deepEqual(pdf.getPage(0).getSize(), { width: 612, height: 792 });
  assert.equal(pdf.getForm().getFields().length, 0);
});

test("only the original eligible signer with the exact current noncontrolled paper handoff can produce that PDF", async () => {
  const { route, bundle } = reviewed();
  const [head] = route.events;
  for (const change of [
    { actor_id: id(82) }, { signer_eligible: false }, { blocked_by: id(82) }, { state: "future" as const },
    { state: "cancelled" as const }, { state: "inactive" as const }, { state: "replaced" as const },
    { state: "expired" as const }, { client_id: id(82) }, { pet_id: id(82) }, { authorization_id: id(82) },
    { events: route.events.slice(1) }, { events: [] }, { events: [{ ...head, destination: cvs }] },
    { events: [{ ...head, destination: vetsource }] }, { events: [{ ...head, actor_id: id(52) }] },
    { events: [{ ...head, authorization_id: id(82) }] },
  ]) await assert.rejects(createPaperPrescription({ ...route, ...change }, bundle));
  await assert.rejects(createPaperPrescription(route, { ...bundle,
    prescription: { ...bundle.prescription, medication: { ...bundle.prescription.medication, directions: "Altered" } },
  }));
  for (const change of [
    { authorization_id: id(82) }, { authorization_hash: "1".repeat(64) }, { state: "cancelled" as const },
    { checked_at: "2026-08-12T12:00:00Z" }, { checked_at: "2027-10-01T06:00:00Z" },
  ]) await assert.rejects(createPaperPrescription(route, { ...bundle, status: { ...bundle.status, ...change } }));
  // Valid through the end of the Denver date, even after UTC midnight.
  await createPaperPrescription(route, { ...bundle, status: { ...bundle.status, checked_at: "2027-10-01T05:59:59Z" } });
  bundle.prescription.starts_on = "2026-10-18";
  await assert.rejects(createPaperPrescription(route, bundle));
});

test("the paper path stops instead of silently losing credentials, characters or part of a long direction", async () => {
  for (const change of [{ practice_phone: null }, { practice_phone: "12345" }, { license_state: "WY" }]) {
    const { route, bundle } = reviewed();
    Object.assign(route.artifact.prescriber, change);
    await assert.rejects(createPaperPrescription(route, bundle), PaperFormatError);
  }
  for (const directions of ["X".repeat(290), Array(80).fill("An extra line.").join("\n"), "Instructions \u03b2"]) {
    const { route, bundle } = reviewed();
    route.artifact.medication.directions = directions;
    await assert.rejects(createPaperPrescription(route, bundle), PaperFormatError);
  }
});
