// Moving stored numbers to a new key, in parts, through payroll-sensitive.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FieldKeyring } from "../../supabase/functions/_shared/payroll/server/crypto.ts";
import { bankFingerprint, decrypt, encrypt, fromBase64, rewrap, toBase64 } from "../../supabase/functions/_shared/payroll/server/crypto.ts";
import { Refusal } from "../../supabase/functions/_shared/payroll/server/http.ts";
import { ownerOf, rotate } from "../../supabase/functions/_shared/payroll/server/rotation.ts";
import { createSensitiveHandler } from "../../supabase/functions/_shared/payroll/server/sensitive.ts";
import { ACCOUNT_A, ACCOUNT_B, ACCOUNT_ID_A, ACCOUNT_ID_B, fingerprintOf, post, RING, ROUTING, SECRETS, send, SSN_A, STAFF_A, STAFF_B, storedBank, storedSsn, WORKER_KEY, world, testKey } from "./helpers.ts";

const NEW_RING: FieldKeyring = { ...RING, activeKeyId: "k2", keys: { ...RING.keys, k2: testKey(2) } };
type Stored = { id: string; staff_id: string; field: "SSN"; ciphertext: string; nonce: string; key_id: string; last_four: string; account_id: string | null; fingerprint: string | null };
const byWorker = (body: unknown) => new Request("https://project.functions.example.test/fn", { method: "POST", headers: { apikey: WORKER_KEY, "content-type": "application/json" }, body: JSON.stringify(body) });

async function start(ring: FieldKeyring, limit = 2) {
  const rows = [
    ...(await storedBank(STAFF_A, ACCOUNT_A)).map((r) => ({ ...r, fingerprint: "" })), ...(await storedBank(STAFF_B, ACCOUNT_B)).map((r) => ({ ...r, fingerprint: "" })), { account_id: null, fingerprint: null, ...await storedSsn(STAFF_A, SSN_A) },
  ].map((r, i) => ({ ...r, ...(r.account_id ? { id: `00000000-0000-4000-8000-00000000010${i}` } : {}) })) as unknown as Stored[];
  for (const r of rows) if (r.account_id) r.fingerprint = await fingerprintOf(r.account_id === ACCOUNT_ID_A ? ACCOUNT_A : ACCOUNT_B);
  const w = world({
    keyring: () => ring,
    handlers: {
      // As proposed: KEYS are the rows under another key; FINGERPRINTS are whole accounts. Both in id order, after p_after.
      payroll_sensitive_rotation_read: (a) => {
        if (a.p_what === "KEYS") {
          const old = rows.filter((r) => r.key_id !== a.p_key_id).sort((x, y) => x.id.localeCompare(y.id));
          return { left: old.length, rows: old.filter((r) => a.p_after === null || r.id > (a.p_after as string)).slice(0, limit) };
        }
        const ids = [ACCOUNT_ID_A, ACCOUNT_ID_B].filter((id) => a.p_after === null || id > (a.p_after as string)).slice(0, 1);
        return { left: ids.length, rows: rows.filter((r) => ids.includes(r.account_id ?? "")) };
      },
      payroll_sensitive_rotation_write: (a) => {
        let written = 0;
        for (const change of a.p_rows as Record<string, string>[]) {
          for (const r of rows) {
            if (change.id === r.id && change.was_key_id === r.key_id && change.was_ciphertext === r.ciphertext) { Object.assign(r, { ciphertext: change.ciphertext, nonce: change.nonce, key_id: change.key_id }); written++; }
          }
          const account = rows.filter((r) => r.account_id && r.account_id === change.account_id && r.fingerprint === change.was_fingerprint);
          if (account.length > 0) { for (const r of account) r.fingerprint = change.fingerprint; written++; }
        }
        return { written };
      },
    },
  });
  const handler = createSensitiveHandler(w.deps);
  const run = async (what: string) => {
    const answers = [];
    let after: string | null = null;
    do {
      const answer = await send(handler, byWorker({ kind: "ROTATE", what, after }));
      assert.equal(answer.status, 200, answer.text);
      for (const secret of SECRETS) assert.ok(!answer.text.includes(secret) && !JSON.stringify(w.logs).includes(secret));
      answers.push(answer.json);
      after = answer.json.next;
    } while (after !== null);
    return answers;
  };
  return { ...w, rows, handler, run };
}
const opened = (ring: FieldKeyring, r: Stored) => decrypt(ring, ownerOf({ id: r.id, staffId: r.staff_id, field: r.field, ciphertext: r.ciphertext, nonce: r.nonce, keyId: r.key_id, last4: r.last_four, accountId: r.account_id }), { ciphertext: r.ciphertext, nonce: r.nonce, keyId: r.key_id });

test("keys: every value moves to the new key in parts, and the old key can then be removed", async () => {
  const s = await start(NEW_RING);
  const answers = await s.run("KEYS");
  assert.deepEqual(answers.map((a) => [a.done, a.left]), [[2, 3], [2, 1], [1, 0], [0, 0]]);
  const onlyNew = { ...NEW_RING, keys: { k2: NEW_RING.keys.k2 } };
  assert.deepEqual(await Promise.all(s.rows.map((r) => opened(onlyNew, r))), [ROUTING, ACCOUNT_A, ROUTING, ACCOUNT_B, SSN_A]);
  assert.deepEqual((await s.run("KEYS")).map((a) => a.done), [0]);
});

test("keys: one value that cannot be opened is counted and does not hold up the rest", async () => {
  const s = await start(NEW_RING);
  s.rows[0].staff_id = STAFF_B;
  const answers = await s.run("KEYS");
  assert.equal(answers.reduce((t, a) => t + a.unreadable, 0), 1);
  assert.deepEqual(s.rows.map((r) => r.key_id), ["k1", "k2", "k2", "k2", "k2"]);
  assert.equal(answers.at(-1).left, 1);
});

test("fingerprints: each account is hashed again under the new secret; again changes nothing", async () => {
  const ring = { ...RING, fingerprintKey: testKey(7) };
  const s = await start(ring);
  assert.deepEqual((await s.run("FINGERPRINTS")).map((a) => a.done), [1, 1, 0]);
  assert.deepEqual([s.rows[0].fingerprint, s.rows[3].fingerprint], [await bankFingerprint(ring, ROUTING, ACCOUNT_A), await bankFingerprint(ring, ROUTING, ACCOUNT_B)]);
  assert.deepEqual((await s.run("FINGERPRINTS")).map((a) => a.done), [0, 0, 0]);
});

test("a signed-in person cannot rotate, and the job can do nothing else", async () => {
  const s = await start(NEW_RING);
  assert.equal((await send(s.handler, post({ kind: "ROTATE", what: "KEYS" }))).status, 400);
  assert.equal((await send(s.handler, byWorker({ kind: "SSN", staffId: STAFF_A, ssn: SSN_A, requestId: STAFF_B }))).status, 400);
  assert.equal(s.db.count("payroll_sensitive_rotation_read") + s.db.count("payroll_sensitive_write"), 0);
});

test("keys: the old text goes with each change, so a value replaced in between is left alone", async () => {
  const s = await start(NEW_RING, 5);
  const before = s.rows.map((r) => r.ciphertext);
  const write = s.db.handlers.payroll_sensitive_rotation_write;
  s.db.handlers.payroll_sensitive_rotation_write = (a) => {
    s.rows[4].ciphertext = "changed-meanwhile";
    return write(a);
  };
  const answer = await send(s.handler, byWorker({ kind: "ROTATE", what: "KEYS" }));
  assert.deepEqual([answer.json.done, answer.json.skipped], [4, 1]);
  const sent = s.db.calls.find((c) => c.name === "payroll_sensitive_rotation_write")!.args.p_rows as Record<string, string>[];
  assert.deepEqual(sent.map((r) => r.was_ciphertext).sort(), before.sort());
  assert.ok(sent.every((r) => r.ciphertext !== r.was_ciphertext));
});

test("keys: a value whose number no longer opens is not moved", async () => {
  const s = await start(NEW_RING, 5);
  const bytes = fromBase64(s.rows[4].ciphertext);
  bytes[bytes.length - 1] ^= 1; // the number itself; its wrapped key still opens
  s.rows[4].ciphertext = toBase64(bytes);
  const answer = await send(s.handler, byWorker({ kind: "ROTATE", what: "KEYS" }));
  assert.deepEqual([answer.json.done, answer.json.unreadable], [4, 1]);
  assert.equal(s.rows[4].key_id, "k1");
});

test("keys: nothing is written unless every moved value opens to the same number", async () => {
  const s = await start(NEW_RING, 5);
  const gateway = s.deps.worker(byWorker({}))!;
  const other: typeof rewrap = async (ring, owner) => ({ ...await encrypt(ring, owner, "000000000") });
  const broken: typeof rewrap = async (ring, owner, v) => ({ ...await rewrap(ring, owner, v), nonce: toBase64(new Uint8Array(12)) });
  for (const move of [other, broken]) {
    await assert.rejects(rotate(NEW_RING, gateway, { kind: "ROTATE", what: "KEYS" }, move), (e) => e instanceof Refusal && e.code === "ROTATION_CHECK_FAILED" && !SECRETS.some((x) => e.message.includes(x)));
  }
  assert.equal(s.db.count("payroll_sensitive_rotation_write"), 0);
});
