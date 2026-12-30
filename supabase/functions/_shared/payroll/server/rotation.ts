// Changing the payroll encryption keys. Only the clinic's own scheduled job can
// ask, with the server credential. It answers with counts, never a number.
//
// Master key (PAYROLL_FIELD_KEYS), for example once a year or after a scare:
//   1. Add a new key beside the old one, and name it in PAYROLL_FIELD_ACTIVE_KEY_ID.
//      New values use it from then on. Old ones still open with the old key.
//   2. Call payroll-sensitive with {"kind":"ROTATE","what":"KEYS"} and pass each
//      answer's `next` back as `after`, until `next` is null. It rewraps each
//      value's own data key, then opens the old and the new one in memory. Unless
//      every pair matches, nothing in that part is written. Stopping part way is
//      safe: start again without `after`, and only what is left is done.
//   3. Remove the old key from PAYROLL_FIELD_KEYS only when `left` is 0.
//      `unreadable` values must be entered again by their owner first.
//
// Fingerprint secret (PAYROLL_FINGERPRINT_KEY): it cannot be changed gradually,
// because the same account must always give the same fingerprint.
//   1. Switch payroll-files off, and finish or void any bank file that was made.
//   2. Replace the secret. An account saved from then on gets the new fingerprint.
//   3. Call {"kind":"ROTATE","what":"FINGERPRINTS"} and pass each answer's `next`
//      back as `after`, in the same way. This opens the two bank numbers in
//      memory to hash them again. Repeating a part changes nothing.
//   4. Approve again any payments that were approved but not sent: the approved
//      hash covers the old fingerprints. Then switch payroll-files back on.

import type { RotateResponse } from "./api-types.ts";
import type { EncryptedValue, FieldKeyring } from "./crypto.ts";
import { bankFingerprint, constantTimeEqual, decrypt, FieldCryptoError, rewrap } from "./crypto.ts";
import type { PayrollGateway, SensitiveValue } from "./db.ts";
import type { Body } from "./http.ts";
import { onlyKeys, Refusal, requireId } from "./http.ts";

const BATCH = 100;
export const ownerOf = (v: SensitiveValue) => ({ ownerId: v.staffId, field: v.field, rowId: v.accountId ?? v.id });

/** Whether the moved value opens, under the new key, to the same number. */
async function sameNumber(ring: FieldKeyring, owner: ReturnType<typeof ownerOf>, number: string, moved: EncryptedValue): Promise<boolean> {
  try {
    return constantTimeEqual(number, await decrypt(ring, owner, moved));
  } catch {
    return false;
  }
}

/** `move` is replaced only in tests. */
export async function rotate(ring: FieldKeyring, gateway: PayrollGateway, body: Body, move: typeof rewrap = rewrap): Promise<RotateResponse> {
  onlyKeys(body, ["kind", "what", "after"]);
  const { what } = body;
  if (body.kind !== "ROTATE" || (what !== "KEYS" && what !== "FINGERPRINTS")) throw new Refusal(400, "BAD_REQUEST", "The scheduled job can only rotate keys or fingerprints.");
  const after = body.after === undefined || body.after === null ? null : requireId(body, "after");
  const { rows, left } = await gateway.rotationBatch({ what, keyId: ring.activeKeyId, after, limit: BATCH });
  if (rows.length === 0) return { kind: "ROTATE", what, done: 0, skipped: 0, unreadable: 0, left, next: null };

  const changed: object[] = [];
  let unreadable = 0;
  let next: string;
  if (what === "KEYS") {
    for (const v of rows) {
      const owner = ownerOf(v);
      let number: string;
      let moved: EncryptedValue;
      try {
        number = await decrypt(ring, owner, v);
        moved = await move(ring, owner, v);
      } catch (error) {
        if (!(error instanceof FieldCryptoError) || error.code !== "CANNOT_DECRYPT") throw error;
        unreadable++; // one broken value must not keep the rest under the old key
        continue;
      }
      if (moved.keyId === v.keyId) continue;
      if (!await sameNumber(ring, owner, number, moved)) throw new Refusal(500, "ROTATION_CHECK_FAILED", "A moved number did not open to the same number, so nothing in this part was changed. Keep the old key and get help.");
      changed.push({ id: v.id, was_key_id: v.keyId, was_ciphertext: v.ciphertext, ciphertext: moved.ciphertext, nonce: moved.nonce, key_id: moved.keyId });
    }
    next = rows[rows.length - 1].id;
  } else {
    const accounts = new Map<string, typeof rows>();
    for (const v of rows) if (v.accountId) accounts.set(v.accountId, [...(accounts.get(v.accountId) ?? []), v]);
    for (const [accountId, halves] of accounts) {
      const open = async (field: SensitiveValue["field"]) => {
        const found = halves.filter((v) => v.field === field);
        if (found.length !== 1) throw new Refusal(409, "MISSING_ACCOUNT", "A stored bank account is not complete, so nothing in this batch was changed.");
        return await decrypt(ring, ownerOf(found[0]), found[0]);
      };
      const fingerprint = await bankFingerprint(ring, await open("BANK_ROUTING"), await open("BANK_ACCOUNT"));
      if (fingerprint !== halves[0].fingerprint) changed.push({ account_id: accountId, was_fingerprint: halves[0].fingerprint, fingerprint });
    }
    next = [...accounts.keys()].at(-1) ?? "";
    if (!next) throw new Refusal(503, "DATA_NOT_UNDERSTOOD", "Payroll records are not in the expected form. Do not retry; ask for help.");
  }
  const done = changed.length === 0 ? 0 : await gateway.rotationSave(what, changed);
  // `skipped`: someone saved over it in between. Another round picks it up.
  return { kind: "ROTATE", what, done, skipped: changed.length - done, unreadable, left: what === "KEYS" ? Math.max(0, left - done) : left, next };
}
