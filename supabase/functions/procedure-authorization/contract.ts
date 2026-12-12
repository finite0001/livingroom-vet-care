import { z } from "zod";

const id = z.string().guid().refine(value => value === value.toLowerCase());
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const date = z.string().datetime({ offset: true });
const name = z.string().trim().min(1).max(200).regex(/^[^\r\n\t]+$/);
const relation = z.enum(["owner", "authorized_agent"]);
const wording = z.string().min(1).max(12000);
export const termsSchema = z.object({ consent: wording, waiver: wording.optional(), liability: wording.optional() }).strict();
const choices = z.object({ consent: z.boolean(), waiver: z.boolean().optional(), liability: z.boolean().optional() }).strict();
export interface AuthorizationTerms extends z.infer<typeof termsSchema> {}
export interface AuthorizationChoices extends z.infer<typeof choices> {}
export const sections = ["consent", "waiver", "liability"] as const;
// Keep historical signatures and their receipt wording aligned with the SQL version.
export const attestations = {
  1: "I have authority to decide for this pet. I reviewed the form and sign my choices electronically.",
} as const;

export const scopeSchema = z.object({
  appointment_id: id, scheduled_at: date, visit_type: z.enum(["clinic", "housecall", "teleconsult"]), pet_id: id,
  patient_name: z.string().min(1), species: z.string().min(1),
  procedure_id: id, procedure_name: z.string().min(1),
  procedure_version: z.number().int().positive(), revision: z.number().int().positive(),
  terms: termsSchema,
  estimate: z.object({
    estimate_id: id, draft_version: z.number().int().positive(), publication_id: id,
    title: z.string().min(1), total_cents: z.string().regex(/^\d+$/),
  }).strict().nullable(),
}).strict();
export interface AuthorizationScope extends z.infer<typeof scopeSchema> {}

const signed = z.object({
  request_id: id, scope_hash: digest, signer_name: name, relationship: relation,
  choices, approved: z.boolean(), signed_at: date, attestation_version: z.literal(1),
}).strict();
export const receiptSchema = z.object({
  id, recipient_name: name, relationship: relation,
  scope: scopeSchema, scope_hash: digest, issued_at: date, expires_at: date,
  status: z.enum(["pending", "approved", "declined", "withdrawn", "revoked", "wrong_recipient", "changed", "expired", "superseded"]),
  decision: signed.nullable(),
}).strict();
export interface AuthorizationReceipt extends z.infer<typeof receiptSchema> {}

export function matchesEvidence(r: AuthorizationReceipt): boolean {
  const d = r.decision;
  if (!d) return !["approved", "declined", "withdrawn"].includes(r.status);
  return d.request_id === r.id && d.scope_hash === r.scope_hash &&
    d.relationship === r.relationship && d.signer_name.toLowerCase() === r.recipient_name.toLowerCase() &&
    sections.every(key => (key in r.scope.terms) === (key in d.choices)) &&
    d.approved === Object.values(d.choices).every(Boolean) &&
    !["pending", "wrong_recipient"].includes(r.status) &&
    (r.status !== "approved" && r.status !== "withdrawn" || d.approved) &&
    (r.status !== "declined" || !d.approved);
}

export const publicReceiptSchema = receiptSchema.extend({
  status: z.enum(["pending", "approved", "declined", "withdrawn"]),
  can_withdraw: z.boolean(), withdrawn_at: date.optional(),
}).refine(r => matchesEvidence(r) && (r.status === "withdrawn") === !!r.withdrawn_at &&
  (!r.can_withdraw || r.status === "approved"));
export interface PublicReceipt extends z.infer<typeof publicReceiptSchema> {}

export const issueSchema = z.object({
  action: z.literal("issue"), request_id: id, actor_id: id,
  appointment_id: id, pet_id: id, client_id: id, procedure_id: id,
  scope_hash: digest, recipient_name: name, relationship: relation,
  authority_note: z.string().trim().min(1).max(500), primary_confirmed: z.boolean(),
  confirmed: z.literal(true), hours: z.union([z.literal(24), z.literal(72), z.literal(168), z.literal(720)]),
}).strict();
export const staffSchema = z.discriminatedUnion("action", [
  issueSchema,
  z.object({ action: z.literal("recover"), request_id: id, actor_id: id }).strict(),
]);
export type StaffRequest = z.infer<typeof staffSchema>;
export const handoffSchema = z.object({
  id, url: z.string().url(), code: z.string().regex(/^\d{8}$/), expires_at: date,
}).strict();
export interface AuthorizationHandoff extends z.infer<typeof handoffSchema> {}

const identity = z.object({ name, relationship: relation, code: z.string().regex(/^\d{8}$/) }).strict();
export interface Signer extends z.infer<typeof identity> {}
const confirmation = identity.extend({ request_id: id, scope_hash: digest, signature: name, attested: z.literal(true) });
export const publicRequestSchema = z.discriminatedUnion("action", [
  identity.extend({ action: z.literal("open"), request_id: id }),
  confirmation.extend({ action: z.literal("decide"), choices }),
  confirmation.extend({ action: z.literal("withdraw") }),
  z.object({ action: z.literal("wrong_recipient"), request_id: id }).strict(),
]);
export type PublicRequest = z.infer<typeof publicRequestSchema>;

export async function readLimitedAuthorizationJson(source: Request | Response, limit: number): Promise<unknown> {
  const size = source.headers.get("content-length");
  if (source.headers.get("content-type")?.split(";")[0].trim() !== "application/json" ||
      (size && (!/^\d+$/.test(size) || Number(size) > limit)) || !source.body) {
    throw new Error("Invalid response");
  }
  const reader = source.body.getReader();
  const text = new TextDecoder("utf-8", { fatal: true });
  let result = "";
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > limit) throw new Error("Invalid response");
      result += text.decode(value, { stream: true });
    }
    return JSON.parse(result + text.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
