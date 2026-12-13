import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { redactDocumentCapabilities } from "../../supabase/functions/_shared/inbound/document-capability-redaction.ts";
import { redactPrivateCapabilitiesDeep } from "../../supabase/functions/_shared/private-capability-redaction.ts";
import { issuedSealSchema } from "../../supabase/functions/prescription-verification/contract.ts";
import { verificationConfig, verificationHandler } from "../../supabase/functions/prescription-verification/http.ts";
import { actor, client, hash, id, pet } from "./fulfillment-fixture.ts";
import { origin, verifiedRecord } from "./seal-fixture.ts";

const issue = {
  action: "issue", actor_id: actor, client_id: client, pet_id: pet, event_id: id(81),
  authorization_id: id(82), authorization_hash: hash, expected_seal_id: null,
};
const token = "rx1." + "a".repeat(48);
const verify = { action: "verify", code: "0123409876" };
const staff = { authorization: "Bearer test-session" };
const scan = { "x-prescription-seal": token };
function request(body: unknown, headers: Record<string, string> = {}, method = "POST", suffix = "") {
  return new Request("http://127.0.0.1/functions/v1/prescription-verification" + suffix, {
    method, headers: { origin, "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function setup(overrides: Partial<Parameters<typeof verificationHandler>[0]> = {}) {
  const calls: { scope: string; name: string; args: Record<string, unknown> }[] = [];
  const handle = verificationHandler({
    config: { origin, issuance: true },
    limitPublic: async () => true, limitStaff: async () => true,
    async authenticate(session) {
      if (session !== "test-session") return null;
      return { actorId: actor, db: {
        async rpc(name, args) {
          calls.push({ scope: "session", name, args });
          const seal = { id: args.p_seal_id, event_id: args.p_event_id, issued_at: verifiedRecord.issued_at,
            check_count: 0, last_checked_at: null, revoked_at: null };
          return { data: { version: 1, actor_id: actor, authorization_id: issue.authorization_id, seal }, error: null };
        },
      } };
    },
    service: {
      async rpc(name, args) {
        calls.push({ scope: "verification", name, args });
        return { data: verifiedRecord, error: null };
      },
    },
    ...overrides,
  });
  return { calls, handle };
}
async function unavailable(response: Response) {
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await response.json(), { error: "Prescription verification unavailable" });
}

test("issue uses the authenticated practice session and verification passes only a combined digest", async () => {
  const { handle, calls } = setup();
  const response = await handle(request(issue, staff));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), origin);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const first = issuedSealSchema.parse(await response.json());
  assert.ok(first.url.startsWith(origin + "/rx#rx1."));
  const secret = new URL(first.url).hash.slice(1);
  const digest = createHash("sha256").update(["paper-prescription-v1", origin, secret, first.code].join("\n")).digest("hex");
  assert.deepEqual(calls, [{ scope: "session", name: "issue_prescription_seal", args: {
    p_actor_id: actor, p_authorization_id: issue.authorization_id, p_authorization_hash: hash,
    p_pet_id: pet, p_client_id: client, p_event_id: issue.event_id, p_expected_seal_id: null,
    p_seal_id: first.status.seal.id, p_digest: digest,
  } }]);
  const check = await handle(request({ ...verify, code: first.code }, { "x-prescription-seal": secret }));
  assert.equal(check.status, 200);
  assert.deepEqual(await check.json(), verifiedRecord);
  assert.deepEqual(calls[1], { scope: "verification", name: "verify_prescription_seal", args: { p_digest: digest } });
  const reprint = await handle(request({ ...issue, expected_seal_id: first.status.seal.id }, staff));
  const next = issuedSealSchema.parse(await reprint.json());
  assert.equal(calls[2].args.p_expected_seal_id, first.status.seal.id);
  assert.notEqual(first.url, next.url);
  assert.notEqual(first.status.seal.id, next.status.seal.id);
  assert.notEqual(calls[2].args.p_digest, digest);
});

test("leading zeroes matter and changing the digits, QR or practice origin changes the lookup", async () => {
  const alt = "https://preview.example.test";
  const a = setup({ config: { origin, issuance: false } });
  const b = setup({ config: { origin: alt, issuance: false } });
  for (const [handler, req] of [
    [a.handle, request(verify, scan)], [a.handle, request({ ...verify, code: "1123409876" }, scan)],
    [a.handle, request(verify, { "x-prescription-seal": token.slice(0, -1) + "b" })],
    [b.handle, request(verify, { ...scan, origin: alt })],
  ] as const) assert.equal((await handler(req)).status, 200);
  await unavailable(await a.handle(request(issue, staff)));
  const digests = [...a.calls, ...b.calls].map(c => c.args.p_digest);
  assert.equal(new Set(digests).size, 4);
  assert.equal(digests[0], createHash("sha256").update(["paper-prescription-v1", origin, token, verify.code].join("\n")).digest("hex"));
});

test("a scan, a browser preflight, or an incomplete request can never read or issue an order", async () => {
  const { handle, calls } = setup();
  const preflight = await handle(request(undefined, {}, "OPTIONS"));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
  assert.match(preflight.headers.get("access-control-allow-headers")!, /x-prescription-seal/);
  const wrongOrigin = await handle(request(verify, { ...scan, origin: origin + ".example.test" }));
  assert.equal(wrongOrigin.headers.get("access-control-allow-origin"), null);
  await unavailable(wrongOrigin);
  for (const input of [
    request(undefined, scan, "GET"), request(verify, scan, "POST", "?secret=blocked"),
    request(verify, { ...scan, cookie: "example=blocked" }), request(verify, { ...scan, "content-type": "text/plain" }),
    request(verify, { ...scan, "content-length": "257" }), request({ ...verify, padding: "a".repeat(257) }, scan),
    request(verify, { ...scan, ...staff }), request(verify, staff), request(verify), request(issue),
    request(verify, { "x-prescription-seal": token.toUpperCase() }), request({ ...verify, code: 123409876 }, scan),
    request({ ...verify, code: "123409876" }, scan), request({ ...verify, authorization_id: id(1) }, scan),
    request(issue, scan), request(issue, { authorization: "Bearer unknown-session" }),
    request({ ...issue, actor_id: id(90) }, staff), request({ ...issue, p_digest: hash }, staff),
    request({ ...issue, authorization_hash: hash.toUpperCase() }, staff), request({ ...issue, event_id: undefined }, staff),
  ]) await unavailable(await handle(input));
  assert.deepEqual(calls, []);
});

test("a mismatched issuance, provider failure, or extra clinical data yields the same private failure", async () => {
  const wrongStaff = setup({ authenticate: async () => ({ actorId: actor, db: {
    rpc: async (_, args) => ({ error: null, data: {
      version: 1, actor_id: actor, authorization_id: issue.authorization_id,
      seal: { id: args.p_seal_id, event_id: id(99), issued_at: verifiedRecord.issued_at,
        check_count: 0, last_checked_at: null, revoked_at: null },
    } }),
  } }) });
  await unavailable(await wrongStaff.handle(request(issue, staff)));
  for (const result of [
    { data: null, error: null }, { data: verifiedRecord, error: new Error("private failure") },
    { data: { ...verifiedRecord, address: "private address" }, error: null },
    { data: { ...verifiedRecord, checked_at: "2026-12-13T07:00:00Z" }, error: null },
  ]) {
    const { handle } = setup({ service: { rpc: async () => result } });
    await unavailable(await handle(request(verify, scan)));
  }
  const limited = setup({ limitStaff: async () => false, limitPublic: async () => false });
  await unavailable(await limited.handle(request(issue, staff)));
  await unavailable(await limited.handle(request(verify, scan)));
  assert.deepEqual(limited.calls, []);
});

test("verification defaults off, production requires its exact clinic address, issuance needs a second switch", () => {
  const live = "https://mgadheotkdnrsatfivjy.supabase.co";
  const stage = "https://kothoqicubowyhwfsrte.supabase.co";
  const read = (url: string, site: string, enabled?: string, issuance?: string) => {
    const values: Record<string, string | undefined> = {
      SUPABASE_URL: url, PRESCRIPTION_VERIFICATION_ORIGIN: site,
      PRESCRIPTION_VERIFICATION_PUBLIC_ENABLED: enabled, PRESCRIPTION_VERIFICATION_ISSUANCE_ENABLED: issuance,
    };
    return verificationConfig(key => values[key]);
  };
  assert.throws(() => read(live, origin));
  assert.throws(() => read(live, origin, "false", "true"));
  assert.deepEqual(read(live, origin, "true"), { origin, issuance: false });
  assert.deepEqual(read(live, origin, "true", "true"), { origin, issuance: true });
  for (const site of [origin + "/", origin + "?test", origin + ".example.test", "http://thelivingroom.vet"]) {
    assert.throws(() => read(live, site, "true", "true"));
  }
  assert.throws(() => read(stage, origin, "true"));
  assert.throws(() => read("https://unknown.example.test", origin, "true"));
  assert.equal(read(stage, "https://preview.example.test", "true").issuance, false);
  assert.equal(read("http://kong:8000", "http://localhost:3000", "true").issuance, false);
});

test("inbound messages remove the full prescription link and retain existing private link redactions", () => {
  const text = "Check " + origin + "/rx#" + token + " or " + token + " and e1." + "x".repeat(43) +
    " with pa1.key." + "z".repeat(43);
  const expected = "Check [secure prescription link] or [secure prescription link] and [secure estimate link] with [secure visit forms]";
  assert.equal(redactDocumentCapabilities(text), expected);
  assert.deepEqual(redactPrivateCapabilitiesDeep({ messages: [{ text }] }), { messages: [{ text: expected }] });
});
