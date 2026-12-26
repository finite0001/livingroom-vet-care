import { displayPhone } from "../../../lib/phone.ts";
import { z } from "zod";
import { sealStatusSchema, type SealStatus } from "../../../../supabase/functions/prescription-verification/contract.ts";
import { nativePrescriptionArtifactSchema } from "../prescriptions/prescription-api.ts";
import type { PrescriptionOperation } from "../prescriptions/prescription-state.ts";

const id = z.string().guid();
const instant = z.string().datetime({ offset: true });
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const portals = ["vetsource", "vetcove"] as const;
export type Portal = (typeof portals)[number];
export function isPortal(value: string): value is Portal {
  return value === "vetsource" || value === "vetcove";
}
const provider = z.enum([...portals, "cvs", "walgreens", "other", "owner"]);
const method = z.enum(["portal", "phone", "fax", "paper", "external_erx"]);
const portalState = z.object({ enabled: z.boolean(), revision: z.number().int().min(0) }).strict()
  .refine(value => !value.enabled || value.revision > 0);
const portalSettings = z.object({ vetsource: portalState, vetcove: portalState }).strict();
export interface PortalSettings extends z.infer<typeof portalSettings> {}
export function parsePortals(data: unknown, actor: string): PortalSettings {
  const result = z.object({ version: z.literal(1), actor_id: id, portals: portalSettings }).strict().parse(data);
  if (result.actor_id !== actor) throw new Error("Current administrator required.");
  return result.portals;
}
const stage = z.enum(["prepared", "in_progress", "submitted", "received", "declined", "not_sent", "resolved"]);
export { provider as pharmacyProviderSchema, stage as pharmacyStageSchema };
const state = z.enum(["active", "future", "expired", "cancelled", "replaced", "inactive"]);
const phone = z.string().regex(/^[2-9]\d{2}[2-9]\d{6}$/);
const plainText = (max: number) => z.string().min(1).refine(v =>
  v === v.trim() && [...v].length <= max && !/https?:\/\/|www\.|@/i.test(v)
  && ![...v].some(c => (c.charCodeAt(0) < 32 && c !== "\t" && c !== "\n") || c.charCodeAt(0) === 127));

export type Provider = z.infer<typeof provider>;
export type Method = z.infer<typeof method>;
export type Stage = z.infer<typeof stage>;

export const pharmacyBase = "/hub/tools/pharmacies";
export function pharmacyPath(authorizationId: string, petId: string, clientId: string) {
  return pharmacyBase + "?" + new URLSearchParams({ order: authorizationId, pet: petId, client: clientId });
}

export interface Target { authorization_id: string; pet_id: string; client_id: string }
const target = z.object({ authorization_id: id, pet_id: id, client_id: id }).strict();

export function parseTarget(params: URLSearchParams): Target | null {
  if (!["order", "pet", "client"].every(k => params.getAll(k).length === 1)) return null;
  const result = target.safeParse({
    authorization_id: params.get("order"), pet_id: params.get("pet"), client_id: params.get("client"),
  });
  return result.success ? result.data : null;
}

const providers: Record<Provider, string> = {
  vetsource: "Vetsource", vetcove: "Vetcove", cvs: "CVS", walgreens: "Walgreens", other: "Other pharmacy", owner: "Paper for owner",
};
export const providerLabel = (value: Provider) => providers[value];
export const methods: Record<Method, string> = {
  portal: "Practice portal", external_erx: "Separate e-prescribing service",
  phone: "Phone", fax: "Fax", paper: "Paper original",
};
const stages: Record<Stage, string> = {
  prepared: "Ready for veterinarian review", in_progress: "Handoff in progress", submitted: "Awaiting pharmacy reply",
  received: "Pharmacy receipt confirmed", declined: "Pharmacy declined", not_sent: "Confirmed unsent", resolved: "Follow-up closed",
};
export function stageLabel(value: Stage | null, destination?: Provider | null) {
  if (destination === "owner" && value === "submitted") return "Original given to owner";
  return value ? stages[value] : "Choose a pharmacy";
}

// These are the only off-site destinations. Never append chart data, a
// location, a reference or a session identifier to a provider link.
export const resources = {
  vetsource: "https://practice.securevetsource.com/login",
  vetcove: "https://pharmacy.vetcove.com/clinic",
  cvs: "https://www.cvs.com/store-locator/landing",
  walgreens: "https://www.walgreens.com/storelocator/find.jsp",
} as const;

// Reserved services must never be reintroduced through a free-text pharmacy
// or service name. Apply the same rule as the server, only to destination fields.
export function reservedName(value: string | null) {
  return /(chewy|practicehub|vetsource|vetcove)/.test((value ?? "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, ""));
}

export const destinationSchema = z.object({
  provider, method, name: plainText(120).nullable(), address: plainText(300).nullable(),
  phone: phone.nullable(), fax: phone.nullable(), service: plainText(100).nullable(),
  portal_revision: z.number().int().positive().optional(),
}).strict().refine(d => {
  const noContact = !d.name && !d.address && !d.phone && !d.fax && !d.service;
  if (isPortal(d.provider)) return d.method === "portal" && !!d.portal_revision && noContact;
  if (d.provider === "owner") return d.method === "paper" && d.portal_revision === undefined && noContact;
  return d.method !== "portal" && d.portal_revision === undefined && Boolean(d.address && d.phone)
    && ![d.name, d.address, d.service].some(reservedName)
    && (d.provider === "other") === !!d.name && (d.method === "fax") === !!d.fax
    && (d.method === "external_erx") === !!d.service;
});
export interface Destination extends z.infer<typeof destinationSchema> {}

export function destinationCurrent(d: Destination, settings: PortalSettings) {
  if (d.provider === "owner") return d.method === "paper";
  if (!isPortal(d.provider)) return d.method !== "portal";
  const setting = settings[d.provider];
  return setting.enabled && d.portal_revision === setting.revision;
}

export function normalizePhone(value: string) {
  if (!/^\+?[\d.\s()-]+$/.test(value.trim())) return "";
  return value.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
}
export const formatPhone = (value: string) => displayPhone(value);

export interface PharmacyFields {
  provider: Provider | "";
  method: Method | "";
  name: string;
  address: string;
  phone: string;
  fax: string;
  service: string;
}

export function initialFields(saved?: Destination | null): PharmacyFields {
  return {
    provider: saved?.provider ?? "", method: saved?.method ?? "", name: saved?.name ?? "",
    address: saved?.address ?? "", phone: saved?.phone ? formatPhone(saved.phone) : "",
    fax: saved?.fax ? formatPhone(saved.fax) : "", service: saved?.service ?? "",
  };
}

export function validateFields(f: PharmacyFields, settings: PortalSettings) {
  if (f.provider === "owner") {
    return destinationSchema.safeParse({
      provider: f.provider, method: f.method, name: null, address: null, phone: null, fax: null, service: null,
    });
  }
  if (isPortal(f.provider)) {
    const setting = settings[f.provider];
    return destinationSchema.safeParse({
      provider: f.provider, method: f.method, name: null, address: null, phone: null, fax: null, service: null,
      portal_revision: setting.enabled ? setting.revision : undefined,
    });
  }
  return destinationSchema.safeParse({
    provider: f.provider, method: f.method,
    name: f.provider === "other" ? f.name.trim() : null,
    address: f.address.trim(),
    phone: normalizePhone(f.phone),
    fax: f.method === "fax" ? normalizePhone(f.fax) : null,
    service: f.method === "external_erx" ? f.service.trim() : null,
  });
}

const eventSchema = z.object({
  id, authorization_id: id, authorization_hash: hash, event_version: z.number().int().positive(), prior_event_id: id.nullable(),
  actor_id: id, actor_name: z.string().nullable(), stage, destination: destinationSchema,
  note: plainText(500).nullable(), created_at: instant,
}).strict().refine(e => (e.stage === "prepared" || e.stage === "in_progress") === (e.note === null));
export interface PharmacyEvent extends z.infer<typeof eventSchema> {}

const routeSchema = target.extend({
  version: z.literal(1), actor_id: id, authorization_hash: hash, state, signer_eligible: z.boolean(), can_resolve: z.boolean(),
  blocked_by: id.nullable(), replacement_id: id.nullable(), previous_destination: destinationSchema.nullable(),
  artifact: nativePrescriptionArtifactSchema, events: z.array(eventSchema), portals: portalSettings,
});
export interface PharmacyRoute extends z.infer<typeof routeSchema> {}
const rowSchema = target.extend({
  pet_name: z.string(), client_name: z.string(), medication: z.string(), strength: z.string(), signer: z.string(),
  signed_at: instant, expires_on: z.string().date(), state, stage: stage.nullable(), provider: provider.nullable(),
  pharmacy_name: z.string().nullable(), follow_up: z.boolean(), recheck_destination: z.boolean(), updated_at: instant,
}).refine(row => (row.stage === null) === (row.provider === null) && (row.provider === "other") === !!row.pharmacy_name);
export interface PharmacyRow extends z.infer<typeof rowSchema> {}
const pageSchema = z.object({
  version: z.literal(1), actor_id: id, items: z.array(rowSchema).max(25), next_after: id.nullable(),
}).strict();

export function parsePage(value: unknown, actor: string, after: string | null) {
  const page = pageSchema.parse(value);
  const ids = page.items.map(row => row.authorization_id);
  if (actor !== page.actor_id || new Set(ids).size !== ids.length || (after && ids.includes(after))
    || (page.next_after && (ids.length !== 25 || page.next_after !== ids[24]))) {
    throw new Error("Pharmacy queue identity changed.");
  }
  return page;
}

export function sameDestination(a: Destination, b: Destination) {
  return a.provider === b.provider && a.method === b.method && a.name === b.name && a.phone === b.phone
    && a.fax === b.fax && a.address === b.address && a.service === b.service && a.portal_revision === b.portal_revision;
}

export function parseRoute(value: unknown, actor: string, expected: Target) {
  const r = routeSchema.parse(value);
  const a = r.artifact;
  if (r.actor_id !== actor || r.authorization_id !== expected.authorization_id || r.pet_id !== expected.pet_id
    || r.client_id !== expected.client_id || a.authorization_id !== r.authorization_id || a.patient.id !== r.pet_id
    || a.household.id !== r.client_id || a.authorization_hash !== r.authorization_hash || a.fulfillment_mode !== "external_pharmacy"
    || a.signature_name !== a.prescriber.name || (r.signer_eligible && a.prescriber.user_id !== actor)
    || (r.state === "replaced") !== !!r.replacement_id || a.starts_on > a.expires_on) {
    throw new Error("Signed order identity changed.");
  }
  const ids = new Set<string>();
  r.events.forEach((event, i) => {
    const prior = r.events[i + 1];
    if (event.authorization_id !== r.authorization_id || event.authorization_hash !== r.authorization_hash || ids.has(event.id)
      || !nextStages(prior?.stage).includes(event.stage)
      || event.event_version !== r.events.length - i || event.prior_event_id !== (prior?.id ?? null)
      || (event.stage !== "prepared" && (!prior || !sameDestination(prior.destination, event.destination)))
      || (signerActions.includes(event.stage) && event.actor_id !== a.prescriber.user_id)) {
      throw new Error("Pharmacy history does not match this order.");
    }
    ids.add(event.id);
  });
  if (r.previous_destination && (r.previous_destination.provider === "owner"
    || !destinationCurrent(r.previous_destination, r.portals))) r.previous_destination = null;
  return r;
}

const signerActions: Stage[] = ["in_progress", "submitted", "not_sent"];
export function followUpRequired(r: PharmacyRoute) {
  const latest = r.events[0]?.stage;
  return latest === "in_progress" || latest === "submitted"
    || (latest === "prepared" && r.state === "active" && !destinationCurrent(r.events[0].destination, r.portals))
    || (latest === "received" && ["cancelled", "replaced", "inactive"].includes(r.state))
    || (latest === "declined" && r.state === "active");
}

// Validate the event graph on reads as well as when offering a new action.
function nextStages(previous?: Stage): Stage[] {
  switch (previous) {
    case "in_progress": return ["submitted", "not_sent", "resolved"];
    case "submitted": return ["received", "declined", "resolved"];
    case "prepared": return ["in_progress", "prepared", "submitted"];
    case "received": return ["declined", "resolved"];
    case "resolved": return [];
    default: return ["prepared"];
  }
}

export function requiresClassification(r: PharmacyRoute, action: Stage) {
  return action === "in_progress" || (action === "submitted" && r.events[0]?.stage === "prepared");
}

export function availableActions(r: PharmacyRoute): Stage[] {
  if (r.state !== "active") return r.can_resolve && r.state !== "future" && followUpRequired(r) ? ["resolved"] : [];
  if (r.blocked_by) return [];
  const latest = r.events[0];
  if (latest?.stage === "prepared" && !destinationCurrent(latest.destination, r.portals)) return ["prepared"];
  return nextStages(r.events[0]?.stage)
    .filter(action => action !== "resolved" && (r.signer_eligible || !signerActions.includes(action)));
}

export function parseSealStatus(value: unknown, route: PharmacyRoute): SealStatus {
  const status = sealStatusSchema.parse(value);
  const event = status.seal && route.events.find(e => e.id === status.seal?.event_id);
  if (status.actor_id !== route.actor_id || status.authorization_id !== route.authorization_id ||
      (status.seal && (event?.stage !== "in_progress" || event.destination.method !== "paper"))) {
    throw new Error("QR status does not match this order.");
  }
  return status;
}

export function requiresPaperStatus(r: PharmacyRoute, action: Stage | null) {
  const latest = r.events[0];
  return action === "submitted" && latest?.stage === "in_progress" && latest.destination.method === "paper";
}

export function currentPaperId(r: PharmacyRoute, status: SealStatus) {
  const seal = status.seal;
  return seal && !seal.revoked_at && seal.event_id === r.events[0]?.id ? seal.id : null;
}

export const sealLabel = (id: string) => "Seal ID " + id.slice(0, 8).toUpperCase();

interface PaperReview { status: SealStatus; confirmedId: string | null }

export function pharmacyAction(r: PharmacyRoute, action: Stage, destination: Destination | null,
  note: string, reviewed: boolean, noncontrolled: boolean, paper?: PaperReview): PrescriptionOperation {
  if (requiresPaperStatus(r, action) !== Boolean(paper)) throw new Error("Review paper verification first.");
  const sealId = paper && currentPaperId(r, parseSealStatus(paper.status, r));
  if (paper && paper.confirmedId !== sealId) throw new Error("Check the Seal ID on the signed original.");
  if (!availableActions(r).includes(action) || !reviewed || requiresClassification(r, action) !== noncontrolled
    || (action === "prepared") !== !!destination || (destination && !destinationCurrent(destination, r.portals))
    || ["prepared", "in_progress"].includes(action) !== !note.trim()) {
    throw new Error("Check the selected action, details and confirmation.");
  }
  return {
    id: crypto.randomUUID(), kind: action,
    payload: {
      authorization_id: r.authorization_id, pet_id: r.pet_id, client_id: r.client_id, authorization_hash: r.authorization_hash,
      expected_event_id: r.events[0]?.id ?? null, stage: action,
      destination: destination ? destinationSchema.parse(destination) : null,
      note: note.trim() ? plainText(500).parse(note.trim()) : null,
      attest_review: true, attest_noncontrolled: noncontrolled,
      ...(sealId ? { paper_seal_id: sealId } : {}),
    },
  };
}

// Both a normal response and a recovered write must match the frozen request.
export function parseReceipt(value: unknown, r: PharmacyRoute, op: Readonly<PrescriptionOperation>) {
  const event = eventSchema.parse(value);
  const destination = destinationSchema.parse(op.payload.destination ?? r.events[0]?.destination);
  if (event.id !== op.id || event.actor_id !== r.actor_id || event.authorization_id !== r.authorization_id
    || event.authorization_hash !== r.authorization_hash || event.event_version !== r.events.length + 1
    || event.prior_event_id !== op.payload.expected_event_id || event.stage !== op.kind
    || event.note !== op.payload.note || !sameDestination(event.destination, destination)) {
    throw new Error("Could not match the saved action to this order.");
  }
  return event;
}
