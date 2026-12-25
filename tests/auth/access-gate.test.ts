import assert from "node:assert/strict";
import test from "node:test";
import {
  accessNotSentMessage, couldNotCheck, createAuthRequestState, deliberatelySignedOutSince,
  noteDeliberateSignOut, reopenChecks, setAccessState, signedOutNotSentMessage, staffFetch,
} from "../../src/hub/contexts/auth-request-state.ts";

const base = "https://clinic.example.test";
async function sending(run: (sent: string[]) => Promise<void>) {
  const original = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = async (input, init) => { sent.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`); return new Response("{}"); };
  try { await run(sent); } finally { globalThis.fetch = original; setAccessState("confirmed"); }
}

test("while access is unconfirmed, reads and sign-in go out but no save does", () => sending(async (sent) => {
  setAccessState("unconfirmed");
  await staffFetch(`${base}/rest/v1/pets`);
  await staffFetch(`${base}/auth/v1/token`, { method: "POST" });
  for (const method of ["POST", "PATCH", "PUT", "DELETE", "post"])
    await assert.rejects(staffFetch(`${base}/rest/v1/rpc/save_clinical_encounter`, { method }), { message: accessNotSentMessage });
  await assert.rejects(staffFetch(`${base}/functions/v1/send`, { method: "POST" }), { message: accessNotSentMessage });
  assert.deepEqual(sent, ["GET /rest/v1/pets", "POST /auth/v1/token"]);
  setAccessState("confirmed");
  await staffFetch(`${base}/rest/v1/pets`, { method: "POST" });
  assert.equal(sent.length, 3);
}));

test("after the sign-in runs out nothing is sent, then or later", () => sending(async (sent) => {
  setAccessState("signed-out");
  const read = assert.rejects(staffFetch(`${base}/rest/v1/pets`), { message: signedOutNotSentMessage });
  const write = assert.rejects(staffFetch(`${base}/rest/v1/pets`, { method: "POST" }), { message: signedOutNotSentMessage });
  await staffFetch(`${base}/auth/v1/token`, { method: "POST" });
  reopenChecks();
  await Promise.all([read, write]);
  await assert.rejects(staffFetch(`${base}/rest/v1/pets`, { method: "POST" }), { message: accessNotSentMessage });
  assert.deepEqual(sent, ["POST /auth/v1/token"]);
}));

test("only silence or a server fault counts as no answer", () => {
  for (const status of [undefined, 0, 408, 429, 500, 503]) assert.equal(couldNotCheck(status), true);
  for (const status of [200, 400, 401, 403, 404, 406]) assert.equal(couldNotCheck(status), false);
});

test("a page is kept only for someone whose access had been confirmed", () => {
  const requests = createAuthRequestState();
  const request = requests.begin("staff-a");
  assert.equal(requests.expire(), null);
  const again = requests.begin("staff-a");
  assert.equal(requests.isCurrent(request), false);
  requests.resolve(again, true);
  assert.equal(requests.expire(), "staff-a");
  assert.equal(requests.isCurrent(again), false, "a late answer from the ended sign-in is ignored");
  assert.equal(requests.begin("staff-a").preserveAccess, true);
  assert.deepEqual([requests.begin("staff-b").identityChanged, requests.begin("staff-b").preserveAccess], [true, false]);
});

test("other tabs can tell a deliberate sign-out from one that ran out", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
  assert.equal(deliberatelySignedOutSince(100, storage), false);
  noteDeliberateSignOut(storage, 200);
  assert.equal(deliberatelySignedOutSince(100, storage), true);
  assert.equal(deliberatelySignedOutSince(300, storage), false);
});
