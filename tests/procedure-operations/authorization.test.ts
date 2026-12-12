import test from "node:test";
import assert from "node:assert/strict";
import {
  procedureAuthorizationConfig, materializeProcedureAuthorization, verificationCode, verifyAuthorizationAccess,
  type AuthorizationContext,
} from "../../supabase/functions/_shared/procedure-authorization-capability.ts";
import { authorizationHandler } from "../../supabase/functions/procedure-authorization/http.ts";
import { bootstrapProcedureAuthorizationAccess, sendProcedureAuthorization } from "../../src/shared/ProcedureAuthorizationAccess.ts";

const origin = "https://synthetic.example";
const actor = "aafe1000-1234-4321-a000-000000000001";
const grant: AuthorizationContext = {
  id: "aafe1000-1234-4321-a000-000000000002", actor_id: actor,
  appointment_id: "aafe1000-1234-4321-a000-000000000003",
  client_id: "aafe1000-1234-4321-a000-000000000004",
  pet_id: "aafe1000-1234-4321-a000-000000000005",
  recipient_name: "Synthetic Signer", relationship: "authorized_agent",
  key_version: "v1", origin, scope_hash: "a".repeat(64),
  expires_at: new Date(Date.now() + 3600000).toISOString(),
};
const settings: Record<string, string> = {
  PROCEDURE_AUTHORIZATION_ORIGIN: origin,
  PROCEDURE_AUTHORIZATION_KEYS: JSON.stringify({
    v1: Buffer.alloc(32, 1).toString("base64"), v2: Buffer.alloc(32, 2).toString("base64"),
  }),
  PROCEDURE_AUTHORIZATION_ACTIVE_KEY_VERSION: "v1",
  PROCEDURE_AUTHORIZATION_ISSUANCE_ENABLED: "true",
  PROCEDURE_AUTHORIZATION_PUBLIC_ENABLED: "true",
};
const config = procedureAuthorizationConfig(name => settings[name]);
const id = grant.id;
const signedUrl = `${origin}/authorize/${id}`;
const recovery = { action: "recover", actor_id: actor, request_id: id };

function request(body: unknown, extra: Record<string, string> = {}) {
  return new Request("https://api.example/functions/v1/procedure-authorization", {
    method: "POST", headers: { "content-type": "application/json", origin, ...extra },
    body: JSON.stringify(body),
  });
}

function fixture() {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const service = {
    async rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      if (name === "respond_procedure_authorization") {
        if (args.p_action === "wrong_recipient") return { data: { closed: true }, error: null };
        if (!args.p_verifier_ok) return { data: null, error: null };
        return { data: {
          id, scope_hash: grant.scope_hash, recipient_name: grant.recipient_name, relationship: grant.relationship,
          status: "pending", issued_at: new Date().toISOString(), expires_at: grant.expires_at,
          scope: {
            procedure_id: "aafe1000-1234-4321-a000-000000000006", appointment_id: grant.appointment_id,
            pet_id: grant.pet_id, visit_type: "housecall", scheduled_at: new Date().toISOString(), patient_name: "Synthetic Pet",
            species: "Dog", procedure_name: "Synthetic procedure", procedure_version: 2, revision: 1,
            terms: { consent: "Synthetic consent text" }, estimate: null,
          }, decision: null, can_withdraw: false,
        }, error: null };
      }
      return { data: grant, error: null };
    },
  };
  const handler = authorizationHandler({
    config, service, rateLimit: async () => true,
    authenticate: async token => token === "staff" ? { actorId: actor, db: service } : null,
  });
  return { handler, calls };
}

test("capability and separately communicated verifier bind every immutable identity and survive active-key rotation", async () => {
  const { url, token } = await materializeProcedureAuthorization(grant, config);
  const code = await verificationCode(grant, config);
  assert.match(code, /^\d{8}$/);
  assert.equal(url, `${signedUrl}#${token}`);
  const rotated = { ...config, activeKeyVersion: "v2" };
  assert.equal((await materializeProcedureAuthorization(grant, rotated)).url, url);
  assert.equal(await verifyAuthorizationAccess(grant, rotated, id, token, code), true);
  assert.equal(await verifyAuthorizationAccess(grant, rotated, id, token, "bad-code"), false);
  for (const change of [
    { actor_id: id }, { appointment_id: id }, { pet_id: id }, { client_id: id },
    { key_version: "v2" }, { scope_hash: "b".repeat(64) }, { origin: "https://other.example" },
    { recipient_name: "Another Signer" }, { relationship: "owner" }, { expires_at: new Date(0).toISOString() },
  ]) {
    await assert.rejects(verifyAuthorizationAccess({ ...grant, ...change }, config, id, token, code));
  }
  await assert.rejects(materializeProcedureAuthorization(grant, { ...config, issuanceEnabled: false }));
  await assert.rejects(verifyAuthorizationAccess(grant, { ...config, publicEnabled: false }, id, token, code));
  assert.throws(() => procedureAuthorizationConfig(() => undefined));
  assert.throws(() => procedureAuthorizationConfig(k => k.endsWith("_ORIGIN") ? "http://example.test" : settings[k]));
});

test("staff recovery uses verified Auth identity and never permits mixed credentials", async () => {
  const { handler, calls } = fixture();
  const staff = { authorization: "Bearer staff" };
  assert.equal((await handler(request(recovery))).status, 404);
  assert.equal((await handler(request(recovery, { authorization: "Bearer invalid" }))).status, 404);
  assert.equal((await handler(request({ ...recovery, actor_id: id }, staff))).status, 404);
  assert.equal((await handler(request(recovery, { ...staff, "x-procedure-capability": "bad" }))).status, 404);
  assert.equal(calls.length, 0);
  const response = await handler(request(recovery, staff));
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ name: "recover_procedure_authorization", args: { p_actor_id: actor, p_request_id: id } }]);
  const { url, code } = await response.json();
  assert.equal(url, (await materializeProcedureAuthorization(grant, config)).url);
  assert.equal(code, await verificationCode(grant, config));
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
});

test("authorization access gates clinical details, rate-limits bad codes in SQL, and does not persist secrets", async () => {
  const { handler, calls } = fixture();
  const { token } = await materializeProcedureAuthorization(grant, config);
  const code = await verificationCode(grant, config);
  const body = { action: "open", request_id: id, code, name: grant.recipient_name, relationship: grant.relationship };
  const headers = { "x-procedure-capability": token };
  for (const extra of [{ origin: "https://unknown.example" }, { cookie: "a=1" }]) {
    assert.equal((await handler(request(body, { ...headers, ...extra }))).status, 404);
  }
  assert.equal((await handler(request({ ...body, extra: true }, headers))).status, 404);
  assert.equal((await handler(request({ ...body, name: "X".repeat(9000) }, headers))).status, 404);
  assert.equal(calls.length, 0);
  const failed = await handler(request({ ...body, code: code === "00000000" ? "11111111" : "00000000" }, headers));
  assert.equal(failed.status, 404);
  assert.equal(calls.at(-1)?.args.p_verifier_ok, false);
  assert.deepEqual(await failed.json(), { error: "Procedure authorization unavailable" });
  const ok = await handler(request(body, headers));
  assert.equal(ok.status, 200);
  const { scope } = await ok.json();
  assert.equal(scope.patient_name, "Synthetic Pet");
  assert.equal(scope.visit_type, "housecall");
  assert.equal("address_snapshot" in scope, false);
  assert.equal(calls.at(-1)?.args.p_verifier_ok, true);
  const closed = await handler(request({ action: "wrong_recipient", request_id: id }, headers));
  assert.deepEqual(await closed.json(), { closed: true });
  assert.ok(!JSON.stringify(calls).includes(token));
  assert.ok(!JSON.stringify(calls).includes(code));
});

test("the public bootstrap strips fragments synchronously, rejects ambiguous links and retires access", async () => {
  const { handler } = fixture();
  const { token } = await materializeProcedureAuthorization(grant, config);
  const code = await verificationCode(grant, config);
  let stripped = "";
  const env = {
    location: { pathname: `/authorize/${id}`, search: "", hash: `#${token}` },
    history: { replaceState(_: unknown, __: string, url: string) { stripped = url; } },
    addEventListener() {}, removeEventListener() {},
  };
  const access = bootstrapProcedureAuthorizationAccess(env)!;
  assert.equal(stripped, env.location.pathname);
  assert.equal(access.available(), true);
  assert.ok(!JSON.stringify(access).includes(token));
  assert.equal(bootstrapProcedureAuthorizationAccess({ ...env, location: { ...env.location, pathname: "/visit" } }), null);
  for (const location of [{ search: "?q=1" }, { hash: "#bad" }, { pathname: "/authorize/unknown" }]) {
    assert.equal(bootstrapProcedureAuthorizationAccess({ ...env, location: { ...env.location, ...location } })?.available(), false);
  }
  assert.equal(bootstrapProcedureAuthorizationAccess({ ...env, history: { replaceState() { throw new Error(); } } })?.available(), false);
  const body = { action: "open" as const, request_id: id, code, name: grant.recipient_name, relationship: grant.relationship };
  const options = { baseUrl: "https://api.example", fetcher: (async (url, init) => {
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.referrerPolicy, "no-referrer");
    const headers = new Headers(init?.headers);
    headers.set("origin", origin);
    return handler(new Request(url, { ...init, headers }));
  }) as typeof fetch };
  const result = await sendProcedureAuthorization(access, body, options);
  assert.equal(result?.status, "pending");
  await assert.rejects(sendProcedureAuthorization(access, { ...body, request_id: actor }, options));
  access.retire();
  await assert.rejects(sendProcedureAuthorization(access, body, options));
});
