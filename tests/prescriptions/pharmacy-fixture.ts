import { actor, client, hash, id, pet, signed, time } from "./fulfillment-fixture.ts";
import { parsePrescriptionAuthorization } from "../../src/hub/features/prescriptions/prescription-api.ts";
import { destinationCurrent, followUpRequired, type Destination, type PharmacyEvent, type PharmacyRoute,
  type PharmacyRow, type Stage } from "../../src/hub/features/pharmacy/model.ts";

export const vetsource: Destination = {
  provider: "vetsource", method: "portal", portal_revision: 1, name: null, address: null, phone: null, fax: null, service: null,
};
export const vetcove: Destination = { ...vetsource, provider: "vetcove" };
export const ownerPaper: Destination = {
  provider: "owner", method: "paper", name: null, address: null, phone: null, fax: null, service: null,
};
export const cvs: Destination = {
  provider: "cvs", method: "fax", name: null, address: "101 Test St, Boulder, CO 80302",
  phone: "3035550100", fax: "3035550101", service: null,
};

export function signedExternal() {
  const doc = signed();
  doc.context.product = null;
  doc.context.draft.fields.product_id = null;
  doc.context.draft.fields.fulfillment_mode = doc.artifact.fulfillment_mode = "external_pharmacy";
  doc.context.patient.name = doc.artifact.patient.name = "Pepper";
  doc.context.household.name = doc.artifact.household.name = "Taylor Example";
  const practice = doc.context.prescriber.configuration.fields;
  practice.practice_phone = doc.artifact.prescriber.practice_phone = "303-555-0186";
  practice.practice_name = doc.artifact.prescriber.practice_name = "Example Animal Clinic";
  practice.practice_address = doc.artifact.prescriber.practice_address = "100 Sample Street, Boulder, CO 80302";
  practice.license_number = doc.artifact.prescriber.license_number = "TEST-ONLY";
  doc.context.draft.fields.medication.name = doc.artifact.medication.name = "Synthetic medication";
  doc.context.draft.fields.expires_on = doc.artifact.expires_on = "2027-09-30";
  return parsePrescriptionAuthorization(doc, pet, doc.id);
}
export function orderFixture(isSigner = true): PharmacyRoute {
  const { artifact } = signedExternal();
  return {
    version: 1, actor_id: isSigner ? actor : id(58), pet_id: pet, client_id: client, state: "active",
    authorization_id: artifact.authorization_id, authorization_hash: hash, artifact, events: [],
    portals: { vetsource: { enabled: false, revision: 0 }, vetcove: { enabled: false, revision: 0 } },
    previous_destination: null, signer_eligible: isSigner, can_resolve: false, blocked_by: null, replacement_id: null,
  };
}
export function addEvent(r: PharmacyRoute, stage: Stage, destination = vetsource, note: string | null = null): PharmacyEvent {
  const event: PharmacyEvent = {
    id: id(r.events.length + 1), actor_id: r.actor_id, actor_name: r.signer_eligible ? "Dr. Test" : "Test staff",
    stage, destination, note, event_version: r.events.length + 1, created_at: time,
    authorization_id: r.authorization_id, authorization_hash: r.authorization_hash, prior_event_id: r.events[0]?.id ?? null,
  };
  r.events.unshift(event);
  return event;
}

export function rowFixture(r: PharmacyRoute): PharmacyRow {
  const latest = r.events[0];
  return {
    authorization_id: r.authorization_id, pet_id: pet, client_id: client, signed_at: time, updated_at: time,
    pet_name: r.artifact.patient.name, client_name: r.artifact.household.name, signer: r.artifact.signature_name,
    medication: r.artifact.medication.name, strength: r.artifact.medication.strength, state: r.state,
    stage: latest?.stage ?? null, provider: latest?.destination.provider ?? null, pharmacy_name: latest?.destination.name ?? null,
    recheck_destination: (latest?.stage === "prepared" || latest?.stage === "in_progress")
      && !destinationCurrent(latest.destination, r.portals),
    follow_up: followUpRequired(r), expires_on: r.artifact.expires_on,
  };
}
