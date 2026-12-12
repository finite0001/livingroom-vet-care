import { z } from "zod";
import { matchesEvidence, receiptSchema, scopeSchema } from "../../../../supabase/functions/procedure-authorization/contract.ts";

const id = z.string().guid();
const version = z.number().int().positive();
const instant = z.string().datetime({ offset: true });
export const approvedTerms = z.object({
  procedure_id: id, procedure_version: version, revision: version,
  consent: z.string(), waiver: z.string().nullable(), liability: z.string().nullable(),
  reviewed_by: id, reviewer: z.string().nullable(), reviewed_at: instant, review_note: z.string(),
}).strict();
export interface ApprovedTerms extends z.infer<typeof approvedTerms> {}

const history = receiptSchema.extend({
  actor_id: id, issuer: z.string().nullable(), completed_at: instant.nullable(), authority_note: z.string(), primary_confirmed: z.boolean(),
  closure: z.object({
    request_id: id, actor_id: id.nullable(), closed_at: instant,
    state: z.enum(["revoked", "withdrawn", "superseded", "wrong_recipient", "changed"]), reason: z.string(),
  }).strict().nullable(),
}).refine(r => matchesEvidence(r) && (!r.closure || r.closure.request_id === r.id && r.closure.state === r.status));
export interface HistoryItem extends z.infer<typeof history> {}

const planned = z.object({
  id, name: z.string(), version, required: z.boolean(),
  scope: scopeSchema.nullable(), scope_hash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
}).strict().refine(p => p.scope ? Boolean(p.required && p.scope_hash && p.scope.procedure_id === p.id &&
  p.scope.procedure_version === p.version && p.scope.procedure_name === p.name) : p.scope_hash === null);
const visitSchema = z.object({
  actor_id: id, appointment_id: id, client_id: id, pet_id: id,
  patient_name: z.string(), owner_name: z.string(), has_primary: z.boolean(), can_issue: z.boolean(),
  planned: z.array(planned), history: z.array(history),
}).strict();
export interface AuthorizationVisit extends z.infer<typeof visitSchema> {}

export function parseAuthorizationVisit(value: unknown, actor: string, appointmentId: string, petId: string, clientId?: string) {
  const visit = visitSchema.parse(value);
  if (visit.actor_id !== actor || visit.pet_id !== petId || visit.appointment_id !== appointmentId ||
      clientId && visit.client_id !== clientId ||
      [...visit.planned, ...visit.history].some(row => row.scope &&
        (row.scope.pet_id !== petId || row.scope.appointment_id !== appointmentId))) {
    throw new Error("Review the current visit.");
  }
  return visit;
}
