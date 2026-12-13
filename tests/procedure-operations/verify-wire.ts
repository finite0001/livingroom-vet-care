// stdin is the private result of the owned synthetic clinical rehearsal.
// No database credentials, raw capabilities, provider traffic or persisted fixture snapshots.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseProcedureVisit, describeInvoice, outcomeNeedsReview } from "../../src/hub/features/procedures/visit-model.ts";
import { parseTextReview, mayQueueText, type DecisionTextTarget } from "../../src/hub/features/procedures/decision-text.ts";
import { parseProcedureBilling } from "../../src/hub/features/billing/procedure-billing.ts";
import { parseAuthorizationVisit } from "../../src/hub/features/procedure-authorizations/model.ts";

import { approvalSchema, parseLibrary } from "../../src/hub/features/form-library/model.ts";
import { parseFormVisits } from "../../src/hub/features/form-library/visits.ts";

interface StaffSample {
  target: { actorId: string; petId: string; clientId: string; appointmentId: string; encounterId: string };
  chart: unknown;
  schedule: unknown;
  billing: unknown;
  authorization: unknown;
  messages: { target: DecisionTextTarget; review: unknown }[];
}
import { parsePage, parseRoute, parseReceipt } from "../../src/hub/features/pharmacy/model.ts";
import { parsePrescriptionReport } from "../../src/hub/features/whogot/prescription-report.ts";
import { sealStatusSchema, verificationSchema } from "../../supabase/functions/prescription-verification/contract.ts";

const { "form-delivery": librarySample, pharmacy, ...samples } = JSON.parse(readFileSync(0, "utf8")) as Record<string, StaffSample> & {
  pharmacy: { actor: string; id: string; pet: string; client: string; queue: unknown; route: unknown; receipt: unknown;
    report: unknown; sealStatus: unknown; verification: unknown };
  "form-delivery": { actor: string; day: string; library: unknown; queue: unknown; history: unknown };
};
const queue = parsePage(pharmacy.queue, pharmacy.actor, null);
const sealStatus = sealStatusSchema.parse(pharmacy.sealStatus);
const verification = verificationSchema.parse(pharmacy.verification);
assert.equal(sealStatus.actor_id, pharmacy.actor);
assert.equal(sealStatus.seal?.check_count, 1);
assert.equal(verification.prior_checks, 0);
assert.equal(verification.checked_at, sealStatus.seal?.last_checked_at);
assert.equal(verification.issued_at, sealStatus.seal?.issued_at);
assert.equal(verification.reference, sealStatus.authorization_id.slice(0, 8));
assert.equal(verification.seal_reference, sealStatus.seal?.id.slice(0, 8));
assert.equal(verification.license_number, "SYNTHETIC-PAPER");
assert.equal(verification.practice_phone, "303-555-0186");
assert.equal(verification.patient_name, "Synthetic Patient");
const report = parsePrescriptionReport(pharmacy.report, pharmacy.actor);
const practice = report.items.find(r => r.fulfillment_mode === "practice_stock");
assert.deepEqual([practice?.dispense_count, practice?.pickup_count, practice?.correction_count, practice?.return_count], [0, 0, 0, 0]);
assert.equal(practice?.prepared_by, "Synthetic colleague");
assert.ok(report.items.some(r => r.pharmacy_provider === "owner" && r.pharmacy_stage === "submitted" && !r.dispense_count));
const reported = report.items.find(r => r.authorization_id === pharmacy.id);
assert.equal(reported?.state, "cancelled");
assert.equal(reported?.pharmacy_stage, "resolved");
assert.equal(reported?.pharmacy_by, "Synthetic reviewer");
assert.ok(reported?.handoff_by.includes("Synthetic colleague"));
assert.ok(reported?.handoff_by.includes("Synthetic technician"));
assert.deepEqual(reported?.status_by, ["Synthetic reviewer"]);
assert.equal(reported?.dispense_count, 0);
assert.equal(reported?.pickup_count, 0);
assert.equal(queue.items.find(o => o.authorization_id === pharmacy.id)?.stage, "received");
const route = parseRoute(pharmacy.route, pharmacy.actor, {
  authorization_id: pharmacy.id, pet_id: pharmacy.pet, client_id: pharmacy.client,
});
const [reply, ...priorEvents] = route.events;
assert.equal(reply.stage, "received");
assert.deepEqual(parseReceipt(pharmacy.receipt, { ...route, events: priorEvents }, {
  id: reply.id, kind: "received", payload: { expected_event_id: priorEvents[0].id, note: "Synthetic confirmation" },
}), reply);
const { actor, day } = librarySample;
const library = parseLibrary(librarySample.library, actor);
const visits = parseFormVisits(librarySample.queue, actor, day, day);
assert.equal(visits.length, 1);
assert.equal(visits[0].procedures[0].status, "changed");
const target = library.procedures.find(p => p.id === visits[0].procedures[0].id);
assert.equal(target?.liability?.version, 3);
assert.equal(target?.consent?.version, 1);
assert.equal(target?.revision, visits[0].procedures[0].revision);
assert.deepEqual(approvalSchema.array().parse(librarySample.history).map(r => r.version), [3, 2, 1]);
assert.deepEqual(Object.keys(samples).sort(), ["communications", "payment", "prescriptions", "treatment", "visit"]);
for (const [scenario, sample] of Object.entries(samples)) {
  const { actorId, petId, clientId, appointmentId, encounterId } = sample.target;
  const chart = parseProcedureVisit(sample.chart, sample.target);
  const schedule = parseProcedureVisit(sample.schedule, { actorId, petId, clientId, appointmentId });
  const billing = parseProcedureBilling(sample.billing, actorId, petId, encounterId);
  const forms = parseAuthorizationVisit(sample.authorization, actorId, appointmentId, petId, clientId);
  assert.equal(schedule.can_record, false);
  assert.equal(billing.appointment_id, appointmentId);
  assert.equal(billing.client_id, clientId);
  assert.equal(chart.matching_plan, true);
  assert.deepEqual(chart.procedures, schedule.procedures);
  assert.deepEqual(chart.procedures.map(p => p.id).sort(), billing.procedures.map(p => p.procedure_id).sort());
  assert.equal(chart.procedures.some(outcomeNeedsReview), false);
  if (scenario === "communications") {
    assert.equal(sample.messages.length, 2);
    for (const message of sample.messages) {
      const review = parseTextReview(message.review, actorId, message.target);
      assert.equal(mayQueueText(review), false);
      assert.equal(review.latest?.state, review.family === "estimate" ? "uncertain" : "accepted");
    }
    assert.equal(forms.history[0].status, "pending");
    assert.equal(chart.procedures[0].consent_text, "accepted");
    assert.equal(chart.procedures[0].estimate_text, "uncertain");
  } else if (scenario === "payment") {
    assert.equal(describeInvoice(chart.procedures[0]), "Settled");
    assert.equal(chart.procedures[0].estimate, "accepted");
    assert.equal(forms.history[0].status, "approved");
  } else if (scenario === "treatment") {
    assert.equal(chart.procedures.length, 2);
    assert.equal(chart.vaccines[0].reminders, true);
    assert.ok(chart.reminders.length);
    assert.equal(chart.procedures.filter(p => p.invoice === "issued").length, 1);
  } else if (scenario === "prescriptions") {
    assert.equal(chart.prescriptions[0].release?.state, "source_changed");
    assert.equal(chart.prescriptions[0].status, "cancelled");
  } else if (scenario === "visit") {
    assert.equal(chart.followup?.kind, "pending");
    assert.equal(chart.can_record, false);
    assert.equal(forms.history[0].status, "approved");
    assert.equal(chart.procedures[0].history.length, 3);
  }
}
process.stdout.write("verified\n");
