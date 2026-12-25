import { staffFetch } from "../../contexts/auth-request-state.ts";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import {
  handoffSchema, readLimitedAuthorizationJson, staffSchema,
  type StaffRequest,
} from "../../../../supabase/functions/procedure-authorization/contract.ts";

import { approvedTerms, parseAuthorizationVisit } from "./model.ts";
export type { ApprovedTerms, AuthorizationVisit, HistoryItem } from "./model.ts";

// The hosted types are managed separately. Keep the new RPC surface local.
interface AuthorizationDb {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}
async function rpc(name: string, actor: string, args: Record<string, unknown>) {
  const db = supabase as unknown as AuthorizationDb;
  const { data, error } = await db.rpc(name, { ...args, p_actor_id: actor });
  if (error) throw error;
  return data;
}

export async function readTerms(actor: string, procedureId: string) {
  const rows = z.array(approvedTerms).parse(await rpc("read_procedure_authorization_terms", actor, { p_procedure_id: procedureId }));
  if (rows.some(row => row.procedure_id !== procedureId)) throw new Error("Mismatched procedure.");
  return rows;
}

export async function readVisit(actor: string, appointmentId: string, petId: string, clientId?: string) {
  const value = await rpc("read_procedure_authorizations", actor, {
    p_appointment_id: appointmentId, p_pet_id: petId,
  });
  return parseAuthorizationVisit(value, actor, appointmentId, petId, clientId);
}

export async function revokeRequest(actor: string, requestId: string, reason: string) {
  const revoked = await rpc("revoke_procedure_authorization", actor, { p_request_id: requestId, p_reason: reason.trim() });
  if (revoked !== requestId) throw new Error("Review the current authorization.");
}

// Handoff credentials must never enter a persistent query or mutation cache.
export async function getHandoff(request: StaffRequest, signal: AbortSignal) {
  const body = staffSchema.parse(request);
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session || data.session.user.id !== body.actor_id) throw new Error("Staff session changed.");
  const baseUrl = import.meta.env.VITE_SUPABASE_URL;
  const base = new URL(baseUrl);
  if (base.origin !== baseUrl || (base.protocol !== "https:" &&
      !(base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname)))) throw new Error("Missing configuration.");
  const response = await staffFetch(`${baseUrl}/functions/v1/procedure-authorization`, {
    method: "POST", cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    headers: {
      "Content-Type": "application/json", Authorization: `Bearer ${data.session.access_token}`,
      apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    },
    body: JSON.stringify(body), signal,
  });
  if (!response.ok || response.redirected) throw new Error("Authorization handoff unavailable.");
  const result = handoffSchema.parse(await readLimitedAuthorizationJson(response, 4096));
  const url = new URL(result.url);
  if (result.id !== body.request_id || url.origin !== window.location.origin ||
      url.pathname !== `/authorize/${body.request_id}` || url.search || url.username || url.password ||
      !/^#pa1\.[A-Za-z0-9_-]{1,40}\.[A-Za-z0-9_-]{43}$/.test(url.hash) || Date.parse(result.expires_at) <= Date.now()) {
    throw new Error("Review the authorization.");
  }
  return result;
}
