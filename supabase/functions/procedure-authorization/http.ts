import type { EstimatePublicationDatabase, EstimatePublicationDependencies } from "../_shared/estimate-publication-http.ts";
import type { EstimateDecisionConfig } from "../_shared/estimate-decision-capability.ts";
import {
  type AuthorizationContext, authorizationToken, materializeProcedureAuthorization,
  verificationCode, verifyAuthorizationAccess,
} from "../_shared/procedure-authorization-capability.ts";
import { handoffSchema, publicReceiptSchema, publicRequestSchema, readLimitedAuthorizationJson, staffSchema } from "./contract.ts";

interface Dependencies extends EstimatePublicationDependencies {
  config: EstimateDecisionConfig;
  rateLimit: () => Promise<boolean>;
}

const privateHeaders = {
  "Content-Type": "application/json", "Cache-Control": "private, no-store", Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", Vary: "Origin",
};
export function unavailable(headers: HeadersInit = privateHeaders) {
  return new Response(JSON.stringify({ error: "Procedure authorization unavailable" }), { status: 404, headers });
}

async function rpc(db: EstimatePublicationDatabase, name: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(name, args);
  if (error) throw error;
  if (!data) throw new Error("Unavailable");
  return data;
}

export function authorizationHandler({ config, service, authenticate, rateLimit }: Dependencies) {
  return async (request: Request): Promise<Response> => {
    if (!config.publicEnabled || request.headers.get("origin") !== config.origin) return unavailable();
    const headers = {
      ...privateHeaders, "Access-Control-Allow-Origin": config.origin, "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type,x-procedure-capability,apikey,authorization,x-client-info",
    };
    const json = (value: unknown) => new Response(JSON.stringify(value), { headers });
    try {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST" || request.headers.has("cookie") || new URL(request.url).search || !await rateLimit()) {
        return unavailable(headers);
      }
      const body = await readLimitedAuthorizationJson(request, 8192);
      const token = request.headers.get("x-procedure-capability");
      if (request.headers.has("authorization")) {
        // The public entrypoint has gateway JWT checks disabled. This branch
        // verifies staff with Auth and uses the caller's JWT for every RPC.
        if (token !== null || !config.issuanceEnabled) return unavailable(headers);
        const match = /^Bearer ([^\s,]+)$/.exec(request.headers.get("authorization") ?? "");
        if (!match) return unavailable(headers);
        const input = staffSchema.parse(body);
        const staff = await authenticate(match[1]);
        if (!staff || staff.actorId !== input.actor_id) return unavailable(headers);
        const args = { p_actor_id: staff.actorId, p_request_id: input.request_id };
        const binding = (input.action === "recover"
          ? await rpc(staff.db, "recover_procedure_authorization", args)
          : await rpc(staff.db, "issue_procedure_authorization", {
              ...args, p_appointment_id: input.appointment_id, p_pet_id: input.pet_id,
              p_client_id: input.client_id, p_procedure_id: input.procedure_id,
              p_scope_hash: input.scope_hash, p_recipient_name: input.recipient_name,
              p_relationship: input.relationship, p_authority_note: input.authority_note,
              p_primary_confirmed: input.primary_confirmed, p_confirmed: input.confirmed, p_hours: input.hours,
              p_origin: config.origin, p_key_version: config.activeKeyVersion,
            })) as AuthorizationContext;
        if (binding.id !== input.request_id || binding.actor_id !== staff.actorId ||
            (input.action === "issue" && (binding.scope_hash !== input.scope_hash ||
              binding.appointment_id !== input.appointment_id || binding.pet_id !== input.pet_id ||
              binding.client_id !== input.client_id || binding.recipient_name !== input.recipient_name ||
              binding.relationship !== input.relationship))) return unavailable(headers);
        const { url } = await materializeProcedureAuthorization(binding, config);
        return json(handoffSchema.parse({
          id: binding.id, url, code: await verificationCode(binding, config), expires_at: binding.expires_at,
        }));
      }

      if (!token || !authorizationToken.test(token)) return unavailable(headers);
      const input = publicRequestSchema.parse(body);
      const binding = await rpc(service, "procedure_authorization_context", { p_request_id: input.request_id }) as AuthorizationContext;
      const wrongRecipient = input.action === "wrong_recipient";
      const confirmed = input.action === "decide" || input.action === "withdraw";
      const verified = await verifyAuthorizationAccess(binding, config, input.request_id, token, wrongRecipient ? "" : input.code);
      // Even a bad verifier must reach SQL so the persisted per-request attempt
      // limit is enforced across isolates. Return no details on mismatch.
      const result = await rpc(service, "respond_procedure_authorization", {
        p_request_id: input.request_id, p_action: input.action, p_verifier_ok: verified,
        p_name: wrongRecipient ? null : input.name, p_relationship: wrongRecipient ? null : input.relationship,
        p_scope_hash: confirmed ? input.scope_hash : null, p_signature: confirmed ? input.signature : null,
        p_attested: confirmed && input.attested, p_choices: input.action === "decide" ? input.choices : null,
      });
      if (wrongRecipient) return json({ closed: true });
      if (!verified) return unavailable(headers);
      const receipt = publicReceiptSchema.parse(result);
      if (receipt.id !== input.request_id || receipt.scope_hash !== binding.scope_hash ||
          receipt.relationship !== input.relationship || receipt.recipient_name !== binding.recipient_name ||
          receipt.scope.appointment_id !== binding.appointment_id || receipt.scope.pet_id !== binding.pet_id ||
          (confirmed && input.scope_hash !== receipt.scope_hash)) return unavailable(headers);
      return json(receipt);
    } catch {
      // Never echo a capability, signer, code, staff note or database detail.
      return unavailable(headers);
    }
  };
}
