import { supabase } from "@/integrations/supabase/client";
import {
  issuedSealSchema, matchesSealOrigin, type IssuedSeal, type SealStatus,
} from "../../../../supabase/functions/prescription-verification/contract.ts";
import { createPrescriptionApi } from "../prescriptions/prescription-api.ts";
import { renderReviewedPrescriptionCopy } from "../prescriptions/prescription-print.ts";
import type { PrescriptionOperation } from "../prescriptions/prescription-state.ts";
import { destinationCurrent, parsePage, parsePortals, parseReceipt, parseRoute, parseSealStatus, sameDestination,
  type PharmacyRoute, type Portal, type Target } from "./model.ts";

interface PharmacyDatabase {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

async function rpc(name: string, actor: string, args: Record<string, unknown>) {
  const db = supabase as unknown as PharmacyDatabase;
  const { data, error } = await db.rpc(name, { ...args, p_actor_id: actor });
  if (error) throw error;
  return data;
}

export async function readPortals(actor: string) {
  return parsePortals(await rpc("read_external_pharmacy_portals", actor, {}), actor);
}

export async function setPortal(actor: string, operationId: string, provider: Portal, enabled: boolean, expectedRevision: number) {
  const revision = await rpc("set_external_pharmacy_portal", actor, {
    p_id: operationId, p_provider: provider, p_enabled: enabled, p_expected_revision: expectedRevision,
  });
  if (revision !== expectedRevision + 1) throw new Error("Check the latest pharmacy settings.");
  return revision;
}

export async function listPharmacyWork(actor: string, filter: "open" | "follow_up" | "all",
  search: string, after: string | null) {
  return parsePage(await rpc("list_external_pharmacy_work", actor, {
    p_filter: filter, p_search: search.trim(), p_after: after,
  }), actor, after);
}

export async function readRoute(actor: string, target: Target) {
  return parseRoute(await rpc("read_external_pharmacy_route", actor, {
    p_authorization_id: target.authorization_id, p_pet_id: target.pet_id, p_client_id: target.client_id,
  }), actor, target);
}

export async function recordEvent(route: PharmacyRoute, operation: Readonly<PrescriptionOperation>) {
  const data = await rpc("record_external_pharmacy_event", route.actor_id, {
    p_id: operation.id, p_request: operation.payload,
  });
  return parseReceipt(data, route, operation);
}

export async function recoverEvent(route: PharmacyRoute, operation: Readonly<PrescriptionOperation>) {
  const data = await rpc("read_external_pharmacy_event", route.actor_id, { p_id: operation.id });
  return data === null ? null : parseReceipt(data, route, operation);
}

// Always check with the server before showing the handoff again. A tab may
// have been left open across cancellation, replacement or a change in access.
export async function checkHandoff(route: PharmacyRoute) {
  const current = await readRoute(route.actor_id, route);
  if (!current.signer_eligible || current.state !== "active" || current.blocked_by
    || current.authorization_hash !== route.authorization_hash || current.events[0]?.stage !== "in_progress"
    || current.events[0].id !== route.events[0]?.id
    || !sameDestination(current.events[0].destination, route.events[0].destination)
    || !destinationCurrent(current.events[0].destination, current.portals)) {
    throw new Error("The handoff changed. Refresh the order.");
  }
  return current;
}

// Use the chart's existing status-aware copy. Printing has no event or
// dispensing side effect and a printout alone cannot confirm delivery.
export async function readHandoffPrint(route: PharmacyRoute) {
  const api = createPrescriptionApi(supabase, route.actor_id, route.pet_id);
  const order = await api.readAuthorization(route.authorization_id);
  if (!order || order.client_id !== route.client_id || order.authorization_hash !== route.authorization_hash
    || order.artifact.fulfillment_mode !== "external_pharmacy") throw new Error("Order changed.");
  const bundle = await api.readPrint(order);
  const verified = await checkHandoff(route);
  if (bundle.status.state !== "active") throw new Error("Order no longer active.");
  return { verified, bundle };
}

export async function readOrderCopy(route: PharmacyRoute) {
  const { bundle } = await readHandoffPrint(route);
  return renderReviewedPrescriptionCopy(bundle, {
    patientId: route.pet_id, authorizationId: route.authorization_id, dispenseId: null,
  });
}

function sealTarget(route: PharmacyRoute) {
  return { p_authorization_id: route.authorization_id, p_pet_id: route.pet_id, p_client_id: route.client_id };
}

export async function readPaperSeal(route: PharmacyRoute) {
  const data = await rpc("read_prescription_seal", route.actor_id, sealTarget(route));
  return parseSealStatus(data, route);
}

export async function revokePaperSeal(route: PharmacyRoute, seal: NonNullable<SealStatus["seal"]>) {
  if (!route.signer_eligible || seal.revoked_at) throw new Error("Current prescriber required.");
  const data = await rpc("revoke_prescription_seal", route.actor_id, { ...sealTarget(route), p_seal_id: seal.id });
  const status = parseSealStatus(data, route);
  if (!status.seal?.revoked_at || status.seal.id !== seal.id || status.seal.event_id !== seal.event_id) {
    throw new Error("Could not confirm which QR was voided.");
  }
  return status;
}

// The URL and printed code are needed only for this download. Keep them out
// of the query cache, browser storage, navigation and staff-facing errors.
export async function issuePaperSeal(route: PharmacyRoute, previous: SealStatus): Promise<IssuedSeal> {
  const event = route.events[0];
  if (!route.signer_eligible || route.state !== "active" || route.blocked_by || event?.stage !== "in_progress"
    || event.destination.method !== "paper" || event.actor_id !== route.actor_id) throw new Error("Paper handoff required.");
  const expected = parseSealStatus(previous, route).seal?.id ?? null;
  const { data, error } = await supabase.functions.invoke("prescription-verification", {
    body: {
      action: "issue", actor_id: route.actor_id, authorization_id: route.authorization_id,
      authorization_hash: route.authorization_hash, pet_id: route.pet_id, client_id: route.client_id,
      event_id: event.id, expected_seal_id: expected,
    },
  });
  if (error) throw error;
  const issued = issuedSealSchema.parse(data);
  const { seal } = parseSealStatus(issued.status, route);
  if (!seal || seal.revoked_at || seal.id === expected || seal.event_id !== event.id ||
      !matchesSealOrigin(issued.url, window.location.origin)) {
    throw new Error("Could not verify the new QR.");
  }
  return issued;
}
