import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createContactHandler,
  emailBucket,
  sha256,
  sourceAddress,
} from "../../supabase/functions/public-contact/handler.ts";
import type {
  IntakeBackend,
  ContactPayload,
} from "../../supabase/functions/public-contact/handler.ts";
const id = "11111111-1111-4111-8111-111111111111",
  cap = "a".repeat(64);
const fields = {
  name: "Visitor",
  email: "visitor@example.test",
  phone: null,
  subject: "Question",
  message: "A private request",
  sms_consent: false,
};
const config = {
  secret: "synthetic-secret",
  emailHashSecret: "a".repeat(32),
  allowedOrigins: ["https://thelivingroom.vet"],
  allowedHostnames: ["thelivingroom.vet"],
};
function fixture() {
  let writes = 0,
    fetches = 0,
    budget = true,
    source = true,
    shared = 0;
  const sources: string[] = [];
  const rows = new Map<string, { hash: string; payload: ContactPayload }>();
  let proof: Record<string, unknown> = {
    success: true,
    hostname: "thelivingroom.vet",
    action: "contact_intake",
    cdata: id,
    challenge_ts: new Date().toISOString(),
  };
  const backend: IntakeBackend = {
    async consumeSource(hash) {
      sources.push(hash);
      return source;
    },
    async consumeBudget() {
      shared++;
      return budget;
    },
    async receipt(request, hash) {
      return { received: rows.get(request)?.hash === hash };
    },
    async accept(request, hash, _email, payload) {
      const old = rows.get(request);
      if (
        old &&
        (old.hash !== hash ||
          JSON.stringify(old.payload) !== JSON.stringify(payload))
      )
        throw new Error("Conflict");
      if (!old) {
        writes++;
        rows.set(request, { hash, payload });
      }
      return { received: true };
    },
  };
  const fetcher: typeof fetch = async (_url, options) => {
    fetches++;
    const value = JSON.parse(String(options?.body));
    assert.equal(value.remoteip, undefined);
    assert.match(
      value.idempotency_key,
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$/,
    );
    assert.equal(options?.redirect, "error");
    return Response.json(proof);
  };
  return {
    handler: createContactHandler(config, backend, fetcher),
    setProof: (p: Record<string, unknown>) => {
      proof = { ...proof, ...p };
    },
    setBudget: () => {
      budget = false;
    },
    setSource: () => {
      source = false;
    },
    shared: () => shared,
    sources,
    writes: () => writes,
    fetches: () => fetches,
    backend,
  };
}
const request = (value: Record<string, unknown> = {}, address = "192.0.2.10") =>
  new Request("https://edge.example.test", {
    method: "POST",
    headers: {
      origin: "https://thelivingroom.vet",
      "Content-Type": "application/json",
      "X-Forwarded-For": "forged",
      ...(address ? { "CF-Connecting-IP": address } : {}),
    },
    body: JSON.stringify({
      request_id: id,
      capability: cap,
      action: "submit",
      payload: fields,
      token: "synthetic",
      ...value,
    }),
  });
test("verified challenge inserts once; exact retry and receipt recover without identity claims", async () => {
  const f = fixture();
  assert.equal((await f.handler(request())).status, 200);
  assert.equal((await f.handler(request())).status, 200);
  assert.equal(f.writes(), 1);
  const receipt = await f.handler(request({ action: "receipt" }));
  assert.deepEqual(await receipt.json(), { received: true });
  assert.equal(f.fetches(), 2);
  assert.equal(
    (await f.handler(request({ payload: { ...fields, message: "Different" } })))
      .status,
    503,
  );
  assert.equal(f.writes(), 1);
});
test("invalid hostname/action/cdata/freshness or failed challenge never writes", async () => {
  for (const proof of [
    { success: false },
    { hostname: "evil.test" },
    { action: "different" },
    { cdata: crypto.randomUUID() },
    { challenge_ts: "2020-01-01T00:00:00Z" },
    { challenge_ts: "bad" },
  ]) {
    const f = fixture();
    f.setProof(proof);
    assert.equal((await f.handler(request())).status, 403);
    assert.equal(f.writes(), 0);
  }
});
test("shared budget denies before saving, missing config fails closed", async () => {
  const f = fixture();
  f.setBudget();
  assert.equal((await f.handler(request())).status, 429);
  assert.equal(f.writes(), 0);
  const h = createContactHandler({ ...config, secret: "" }, f.backend, () => {
    throw new Error("No provider call");
  });
  assert.equal((await h(request())).status, 503);
});
test("oversized and malformed fields rejected; forbidden origin not accepted", async () => {
  const f = fixture();
  assert.equal(
    (
      await f.handler(
        request({ payload: { ...fields, message: "x".repeat(2001) } }),
      )
    ).status,
    400,
  );
  assert.equal(
    (await f.handler(request({ token: "x".repeat(20000) }))).status,
    400,
  );
  assert.equal(
    (
      await f.handler(
        new Request("https://edge.test", {
          method: "POST",
          headers: { origin: "https://evil.test" },
        }),
      )
    ).status,
    403,
  );
  assert.equal(f.fetches(), 0);
});
test("capability receipt hides other request; hashes keep raw contact out of budgets", async () => {
  const f = fixture();
  await f.handler(request());
  const response = await f.handler(
    request({ action: "receipt", capability: "b".repeat(64) }),
  );
  assert.deepEqual(await response.json(), { received: false });
  assert.equal(
    await emailBucket("VISITOR@example.test", "x".repeat(32)),
    await emailBucket("visitor@example.test", "x".repeat(32)),
  );
  assert.match(await sha256(cap), /^[a-f0-9]{64}$/);
});
test("network ambiguity fails closed without blind provider retry", async () => {
  const f = fixture();
  let calls = 0;
  const h = createContactHandler(config, f.backend, async () => {
    calls++;
    throw new Error("ambiguous");
  });
  assert.equal((await h(request())).status, 503);
  assert.equal(calls, 1);
  assert.equal(f.writes(), 0);
});
test("text consent is a strict boolean that needs a phone and joins exact replay", async () => {
  for (const payload of [
    { ...fields, sms_consent: "true" },
    { ...fields, sms_consent: 1 },
    { ...fields, sms_consent: null },
    { ...fields, sms_consent: true },
    { ...fields, sms_consent: true, phone: "" },
    { ...fields, sms_consent: true, phone: "   " },
    { ...fields, sms_consent_text: "Client-chosen disclosure" },
    { ...fields, sms_consent_at: "2026-09-27T00:00:00Z" },
  ]) {
    const f = fixture();
    assert.equal((await f.handler(request({ payload }))).status, 400);
    assert.equal(f.fetches(), 0);
    assert.equal(f.writes(), 0);
  }
  const f = fixture();
  const accepted: ContactPayload[] = [];
  const accept = f.backend.accept;
  f.backend.accept = async (...args) => {
    accepted.push(args[3]);
    return accept(...args);
  };
  const consenting = { ...fields, phone: "720-555-0100", sms_consent: true };
  assert.equal((await f.handler(request({ payload: consenting }))).status, 200);
  assert.deepEqual(accepted[0], consenting);
  assert.equal(
    (await f.handler(request({ payload: { ...consenting, sms_consent: false } })))
      .status,
    503,
  );
  assert.equal(f.writes(), 1);
});
test("pages built before the consent box submit without it and never imply consent", async () => {
  const f = fixture();
  const accepted: ContactPayload[] = [];
  const accept = f.backend.accept;
  f.backend.accept = async (...args) => {
    accepted.push(args[3]);
    return accept(...args);
  };
  const { sms_consent: _omitted, ...legacy } = fields;
  assert.equal((await f.handler(request({ payload: legacy }))).status, 200);
  assert.equal(accepted[0].sms_consent, false);
  assert.equal(
    (await f.handler(request({ payload: { ...legacy, phone: "720-555-0100" } })))
      .status,
    503,
  );
});
test("invalid and unverified requests never spend the shared limit", async () => {
  const f = fixture();
  for (const value of [
    { request_id: "not-a-uuid" },
    { capability: "short" },
    { action: "other" },
    { payload: { ...fields, email: "not-an-address" } },
    { payload: null },
    { token: "" },
  ])
    assert.equal((await f.handler(request(value))).status, 400);
  assert.equal(f.sources.length, 0);
  assert.equal((await f.handler(request({ action: "receipt" }))).status, 200);
  f.setProof({ success: false });
  assert.equal((await f.handler(request())).status, 403);
  assert.equal(f.shared(), 0);
  f.setProof({ success: true });
  assert.equal((await f.handler(request())).status, 200);
  assert.equal(f.shared(), 1);
});
test("one source over its own limit is stopped before verification and the shared limit", async () => {
  const f = fixture();
  f.setSource();
  assert.equal((await f.handler(request())).status, 429);
  assert.equal((await f.handler(request({ action: "receipt" }))).status, 429);
  assert.equal(f.fetches(), 0);
  assert.equal(f.shared(), 0);
  assert.equal(f.writes(), 0);
});
test("a source is a keyed hash of the connecting address, never the address or a forwarded one", async () => {
  const f = fixture();
  await f.handler(request());
  await f.handler(request());
  await f.handler(request({}, "192.0.2.11"));
  assert.match(f.sources[0], /^[a-f0-9]{64}$/);
  assert.equal(f.sources[0], f.sources[1]);
  assert.notEqual(f.sources[0], f.sources[2]);
  assert.notEqual(f.sources[0], await sha256("192.0.2.10"));
  assert.notEqual(f.sources[0], await emailBucket("192.0.2.10", config.emailHashSecret));
});
test("without a usable connecting address visitors are not lumped into one source", async () => {
  for (const address of ["", "unknown", "192.0.2.10, 192.0.2.11"]) {
    const f = fixture();
    f.setSource();
    assert.equal((await f.handler(request({}, address))).status, 200);
    assert.equal(f.sources.length, 0);
    assert.equal(f.shared(), 1);
  }
});
test("addresses in one IPv6 network count as one source", () => {
  assert.equal(sourceAddress("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2::/64");
  assert.equal(sourceAddress("2001:DB8:1:2::9"), "2001:db8:1:2::/64");
  assert.equal(sourceAddress("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(sourceAddress("::ffff:192.0.2.10"), "192.0.2.10");
  assert.equal(sourceAddress("192.0.2.10"), "192.0.2.10");
  for (const bad of ["", null, "x", "1:2:3", "999.1.1.1", "2001:db8:::1", "a".repeat(5000)])
    assert.equal(sourceAddress(bad), null);
});
