import { z } from "zod";
import { formatCents } from "../payments/state.ts";
import { textStates } from "./decision-text.ts";

const id = z.string().guid();
const version = z.number().int().positive();
const when = z.string().datetime({ offset: true });
const delivery = z.enum(["pending", "claimed", "accepted", "delivered", "uncertain", "failed"]).nullable();
const release = z.object({
  id, channel: z.string(), created_at: when,
  state: z.enum(["released", "withdrawn", "source_changed"]), delivery,
}).strict().nullable();
const appointmentState = z.enum(["SCHEDULED", "CONFIRMED", "CANCELLED", "NO_SHOW", "COMPLETED"]);

const entry = z.object({
  id, outcome: z.enum(["performed", "deferred", "skipped"]), note: z.string(), operator: z.string().nullable(),
  recorded_at: when, current: z.boolean(), source_type: z.enum(["chart", "lab", "treatment", "service"]),
  source_id: id.nullable(), authorization_id: id.nullable(),
}).strict();
const evidence = z.object({
  id, kind: z.enum(["lab", "treatment", "service"]), label: z.string(), status: z.string(),
}).strict();
const procedure = z.object({
  id, name: z.string(), version, history: z.array(entry), evidence: z.array(evidence),
  consent: z.string(), authorization_id: id.nullable(), consent_text: delivery,
  estimate: z.string().nullable(), estimate_text: delivery, payment_text: delivery,
  invoice: z.string().nullable(), outstanding_cents: z.string().regex(/^(0|[1-9]\d*)$/).nullable(), reconciliation: z.boolean(),
}).strict().refine((item) => item.history.filter((h) => h.current).length === Math.min(1, item.history.length));
const visitSchema = z.object({
  actor_id: id, client_id: id, pet_id: id, appointment_id: id, appointment_version: version,
  encounter_id: id.nullable(), encounter_version: version.nullable(), can_record: z.boolean(),
  matching_plan: z.boolean(), status: appointmentState, procedures: z.array(procedure),
  prescriptions: z.array(z.object({id, authorization_id: id.nullable(), medication: z.string(), status: z.string(), release}).strict()),
  documents: z.array(z.object({id, file: z.string(), visibility: z.string(), release}).strict()),
  encounter_release: release,
  reminders: z.array(z.object({
    id, remind_at: when, channel: z.string(), status: z.string(), delivery: z.string().nullable(), eligibility: z.string(),
  })),
  followup: z.object({
    kind: z.enum(["pending", "later", "declined", "booked"]), followup_on: z.string().nullable(),
    booked_status: appointmentState.nullable(), booked_at: when.nullable(),
  }).strict().nullable(),
  vaccines: z.array(z.object({
    product: z.string(), due: z.string().nullable(), status: z.string(), reminders: z.boolean(),
  }).strict()),
}).strict();

export interface VisitTarget {
  actorId: string;
  appointmentId: string;
  clientId?: string;
  petId: string;
  encounterId?: string;
}
export interface ProcedureVisit extends z.infer<typeof visitSchema> {}
export interface VisitItem extends z.infer<typeof procedure> {}

export function parseProcedureVisit(value: unknown, target: VisitTarget) {
  const visit = visitSchema.parse(value);
  if (visit.actor_id !== target.actorId || visit.appointment_id !== target.appointmentId ||
      visit.pet_id !== target.petId || (target.clientId && visit.client_id !== target.clientId) ||
      (target.encounterId && visit.encounter_id !== target.encounterId) ||
      (visit.can_record && (!target.encounterId || !visit.encounter_version || !visit.matching_plan)) ||
      new Set(visit.procedures.map(item => item.id)).size !== visit.procedures.length) {
    throw new Error("This review belongs to another visit.");
  }
  return visit;
}

export function canRecordCare(item: VisitItem) {
  return item.consent === "unconfigured" || (item.consent === "approved" && Boolean(item.authorization_id));
}

export function currentEvidence(item: VisitItem) {
  return item.evidence.filter((record) => record.kind !== "lab" || ["collected", "resulted"].includes(record.status));
}

export function outcomeNeedsReview(item: VisitItem) {
  const current = item.history.find(h => h.current);
  if (!current || current.outcome !== "performed") return false;
  return current.authorization_id !== item.authorization_id || !canRecordCare(item) ||
    (current.source_id !== null && !currentEvidence(item).some(e => e.id === current.source_id && e.kind === current.source_type));
}

export function describeInvoice(item: VisitItem) {
  if (item.invoice === "retired") return "Procedure link removed";
  if (item.reconciliation) return "Payment needs reconciliation";
  if (!item.invoice) return "No linked invoice";
  if (item.invoice !== "issued" || item.outstanding_cents === null) return humanize(item.invoice);
  return item.outstanding_cents === "0" ? "Settled" : formatCents(item.outstanding_cents) + " outstanding";
}

export function humanize(state: string) {
  const words = state.toLowerCase().replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function describeText(state: string | null) {
  if (!state) return "";
  return Object.prototype.hasOwnProperty.call(textStates, state) ? textStates[state as keyof typeof textStates] : humanize(state);
}

export function describeRelease(value: z.infer<typeof release>) {
  if (!value) return "No record release";
  return [humanize(value.state), value.channel, describeText(value.delivery)].filter(Boolean).join(" · ");
}
