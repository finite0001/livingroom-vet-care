import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { plannedCareLinks, plannedTreatmentKind } from "../../src/hub/features/procedures/clinical-destination.ts";
import {
  canRecordCare, currentEvidence, describeInvoice, describeRelease, describeText,
  outcomeNeedsReview, parseProcedureVisit, type VisitItem,
} from "../../src/hub/features/procedures/visit-model.ts";

const target = {
  actorId: randomUUID(), clientId: randomUUID(), appointmentId: randomUUID(), petId: randomUUID(), encounterId: randomUUID(),
};
const approval = randomUUID();
const specimen = randomUUID();
const item: VisitItem = {
  id: randomUUID(), name: "Synthetic lab", version: 1, consent: "approved", authorization_id: approval,
  consent_text: "accepted", estimate: "accepted", estimate_text: "delivered", payment_text: null,
  invoice: "issued", outstanding_cents: "1001", reconciliation: false,
  evidence: [{ id: specimen, kind: "lab", label: "Synthetic lab", status: "collected" }],
  history: [{
    id: randomUUID(), current: true, outcome: "performed", note: "Synthetic care", operator: null,
    recorded_at: "2026-12-09T11:00:00Z", source_type: "lab", source_id: specimen, authorization_id: approval,
  }],
};
const visit = {
  actor_id: target.actorId, client_id: target.clientId, appointment_id: target.appointmentId, pet_id: target.petId,
  encounter_id: target.encounterId, appointment_version: 2, encounter_version: 1, status: "CONFIRMED", can_record: true,
  matching_plan: true, procedures: [item], prescriptions: [], documents: [], reminders: [], vaccines: [],
  encounter_release: null, followup: null,
};

test("a visit review never enables a different staff session, patient, household, booking or chart", () => {
  assert.deepEqual(parseProcedureVisit(visit, target), visit);
  for (const key of Object.keys(target)) {
    assert.throws(() => parseProcedureVisit(visit, { ...target, [key]: randomUUID() }));
  }
  assert.throws(() => parseProcedureVisit(visit, { ...target, encounterId: undefined }));
  assert.throws(() => parseProcedureVisit({ ...visit, matching_plan: false }, target));
  assert.throws(() => parseProcedureVisit({ ...visit, procedures: [item, item] }, target));
  for (const current of [true, false]) {
    const history = [item.history[0], { ...item.history[0], id: randomUUID() }].map(h => ({ ...h, current }));
    assert.throws(() => parseProcedureVisit({ ...visit, procedures: [{ ...item, history }] }, target));
  }
});

test("a client estimate or delivery receipt cannot stand in for procedure approval or actual lab collection", () => {
  assert.equal(canRecordCare(item), true);
  assert.equal(outcomeNeedsReview(item), false);
  for (const consent of ["needed", "pending", "withdrawn", "declined", "revoked", "wrong_recipient", "changed", "expired"]) {
    assert.equal(canRecordCare({ ...item, consent }), false);
    assert.equal(outcomeNeedsReview({ ...item, consent }), true);
  }
  assert.equal(canRecordCare({ ...item, authorization_id: null }), false);
  assert.equal(outcomeNeedsReview({ ...item, authorization_id: randomUUID() }), true);
  const uncollected = { ...item, evidence: [{ ...item.evidence[0], status: "ordered" }] };
  assert.deepEqual(currentEvidence(uncollected), []);
  assert.equal(outcomeNeedsReview(uncollected), true);
  assert.equal(outcomeNeedsReview({ ...item, evidence: [{ ...item.evidence[0], status: "resulted" }] }), false);
});

test("payment, message delivery and document release have distinct labels", () => {
  assert.equal(describeInvoice(item), "$10.01 outstanding");
  assert.equal(describeInvoice({ ...item, invoice: "retired", outstanding_cents: null }), "Procedure link removed");
  assert.equal(describeInvoice({ ...item, outstanding_cents: "0" }), "Settled");
  assert.equal(describeInvoice({ ...item, outstanding_cents: "0", reconciliation: true }), "Payment needs reconciliation");
  assert.match(describeText("accepted"), /not confirmed/);
  assert.match(describeText("uncertain"), /not sure/i);
  assert.equal(describeRelease({ id: randomUUID(), created_at: "2026-12-09T10:00:00Z",
    channel: "SMS", state: "source_changed", delivery: "delivered" }), "Source changed · SMS · Delivered");
});

test("care links carry saved visit context without choosing a product, dose or charge", () => {
  const links = (name: string, category: string, subcategory?: string) =>
    plannedCareLinks({ name, category, subcategory }, target.appointmentId, target.encounterId, item.id);
  const cases = [
    ["Urgent-Care Injection", "urgent_care", "medication"], ["Nonsurgical Sedation", "urgent_care", "medication"],
    ["DAPPL Combo", "vaccines", "vaccine"],
  ];
  for (const [name, category, kind] of cases) {
    assert.equal(plannedTreatmentKind({ name, category }), kind);
    assert.deepEqual(Object.fromEntries(links(name, category)[0].params), {
      tab: "medical", section: "treatments", usage_appointment: target.appointmentId,
      planned_encounter: target.encounterId, planned_procedure: item.id,
    });
  }
  assert.deepEqual(Object.fromEntries(links("CBC", "diagnostics", "laboratory")[0].params), {
    tab: "medical", section: "labs", planned_appointment: target.appointmentId,
    planned_encounter: target.encounterId, planned_procedure: item.id,
  });
  assert.equal(links("Nonsurgical Sedation", "urgent_care")[1].params.get("section"), "anesthesia");
  assert.equal(links("Soft tissue", "surgery")[0].params.get("section"), "anesthesia");
  assert.equal(links("Radiographs", "diagnostics", "imaging")[0].params.get("section"), "imaging");
  assert.equal(links("Dental", "dental")[0].params.get("section"), "dental");
  assert.deepEqual(links("Teleconsult", "wellness"), []);
});
