import { estimateDecisionConfig, type EstimateDecisionConfig } from "../_shared/estimate-decision-capability.ts";

export interface AuthorizationContext {
  id: string;
  actor_id: string;
  appointment_id: string;
  client_id: string;
  pet_id: string;
  recipient_name: string;
  relationship: "owner" | "authorized_agent";
  origin: string;
  key_version: string;
  scope_hash: string;
  expires_at: string;
}

export function procedureAuthorizationConfig(get: (name: string) => string | undefined): EstimateDecisionConfig {
  // Reuse configuration validation only. The HMAC namespace and keys are independent.
  return estimateDecisionConfig({
    origin: get("PROCEDURE_AUTHORIZATION_ORIGIN"),
    activeKeyVersion: get("PROCEDURE_AUTHORIZATION_ACTIVE_KEY_VERSION"),
    keys: get("PROCEDURE_AUTHORIZATION_KEYS"),
    issuanceEnabled: get("PROCEDURE_AUTHORIZATION_ISSUANCE_ENABLED"),
    publicEnabled: get("PROCEDURE_AUTHORIZATION_PUBLIC_ENABLED"),
  });
}

export const authorizationId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const authorizationToken = /^pa1\.[A-Za-z0-9_-]{1,40}\.[A-Za-z0-9_-]{43}$/;

function unavailable(): never {
  throw new Error("Procedure authorization unavailable");
}

function context(value: unknown, config: EstimateDecisionConfig): AuthorizationContext {
  const c = value as AuthorizationContext;
  if (!config.publicEnabled || !c || c.origin !== config.origin ||
      !Object.hasOwn(config.keys, c.key_version) ||
      ![c.id, c.actor_id, c.appointment_id, c.pet_id, c.client_id].every(id => typeof id === "string" && authorizationId.test(id)) ||
      !/^[0-9a-f]{64}$/.test(c.scope_hash) || !["owner", "authorized_agent"].includes(c.relationship) ||
      typeof c.recipient_name !== "string" || !c.recipient_name.trim() ||
      !Number.isFinite(Date.parse(c.expires_at)) || Date.parse(c.expires_at) <= Date.now()) unavailable();
  return c;
}

async function mac(c: AuthorizationContext, config: EstimateDecisionConfig, purpose: "link" | "verification") {
  const key = await crypto.subtle.importKey(
    "raw", Uint8Array.from(atob(config.keys[c.key_version]), s => s.charCodeAt(0)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const message = JSON.stringify([
    "lrv/clinical-authorization/v1", purpose, c.origin, c.key_version, c.id, c.actor_id,
    c.appointment_id, c.pet_id, c.client_id, c.recipient_name, c.relationship,
    c.scope_hash, new Date(c.expires_at).toISOString(),
  ]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

async function tokenFor(c: AuthorizationContext, config: EstimateDecisionConfig) {
  const bytes = await mac(c, config, "link");
  const tag = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return `pa1.${c.key_version}.${tag}`;
}

function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** For reviewed staff handoff or just-in-time delivery. No verifier in SMS. */
export async function materializeProcedureAuthorization(value: unknown, config: EstimateDecisionConfig) {
  const c = context(value, config);
  if (!config.issuanceEnabled) unavailable();
  const token = await tokenFor(c, config);
  return { url: `${c.origin}/authorize/${c.id}#${token}`, token };
}

/** Relay privately by phone or in person. Never store the code or reuse the link MAC. */
export async function verificationCode(value: unknown, config: EstimateDecisionConfig) {
  const bytes = await mac(context(value, config), config, "verification");
  return String(new DataView(bytes.buffer).getUint32(0) % 100_000_000).padStart(8, "0");
}

export async function verifyAuthorizationAccess(
  value: unknown, config: EstimateDecisionConfig, id: string, token: string, code: string,
) {
  const c = context(value, config);
  if (c.id !== id || !authorizationToken.test(token) || !same(token, await tokenFor(c, config))) unavailable();
  return same(code, await verificationCode(c, config));
}
