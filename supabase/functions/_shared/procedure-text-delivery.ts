import { estimateDecisionConfig, materializeEstimateDecision, type EstimateDecisionCapabilityGrant } from "./estimate-decision-capability.ts";
import { materializeProcedureAuthorization, procedureAuthorizationConfig } from "../procedure-authorization/capability.ts";

export interface DecisionTextEnvironment {
  PROCEDURE_TEXT_DELIVERY_ENABLED?: string;
  ESTIMATE_DECISION_ORIGIN?: string;
  ESTIMATE_DECISION_ACTIVE_KEY_VERSION?: string;
  ESTIMATE_DECISION_KEYS?: string;
  ESTIMATE_DECISION_PUBLIC_ENABLED?: string;
  ESTIMATE_DECISION_ISSUANCE_ENABLED?: string;
  PROCEDURE_AUTHORIZATION_ORIGIN?: string;
  PROCEDURE_AUTHORIZATION_ACTIVE_KEY_VERSION?: string;
  PROCEDURE_AUTHORIZATION_KEYS?: string;
  PROCEDURE_AUTHORIZATION_PUBLIC_ENABLED?: string;
  PROCEDURE_AUTHORIZATION_ISSUANCE_ENABLED?: string;
}

export const decisionTemplates = {
  authorization: "The Living Room Vet: Review your visit forms securely. {{authorization_link}}",
  estimate: "The Living Room Vet: Review your estimate securely. {{estimate_link}}",
};

interface DecisionTextContext {
  family: "authorization" | "estimate";
  grant_id: string;
  outbox_id: string;
  recipient: string;
  body_template: string;
  review_hash: string;
  grant: EstimateDecisionCapabilityGrant | { id: string; expires_at: string };
  token_hash: string | null;
}

function unavailable(): never {
  throw new Error("Private text unavailable");
}

// Only the worker receives this context. No usable link belongs in the outbox,
// attempt metadata, review response, endpoint error or provider receipt.
export async function materializeDecisionText(
  row: { id: string; body: string; recipient: string },
  value: unknown,
  env: DecisionTextEnvironment,
) {
  const context = value as DecisionTextContext;
  if (env.PROCEDURE_TEXT_DELIVERY_ENABLED !== "true" || !context ||
      !["authorization", "estimate"].includes(context.family) ||
      context.body_template !== decisionTemplates[context.family] || row.body !== context.body_template ||
      row.id !== context.outbox_id || row.recipient !== context.recipient ||
      !context.grant || context.grant_id !== context.grant.id ||
      !Number.isFinite(Date.parse(context.grant.expires_at)) || Date.parse(context.grant.expires_at) <= Date.now() ||
      !/^[0-9a-f]{64}$/.test(context.review_hash)) unavailable();
  let url: string;
  if (context.family === "estimate") {
    const config = estimateDecisionConfig({
      origin: env.ESTIMATE_DECISION_ORIGIN,
      activeKeyVersion: env.ESTIMATE_DECISION_ACTIVE_KEY_VERSION,
      keys: env.ESTIMATE_DECISION_KEYS,
      publicEnabled: env.ESTIMATE_DECISION_PUBLIC_ENABLED,
      issuanceEnabled: env.ESTIMATE_DECISION_ISSUANCE_ENABLED,
    });
    if (!config.issuanceEnabled || !config.publicEnabled) unavailable();
    const material = await materializeEstimateDecision(context.grant as EstimateDecisionCapabilityGrant, config);
    if (material.token_hash !== context.token_hash) unavailable();
    url = material.url;
  } else {
    if (context.token_hash !== null) unavailable();
    const config = procedureAuthorizationConfig((name) => env[name as keyof DecisionTextEnvironment]);
    const material = await materializeProcedureAuthorization(context.grant, config);
    url = material.url;
  }
  const body = row.body.replace("{{" + context.family + "_link}}", () => url);
  if (body === row.body || body.length > 1600) unavailable();
  return {
    body,
    metadata: { procedure_text_review: context.review_hash, procedure_text_grant: context.grant_id },
  };
}
