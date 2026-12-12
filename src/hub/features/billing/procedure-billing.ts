import { z } from "zod";
import { householdHref, patientHref } from "../patient-360/model.ts";

const id = z.string().guid();
const revision = z.number().int().positive();
const cents = z.string().regex(/^(0|[1-9]\d{0,18})$/);
const instant = z.string().datetime({ offset: true });
export const serviceSchema = z.object({
  id, version: revision, name: z.string().min(1), unit: z.string().min(1),
  unit_price_cents: z.number().int().positive().max(100000000),
}).strict();
export interface ReviewedService extends z.infer<typeof serviceSchema> {}

export const billingDecisionLabels = {
  service: "Reviewed service fee",
  included: "Included in another fee",
  case_specific: "Select a service for each visit",
  treatment: "Use the recorded treatment charge",
} as const;
export const pricingSchema = z.object({
  id, procedure_id: id, procedure_version: revision, version: revision,
  decision: z.enum(["service", "included", "case_specific", "treatment"]),
  review_note: z.string().min(1).max(1000), reviewed_at: instant, actor_id: id,
  service: serviceSchema.nullable(), current: z.boolean(),
}).strict().refine(r => (r.decision === "service") === Boolean(r.service));
export interface ProcedurePricing extends z.infer<typeof pricingSchema> {}

const visitSchema = z.object({
  appointment_id: id, appointment_version: revision, encounter_id: id,
  procedure_id: id, procedure_version: revision, review_id: id,
}).strict();
export interface ProcedureSource extends z.infer<typeof visitSchema> {}
export const estimateSourceSchema = visitSchema.extend({ line_id: id });
export interface ProcedureEstimateSource extends z.infer<typeof estimateSourceSchema> {}
const publication = z.object({
  estimate_id: id, draft_version: revision, publication_id: id,
  title: z.string().min(1), total_cents: cents, decision: z.literal("accept").nullable(),
}).strict();
const estimateSchema = publication.extend({
  publication_id: id.nullable(), decision: z.enum(["accept", "decline"]).nullable(),
  decided_at: instant.nullable(), source: estimateSourceSchema, service: serviceSchema,
  quantity: z.string().regex(/^(?:0|[1-9]\d{0,10})(?:\.\d{0,2}[1-9])?$/).refine(q => q !== "0"),
  status: z.enum(["draft", "pending", "accepted", "declined", "expired", "withdrawn"]),
}).refine(e =>
  (e.status === "accepted") === (e.decision === "accept") &&
  (e.status === "declined") === (e.decision === "decline") &&
  (e.status === "draft" || e.status === "withdrawn") === (e.publication_id === null),
);
export const invoiceSchema = z.object({
  item_id: id, invoice_id: id, invoice_version: revision, linked_version: revision,
  estimate_id: id.nullable(), draft_version: revision.nullable(), publication_id: id.nullable(),
  review_id: id, treatment_id: id.nullable(),
  status: z.enum(["draft", "issued", "void", "retired"]),
  description: z.string(), quantity: z.string(), amount_cents: cents,
  total_cents: cents.nullable(), outstanding_cents: cents.nullable(), reconciliation: z.boolean(),
}).strict().refine(i =>
  i.invoice_version >= i.linked_version &&
  (i.estimate_id === null) === (i.publication_id === null) &&
  (i.estimate_id === null) === (i.draft_version === null) &&
  (i.status === "issued") === (i.outstanding_cents !== null) &&
  (i.treatment_id === null || i.treatment_id === i.item_id),
);
export interface ProcedureInvoice extends z.infer<typeof invoiceSchema> {}
const treatmentSchema = z.object({
  id, invoice_id: id, invoice_version: revision, event_version: revision, procedure_ids: z.array(id),
  description: z.string(), amount_cents: cents, administered_at: instant,
}).strict();
const procedureSchema = z.object({
  procedure_id: id, procedure_version: revision,
  pricing: pricingSchema.nullable(), estimate: estimateSchema.nullable(),
  current_estimate: publication.nullable(), invoice: invoiceSchema.nullable(),
}).strict();
export interface ProcedureBillingItem extends z.infer<typeof procedureSchema> {}
const billingSchema = z.object({
  actor_id: id, client_id: id, pet_id: id, encounter_id: id, appointment_id: id,
  appointment_version: revision, actionable: z.boolean(),
  procedures: z.array(procedureSchema).min(1), treatments: z.array(treatmentSchema),
}).strict();
export interface ProcedureBilling extends z.infer<typeof billingSchema> {}

export function parseProcedureBilling(value: unknown, actor: string, pet: string, encounter: string): ProcedureBilling {
  const result = billingSchema.parse(value);
  const mismatch = new Error("The billing details differ from this visit. Refresh the appointment.");
  if (result.actor_id !== actor || result.pet_id !== pet || result.encounter_id !== encounter ||
      new Set(result.procedures.map(p => p.procedure_id)).size !== result.procedures.length) throw mismatch;
  for (const p of result.procedures) {
    if (p.pricing && p.pricing.procedure_id !== p.procedure_id) throw mismatch;
    const source = p.estimate?.source;
    if (source && (source.procedure_id !== p.procedure_id || source.procedure_version !== p.procedure_version ||
        source.appointment_id !== result.appointment_id || source.appointment_version !== result.appointment_version ||
        source.encounter_id !== encounter)) throw mismatch;
    const current = p.current_estimate;
    if (Boolean(current) !== (p.estimate?.status === "pending" || p.estimate?.status === "accepted")) throw mismatch;
    if (current && (current.estimate_id !== p.estimate?.estimate_id || current.draft_version !== p.estimate.draft_version ||
        current.publication_id !== p.estimate.publication_id || current.decision !== p.estimate.decision ||
        current.total_cents !== p.estimate.total_cents || current.title !== p.estimate.title)) throw mismatch;
  }
  return result;
}

export function procedureSource(visit: ProcedureBilling, item: ProcedureBillingItem): ProcedureSource | null {
  if (!visit.actionable || !item.pricing?.current || item.pricing.procedure_version !== item.procedure_version ||
      item.pricing.procedure_id !== item.procedure_id || !visit.procedures.includes(item)) return null;
  return {
    appointment_id: visit.appointment_id, appointment_version: visit.appointment_version,
    encounter_id: visit.encounter_id, procedure_id: item.procedure_id,
    procedure_version: item.procedure_version, review_id: item.pricing.id,
  };
}

export function procedureInvoiceLive(invoice?: ProcedureInvoice | null) {
  return invoice?.status === "draft" || invoice?.status === "issued";
}

export function billingAmount(value: string | number) {
  const amount = BigInt(value);
  return "$" + (amount / 100n).toLocaleString("en-US") + "." + String(amount % 100n).padStart(2, "0");
}

export function serviceTotalCents(service: ReviewedService, quantity: string) {
  if (!/^(?:0|[1-9]\d{0,10})(?:\.\d{1,3})?$/.test(quantity)) return null;
  const [whole, fraction = ""] = quantity.split(".");
  const q = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, "0"));
  const amount = (q * BigInt(service.unit_price_cents) + 500n) / 1000n;
  return amount > 0n && amount <= 9223372036854775807n ? String(amount) : null;
}

export function invoiceLabel(invoice: ProcedureInvoice) {
  if (invoice.status === "retired") return invoice.treatment_id ? "Treatment link removed" : "Service proposal removed";
  if (invoice.status === "void") return "Voided invoice";
  if (invoice.status === "draft") return "Draft invoice";
  if (invoice.reconciliation) return "Payment needs reconciliation";
  if (invoice.outstanding_cents === "0") return "No balance due";
  return billingAmount(invoice.outstanding_cents) + " due";
}

export const originSchema = z.object({
  id, pet_id: id, appointment_id: id, encounter_id: id, procedure_id: id, name: z.string(),
}).strict();
export interface BillingOrigin extends z.infer<typeof originSchema> {}

export const invoiceOriginSchema = originSchema.extend({
  retired: z.boolean(), treatment: z.boolean(), item_id: id,
  linked_version: revision, invoice_version: revision,
  description: z.string(), quantity: z.string().regex(/^\d+(?:\.\d{1,3})?$/),
  unit_price_cents: cents, amount_cents: cents,
}).refine(row => row.invoice_version >= row.linked_version);
export interface ProcedureInvoiceOrigin extends z.infer<typeof invoiceOriginSchema> {}

interface PostedCharge {
  id: string;
  pet_id: string | null;
  amount_cents: number;
}

/** Show each charge once. A removed treatment link retains its real invoice item. */
export function procedureDraftReview(invoice: { id: string; version: number; status: string },
  posted: PostedCharge[], origins: ProcedureInvoiceOrigin[]) {
  const suggestions = origins.filter(o => invoice.status === "draft" && !o.treatment && !o.retired);
  const expected = new Set<string>();
  let stale = false;
  for (const row of origins) {
    if (row.id !== invoice.id || row.invoice_version !== invoice.version) stale = true;
    if (row.retired && !row.treatment) continue;
    expected.add(row.item_id);
    const charge = posted.find(p => p.id === row.item_id);
    if (!row.treatment && invoice.status === "draft") {
      if (charge || !Number.isSafeInteger(Number(row.amount_cents))) stale = true;
    } else if (!charge || charge.pet_id !== row.pet_id || String(charge.amount_cents) !== row.amount_cents) {
      stale = true;
    }
  }
  return { suggestions, reviewedItems: Array.from(expected), stale };
}

export function procedureBillingHref(client: string, section: "invoices" | "estimates", source: Pick<BillingOrigin,
  "pet_id" | "appointment_id" | "encounter_id" | "procedure_id">) {
  const context = new URLSearchParams({
    planned_pet: source.pet_id, planned_appointment: source.appointment_id,
    planned_encounter: source.encounter_id, planned_procedure: source.procedure_id,
  });
  return householdHref(client, "billing", section) + "&" + context;
}

export function visitTreatmentsHref(pet: string, appointment: string) {
  return patientHref(pet, "medical", "treatments") + "&usage_appointment=" + encodeURIComponent(appointment);
}
