import assert from "node:assert/strict";
import { test } from "node:test";
import { decrypt } from "../../supabase/functions/_shared/payroll/server/crypto.ts";
import type { SensitiveField } from "../../supabase/functions/_shared/payroll/server/crypto.ts";
import { parseKeyring } from "../../supabase/functions/_shared/payroll/server/crypto.ts";
import { createSensitiveHandler } from "../../supabase/functions/_shared/payroll/server/sensitive.ts";
import { ACCOUNT_A, ACCOUNT_B, CONTRACTOR, dbError, fingerprintOf, MANAGER, post, REQUEST, RING, ROUTING, SECRETS, send, SSN_A, STAFF_A, world } from "./helpers.ts";
import type { Rpc, Setup } from "./helpers.ts";

const handlers: Record<string, Rpc> = {
  payroll_sensitive_write: (a) => ({ id: a.p_id, staff_id: a.p_staff, field: a.p_field }),
  payroll_bank_account_write: (a) => ({ id: a.p_id, staff_id: a.p_staff, hold_until: "2027-05-15" }),
};
const start = (over: Setup = {}) => {
  const w = world({ handlers, ...over });
  return { ...w, handler: createSensitiveHandler(w.deps), writes: () => w.db.calls.filter((c) => c.name in handlers).map((c) => c.args) };
};
const ssn = { requestId: REQUEST, staffId: STAFF_A, kind: "SSN", ssn: "123-45-6789" };
const bank = { requestId: REQUEST, staffId: STAFF_A, kind: "BANK", routingNumber: ROUTING, accountNumber: ACCOUNT_A, accountNumberAgain: ACCOUNT_A, accountType: "CHECKING" };

test("an SSN is stored encrypted and only the last four come back", async () => {
  const s = start();
  const answer = await send(s.handler, post(ssn));
  assert.deepEqual(answer.json, { staffId: STAFF_A, kind: "SSN", last4: "6789" });
  const [w] = s.writes();
  assert.equal(w.p_last_four, "6789");
  assert.equal(w.p_actor, MANAGER);
  assert.ok(!JSON.stringify(w).includes(SSN_A));
  assert.equal(await decrypt(RING, { ownerId: STAFF_A, field: "SSN", rowId: w.p_id as string }, { ciphertext: w.p_ciphertext as string, nonce: w.p_nonce as string, keyId: w.p_key_id as string }), SSN_A);
});

test("a contractor's EIN is stored encrypted under its own field", async () => {
  const ask = { requestId: REQUEST, staffId: CONTRACTOR, kind: "EIN", ein: "12-3456789" };
  const s = start();
  const answer = await send(s.handler, post(ask));
  assert.deepEqual(answer.json, { staffId: CONTRACTOR, kind: "EIN", last4: "6789" });
  const [w] = s.writes();
  assert.deepEqual([w.p_field, w.p_staff, w.p_last_four], ["EIN", CONTRACTOR, "6789"]);
  assert.ok(!JSON.stringify(w).includes("123456789"));
  const sealed = { ciphertext: w.p_ciphertext as string, nonce: w.p_nonce as string, keyId: w.p_key_id as string };
  assert.equal(await decrypt(RING, { ownerId: CONTRACTOR, field: "EIN", rowId: w.p_id as string }, sealed), "123456789");
  await assert.rejects(decrypt(RING, { ownerId: CONTRACTOR, field: "SSN", rowId: w.p_id as string }, sealed));
  for (const ein of ["12345678", "123-45-6789", "1234567890", 123456789, undefined]) assert.equal((await send(s.handler, post({ ...ask, ein }))).json.code, "INVALID_VALUE");
  assert.equal((await send(s.handler, post({ ...ask, ssn: SSN_A }))).json.code, "BAD_REQUEST");
  assert.equal(s.writes().length, 1);
  const staff = start({ role: "STAFF" });
  assert.equal((await send(staff.handler, post(ask))).status, 403);
  const refused = start({ handlers: { payroll_sensitive_write: () => { throw dbError("23514", "Only a contractor can give an EIN instead of a Social Security number"); } } });
  assert.match((await send(refused.handler, post({ ...ask, staffId: STAFF_A }))).json.error, /Only a contractor/);
});

test("a bank account is saved in one call: both numbers, one fingerprint, on hold", async () => {
  const s = start();
  const answer = await send(s.handler, post(bank));
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.last4, "0001");
  assert.equal(answer.json.holdUntil, "2027-05-15");
  for (const secret of SECRETS) assert.ok(!answer.text.includes(secret));
  assert.equal(s.writes().length, 1);
  const [w] = s.writes();
  assert.deepEqual([w.p_fingerprint, w.p_account_type, w.p_holder, w.p_aal, w.p_routing_last_four, w.p_account_last_four], [await fingerprintOf(ACCOUNT_A), "CHECKING", "CONSUMER", "aal2", "0003", "0001"]);
  for (const secret of SECRETS) assert.ok(!JSON.stringify(w).includes(secret));
  const open = (field: SensitiveField, part: string) => decrypt(RING, { ownerId: STAFF_A, field, rowId: w.p_id as string }, { ciphertext: w[`p_${part}_ciphertext`] as string, nonce: w[`p_${part}_nonce`] as string, keyId: w.p_key_id as string });
  assert.equal(await open("BANK_ROUTING", "routing"), ROUTING);
  assert.equal(await open("BANK_ACCOUNT", "account"), ACCOUNT_A);
});

test("a retry uses the same id; a corrected number under the same request does not", async () => {
  const s = start();
  await send(s.handler, post(bank));
  await send(s.handler, post(bank));
  await send(s.handler, post({ ...bank, accountNumber: ACCOUNT_B, accountNumberAgain: ACCOUNT_B }));
  await send(s.handler, post({ ...bank, accountType: "SAVINGS" }));
  const ids = s.writes().map((w) => w.p_id);
  assert.equal(ids[0], ids[1]);
  assert.equal(new Set(ids).size, 3);
});

test("staff may enter their own number, and nobody else's", async () => {
  for (const role of ["STAFF", "TIME_MANAGER", "ADMIN"] as const) {
    const own = start({ role });
    assert.equal((await send(own.handler, post({ ...ssn, staffId: MANAGER }))).status, 200, role);
    const other = start({ role });
    assert.equal((await send(other.handler, post(ssn))).status, 403, role);
    assert.equal(other.writes().length, 0);
  }
});

test("each bad entry is refused before anything is stored", async () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ ...ssn, ssn: "666-45-6789" }, "INVALID_VALUE"], [{ ...ssn, ssn: undefined }, "INVALID_VALUE"], [{ ...bank, routingNumber: "900000004" }, "INVALID_VALUE"],
    [{ ...bank, accountNumber: "12" }, "INVALID_VALUE"], [{ ...bank, accountNumberAgain: ACCOUNT_B }, "NUMBERS_DIFFER"], [{ ...bank, accountType: "OTHER" }, "ACCOUNT_TYPE"], [{ ...bank, holder: "OTHER" }, "ACCOUNT_HOLDER"],
    [{ ...ssn, kind: "OTHER" }, "BAD_REQUEST"], [{ ...ssn, staffId: "x" }, "BAD_REQUEST"], [{ ...ssn, requestId: undefined }, "BAD_REQUEST"], [{ ...ssn, accountNumber: ACCOUNT_A }, "BAD_REQUEST"],
  ];
  for (const [body, code] of cases) {
    const s = start();
    const answer = await send(s.handler, post(body));
    assert.equal(answer.status, 400, code);
    assert.equal(answer.json.code, code);
    assert.equal(s.writes().length, 0);
  }
});

test("missing keys and a database refusal are reported plainly", async () => {
  const noKeys = start({ keyring: () => parseKeyring({}) });
  const answer = await send(noKeys.handler, post(ssn));
  assert.equal(answer.status, 503);
  assert.equal(answer.json.error, "Payroll encryption keys are not set up.");
  assert.equal(noKeys.writes().length, 0);
  const refused = start({ handlers: { payroll_sensitive_write: () => { throw dbError("42501", "Assigned manager access required"); } } });
  assert.equal((await send(refused.handler, post(ssn))).status, 403);
  const odd = start({ handlers: { payroll_sensitive_write: () => ({ id: "x" }) } });
  assert.equal((await send(odd.handler, post(ssn))).json.code, "DATA_NOT_UNDERSTOOD");
});
