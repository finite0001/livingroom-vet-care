import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bankFingerprint, cleanAccount, cleanRouting, cleanSsn, constantTimeEqual, decrypt, encrypt, FieldCryptoError, fromBase64, parseKeyring, rewrap, ssnFingerprint, toBase64,
} from "../../supabase/functions/_shared/payroll/server/crypto.ts";
import type { EncryptedValue, FieldOwner } from "../../supabase/functions/_shared/payroll/server/crypto.ts";
import { ACCOUNT_A, REQUEST, RING, ROUTING, RUN, SSN_A, STAFF_A, STAFF_B, testKey } from "./helpers.ts";

const owner: FieldOwner = { ownerId: STAFF_A, field: "SSN", rowId: REQUEST };
const cannot = (e: unknown) => e instanceof FieldCryptoError && e.code === "CANNOT_DECRYPT" && !e.message.includes(SSN_A);

test("a value comes back as it went in, and two encryptions differ", async () => {
  const one = await encrypt(RING, owner, SSN_A);
  const two = await encrypt(RING, owner, SSN_A);
  assert.equal(await decrypt(RING, owner, one), SSN_A);
  assert.notEqual(one.ciphertext, two.ciphertext);
  assert.notEqual(one.nonce, two.nonce);
});

test("the stored form fits the database's rules", async () => {
  const v = await encrypt(RING, owner, SSN_A);
  assert.match(v.ciphertext, /^[A-Za-z0-9+/]+={0,2}$/);
  assert.ok(v.ciphertext.length >= 28 && v.ciphertext.length <= 4096);
  assert.match(v.nonce, /^[A-Za-z0-9+/]{16}$/);
  assert.match(v.keyId, /^[A-Za-z0-9._:-]{1,64}$/);
  assert.ok(!Buffer.from(v.ciphertext, "base64").includes(SSN_A));
});

test("changing any stored byte is caught", async () => {
  const v = await encrypt(RING, owner, SSN_A);
  const bytes = fromBase64(v.ciphertext);
  for (let i = 0; i < bytes.length; i++) {
    const bad = bytes.slice();
    bad[i] ^= 1;
    await assert.rejects(decrypt(RING, owner, { ...v, ciphertext: toBase64(bad) }), cannot);
  }
  const nonce = fromBase64(v.nonce);
  nonce[0] ^= 1;
  await assert.rejects(decrypt(RING, owner, { ...v, nonce: toBase64(nonce) }), cannot);
  for (const broken of [{ ...v, ciphertext: "" }, { ...v, ciphertext: "AAAA" }, { ...v, keyId: "other" }, { ...v, keyId: "constructor" }] as EncryptedValue[]) {
    await assert.rejects(decrypt(RING, owner, broken), cannot);
  }
});

test("a value cannot be moved to another person, another field or another row", async () => {
  const v = await encrypt(RING, owner, SSN_A);
  await assert.rejects(decrypt(RING, { ...owner, ownerId: STAFF_B }, v), cannot);
  await assert.rejects(decrypt(RING, { ...owner, field: "BANK_ACCOUNT" }, v), cannot);
  await assert.rejects(decrypt(RING, { ...owner, rowId: RUN }, v), cannot, "an older row of the same person");
});

test("rotation: rewrapped values open with the new key alone", async () => {
  const both = { ...RING, activeKeyId: "k2", keys: { ...RING.keys, k2: testKey(2) } };
  const old = await encrypt(RING, owner, SSN_A);
  assert.equal(await decrypt(both, owner, old), SSN_A);
  const moved = await rewrap(both, owner, old);
  assert.equal(moved.keyId, "k2");
  const onlyNew = { ...both, keys: { k2: both.keys.k2 } };
  assert.equal(await decrypt(onlyNew, owner, moved), SSN_A);
  await assert.rejects(decrypt(onlyNew, owner, old), cannot);
  await assert.rejects(rewrap(both, { ...owner, ownerId: STAFF_B }, old), cannot);
  assert.equal(await rewrap(both, owner, moved), moved);
});

test("fingerprints are stable, keyed, and change with either number", async () => {
  const print = await bankFingerprint(RING, ROUTING, ACCOUNT_A);
  assert.match(print, /^[0-9a-f]{64}$/);
  assert.equal(await bankFingerprint(RING, ROUTING, ACCOUNT_A), print);
  assert.notEqual(await bankFingerprint(RING, ROUTING, "9990000002"), print);
  assert.notEqual(await bankFingerprint(RING, "912345675", ACCOUNT_A), print);
  assert.notEqual(await bankFingerprint({ ...RING, fingerprintKey: testKey(8) }, ROUTING, ACCOUNT_A), print);
  assert.notEqual(await bankFingerprint(RING, ROUTING + "9", ACCOUNT_A.slice(1)), print);
  assert.notEqual(await ssnFingerprint(RING, SSN_A), await bankFingerprint(RING, SSN_A, ""));
});

test("keys: anything wrong is 'not set up' and says nothing else", () => {
  const key = toBase64(testKey(1));
  const print = toBase64(testKey(9));
  assert.equal(parseKeyring({ keys: JSON.stringify({ k1: key }), activeKeyId: "k1", fingerprintKey: print }).activeKeyId, "k1");
  for (const bad of [
    {}, { keys: "{}", activeKeyId: "k1", fingerprintKey: print }, { keys: JSON.stringify({ k1: key }), activeKeyId: "k2", fingerprintKey: print },
    { keys: JSON.stringify({ k1: "c2hvcnQ=" }), activeKeyId: "k1", fingerprintKey: print }, { keys: JSON.stringify({ k1: key }), activeKeyId: "k1", fingerprintKey: key },
    { keys: JSON.stringify({ k1: key }), activeKeyId: "toString", fingerprintKey: print }, { keys: JSON.stringify({ k1: key }), activeKeyId: "k1" },
  ]) {
    assert.throws(() => parseKeyring(bad), (e) => e instanceof FieldCryptoError && e.message === "Payroll encryption keys are not set up.");
  }
});

test("constant-time compare gives the right answer", () => {
  assert.ok(constantTimeEqual("abc", "abc"));
  assert.ok(!constantTimeEqual("abc", "abd"));
  assert.ok(!constantTimeEqual("abc", "abcd"));
});

test("Social Security numbers: accepted shapes and refused ranges", () => {
  assert.equal(cleanSsn("123-45-6789"), SSN_A);
  assert.equal(cleanSsn("123 45 6789"), SSN_A);
  for (const bad of ["000456789", "666456789", "900456789", "999456789", "123006789", "123450000", "12345678", "1234567890", "12-345-6789", "", null, 123456789]) {
    assert.throws(() => cleanSsn(bad), (e) => e instanceof FieldCryptoError && (bad === null || bad === "" || !e.message.includes(String(bad))));
  }
});

test("routing and account numbers are checked", () => {
  assert.equal(cleanRouting(ROUTING), ROUTING);
  for (const bad of ["900000004", "000000000", "90000000", "abcdefghi", null]) assert.throws(() => cleanRouting(bad), FieldCryptoError);
  assert.equal(cleanAccount(" 9990000001 "), ACCOUNT_A);
  for (const bad of ["123", "123456789012345678", "0000", "12 34", "12a4", null]) assert.throws(() => cleanAccount(bad), FieldCryptoError);
});

test("keys: all zeros, one byte repeated, or the wrong length is refused, for every key", async () => {
  const good = { k1: testKey(1), k2: testKey(2) };
  const weak = [new Uint8Array(32), new Uint8Array(32).fill(7), new Uint8Array(32).fill(255), testKey(1).slice(1), new Uint8Array([...testKey(1), 1]), new Uint8Array(0)];
  for (const key of weak) {
    for (const ring of [{ keys: { ...good, k1: key }, print: testKey(9) }, { keys: { ...good, k2: key }, print: testKey(9) }, { keys: good, print: key }]) {
      const text = { keys: JSON.stringify(Object.fromEntries(Object.entries(ring.keys).map(([id, k]) => [id, toBase64(k)]))), activeKeyId: "k1", fingerprintKey: toBase64(ring.print) };
      assert.throws(() => parseKeyring(text), (e) => e instanceof FieldCryptoError && e.code === "KEYS_NOT_SET_UP" && e.message === "Payroll encryption keys are not set up.");
      await assert.rejects(encrypt({ activeKeyId: "k1", keys: ring.keys, fingerprintKey: ring.print }, owner, SSN_A), /not set up/);
    }
  }
});
