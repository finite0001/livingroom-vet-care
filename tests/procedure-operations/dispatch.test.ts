import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { dispatchOne, type OutboxEnvironment } from "../../supabase/functions/_shared/outbox-dispatch.ts";
import { decisionTemplates, materializeDecisionText } from "../../supabase/functions/_shared/procedure-text-delivery.ts";
import { estimateDecisionConfig, materializeEstimateDecision } from "../../supabase/functions/_shared/estimate-decision-capability.ts";
import { redactPrivateCapabilities, redactPrivateCapabilitiesDeep } from "../../supabase/functions/_shared/private-capability-redaction.ts";
import { verificationCode, procedureAuthorizationConfig } from "../../supabase/functions/_shared/procedure-authorization-capability.ts";
import { parseTextReview, mayQueueText } from "../../src/hub/features/procedures/decision-text.ts";

const origin = "https://example.test";
const client = "+13035550100";
const sender = "+13035550199";
const formKeys = JSON.stringify({v1: Buffer.alloc(32, 1).toString("base64")});
const estimateKeys = JSON.stringify({v1: Buffer.alloc(32, 2).toString("base64")});
const env: OutboxEnvironment = {
  APP_ENV: "staging", OUTBOUND_DELIVERY_MODE: "test", OUTBOUND_TEST_PHONES: client,
  CLOUDTALK_API_KEY_ID: "test", CLOUDTALK_API_KEY_SECRET: "transport-only", CLOUDTALK_ALLOWED_NUMBERS: sender,
  PROCEDURE_TEXT_DELIVERY_ENABLED: "true",
  PROCEDURE_AUTHORIZATION_ORIGIN: origin, PROCEDURE_AUTHORIZATION_ACTIVE_KEY_VERSION: "v1",
  PROCEDURE_AUTHORIZATION_KEYS: formKeys, PROCEDURE_AUTHORIZATION_PUBLIC_ENABLED: "true",
  PROCEDURE_AUTHORIZATION_ISSUANCE_ENABLED: "true",
  ESTIMATE_DECISION_ORIGIN: origin, ESTIMATE_DECISION_ACTIVE_KEY_VERSION: "v1",
  ESTIMATE_DECISION_KEYS: estimateKeys, ESTIMATE_DECISION_PUBLIC_ENABLED: "true",
  ESTIMATE_DECISION_ISSUANCE_ENABLED: "true",
};
const form = {
  id: randomUUID(), actor_id: randomUUID(), pet_id: randomUUID(), client_id: randomUUID(),
  appointment_id: randomUUID(), recipient_name: "Synthetic Signer", relationship: "authorized_agent",
  key_version: "v1", origin, scope_hash: "a".repeat(64), expires_at: new Date(Date.now()+86400000).toISOString(),
};
const binding = {
  target: {estimate_id: randomUUID(), client_id: form.client_id, pet_id: form.pet_id},
  publication_id: randomUUID(), content_hash: "b".repeat(64), artifact_hash: "c".repeat(64),
};
const estimate = {
  id: randomUUID(), actor_id: form.actor_id, binding, expires_at: form.expires_at,
  origin, key_version: "v1", capability_context: "", context_hash: "",
};
estimate.capability_context = JSON.stringify({
  domain: "lrv-estimate-decision/v1", context_version: 1, grant_id: estimate.id,
  actor_id: estimate.actor_id, binding, expires_at: estimate.expires_at, origin, key_version: "v1",
});
estimate.context_hash = createHash("sha256").update(estimate.capability_context).digest("hex");

async function fixture(family: keyof typeof decisionTemplates, state = "claimed") {
  const row = {
    id: randomUUID(), body: decisionTemplates[family], subject: "", recipient: client,
    lease_token: randomUUID(), channel: "SMS", provider: "cloudtalk", state: "claimed", provider_config: null,
  };
  const grant = family === "estimate" ? estimate : form;
  const token_hash = family === "estimate" ? (await materializeEstimateDecision(estimate,
    estimateDecisionConfig({origin, keys: estimateKeys, activeKeyVersion: "v1"}))).token_hash : null;
  const context = {
    family, grant, grant_id: grant.id, outbox_id: row.id, body_template: row.body, review_hash: "9".repeat(64),
    recipient: client, token_hash,
  };
  const calls: {name: string; args?: Record<string, unknown>}[] = [];
  const requests: {recipient: string; sender: string; message: string}[] = [];
  const db = {rpc: async (name: string, args?: Record<string, unknown>) => {
    calls.push({name,args});
    if (name === "claim_communication") return {data: row, error: null};
    if (name === "procedure_text_delivery_context") return {data: context, error: null};
    if (name === "start_communication_attempt") return {data: {...row,state}, error: null};
    return {data: null, error: null};
  }};
  const transport: typeof fetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({responseData: {success:true, data:{}}}));
  };
  return {row, context, db, calls, transport, requests};
}

for (const family of ["authorization","estimate"] as const) {
  test(family + " reconstructs only in transport after reviewing the exact source and primary phone", async () => {
    const f = await fixture(family);
    const result = await dispatchOne(f.db, env, f.transport);
    assert.equal(result.state, "accepted");
    assert.equal(f.requests.length, 1);
    const {message,recipient} = f.requests[0];
    assert.equal(recipient, client);
    assert.ok(message.includes(origin + (family === "estimate" ? "/estimate/" + estimate.id + "#e1." : "/authorize/" + form.id + "#pa1.v1.")));
    assert.doesNotMatch(message,/Synthetic|\{\{|\}\}/);
    const code = await verificationCode(form, procedureAuthorizationConfig(k=>env[k as keyof OutboxEnvironment]));
    assert.ok(!message.includes(code));
    assert.deepEqual(f.calls.find(c=>c.name==="start_communication_attempt")?.args?.p_provider_config,{
      provider:"cloudtalk", from:sender, procedure_text_review:f.context.review_hash, procedure_text_grant:f.context.grant_id,
    });
    assert.ok(!JSON.stringify([result,f.calls]).includes(message.split("#")[1]));
    const redacted = JSON.stringify(redactPrivateCapabilitiesDeep({data:[{message}]}));
    assert.ok(!redacted.includes(origin) && !redacted.includes(message.split("#")[1]));
    assert.match(redactPrivateCapabilities(message), /\[secure /);
  });

  test(family + " dispatch refuses an ineligible source, missing configuration, expiry or altered lease context", async () => {
    const stale = await fixture(family,"failed");
    await dispatchOne(stale.db,env,stale.transport);
    assert.equal(stale.requests.length,0);
    const gate = family === "estimate" ? "ESTIMATE_DECISION_PUBLIC_ENABLED" : "PROCEDURE_AUTHORIZATION_PUBLIC_ENABLED";
    for (const limits of [{PROCEDURE_TEXT_DELIVERY_ENABLED:"false"},{[gate]:"false"},{OUTBOUND_TEST_PHONES:sender}]) {
      const f = await fixture(family);
      await dispatchOne(f.db,{...env,...limits},f.transport);
      assert.equal(f.requests.length,0);
      assert.equal(f.calls.at(-1)?.name,"release_communication_claim");
    }
    const {row,context} = await fixture(family);
    for (const change of [{outbox_id:randomUUID()}, {grant_id:randomUUID()}, {recipient:sender}, {token_hash:"0".repeat(64)},
      {body_template:"altered"}, {grant:{...context.grant,expires_at:"2000-01-01T00:00:00Z"}}]) {
      await assert.rejects(materializeDecisionText(row,{...context,...change},env));
    }
  });
}

test("a reviewed request only enables sending for the verified identity and unambiguous history", () => {
  const target = {family:"authorization" as const, clientId:form.client_id, petId:form.pet_id, grantId:form.id, recipientName:form.recipient_name};
  const review = {
    actor_id: form.actor_id, family: target.family, grant_id: form.id, pet_id: form.pet_id, client_id: form.client_id,
    recipient_label:form.recipient_name, body_template:decisionTemplates.authorization, phone:client, expires_at:form.expires_at,
    review_hash:"a".repeat(64), block_reason:null, latest:null,
  };
  const current = parseTextReview(review,form.actor_id,target);
  assert.equal(mayQueueText(current),true);
  assert.equal(mayQueueText(current,Date.parse(form.expires_at)),false);
  for (const change of [{grant_id:randomUUID()},{actor_id:randomUUID()},{recipient_label:"Wrong owner"},{url:origin}]) {
    assert.throws(()=>parseTextReview({...review,...change},form.actor_id,target));
  }
  for (const state of ["pending","claimed","accepted","uncertain","failed","delivered"] as const) {
    const latest = {id:randomUUID(),outbox_id:randomUUID(),queued_at:form.expires_at,updated_at:form.expires_at,
      recipient:client,state,attempted:true};
    assert.equal(mayQueueText({...current,latest}),state==="delivered");
  }
  assert.equal(mayQueueText({...current,block_reason:"shared_phone"}),false);
});
