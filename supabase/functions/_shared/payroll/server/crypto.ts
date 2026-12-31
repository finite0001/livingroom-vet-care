// Field encryption for Social Security numbers and bank details.
//
// Threat model
// - Protects against: a stolen database copy or backup, a person with database
//   read access, a value moved from one person or field to another, and a value
//   changed in storage. The keys live only in the server functions' secrets.
// - Does not protect against: someone who can run code in, or read the secrets
//   of, the server functions; or someone holding both the database and the keys.
// - Each value has its own random 256-bit data key (AES-256-GCM, random 96-bit
//   nonce). The data key is wrapped by a master key named by `keyId`. The owner,
//   field and row are authenticated with the value AND with the wrapped key, so
//   a value moved to another person, field or row (even an older one of the
//   same person) fails to decrypt.
// - The fingerprint is a keyed hash (HMAC-SHA-256, its own secret). Without the
//   secret nobody can test guesses against it; with it, a nine-digit number can
//   be found by trying them all, so that secret needs the same care as the keys.
// - Errors never repeat the value, the key or the ciphertext.
//
// Stored form: `nonce` is the value's nonce. `ciphertext` is base64 of
//   version (1 byte) | wrap nonce (12) | wrapped data key (48) | encrypted value and tag.

import { isValidRoutingNumber } from "../payments/util.ts";

export type SensitiveField = "SSN" | "EIN" | "BANK_ROUTING" | "BANK_ACCOUNT";
export const SENSITIVE_FIELDS: readonly SensitiveField[] = ["SSN", "EIN", "BANK_ROUTING", "BANK_ACCOUNT"];

export interface FieldOwner {
  /** The staff member the value belongs to. */
  ownerId: string;
  field: SensitiveField;
  /** The stored row: the value's own id for a tax number, the bank account's id for its two numbers. Known before encrypting. */
  rowId: string;
}

export interface EncryptedValue {
  ciphertext: string;
  nonce: string;
  keyId: string;
}

export interface FieldKeyring {
  activeKeyId: string;
  /** Master keys by id, 32 bytes each. Old keys stay until every value is rewrapped. */
  keys: Record<string, Uint8Array>;
  /** Separate 32-byte secret for fingerprints. */
  fingerprintKey: Uint8Array;
}

export class FieldCryptoError extends Error {
  code: "KEYS_NOT_SET_UP" | "INVALID_VALUE" | "CANNOT_DECRYPT";
  constructor(code: FieldCryptoError["code"], message: string) {
    super(message);
    this.name = "FieldCryptoError";
    this.code = code;
  }
}

type Bytes = Uint8Array<ArrayBuffer>;
const VERSION = 2;
const NONCE_BYTES = 12;
const WRAPPED_BYTES = 48;
const HEADER_BYTES = 1 + NONCE_BYTES + WRAPPED_BYTES;
const KEY_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const utf8 = (text: string): Bytes => new TextEncoder().encode(text) as Bytes;

const notSetUp = () => new FieldCryptoError("KEYS_NOT_SET_UP", "Payroll encryption keys are not set up.");
const cannotDecrypt = () => new FieldCryptoError("CANNOT_DECRYPT", "A stored payroll number could not be read. Ask the person to enter it again.");
const invalid = (message: string) => new FieldCryptoError("INVALID_VALUE", message);

export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(out);
}

export function fromBase64(text: string): Bytes {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length % 4 !== 0) throw new Error("Not base64.");
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** Reads the keyring from secret text. Any mistake is "not set up", with no detail. */
export function parseKeyring(secrets: { keys?: string; activeKeyId?: string; fingerprintKey?: string }): FieldKeyring {
  try {
    const parsed: unknown = JSON.parse(secrets.keys ?? "");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw notSetUp();
    const keys: Record<string, Uint8Array> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (!KEY_ID.test(id) || typeof value !== "string") throw notSetUp();
      keys[id] = fromBase64(value);
    }
    const ring = { activeKeyId: secrets.activeKeyId ?? "", keys, fingerprintKey: fromBase64(secrets.fingerprintKey ?? "") };
    checkKeyring(ring);
    return ring;
  } catch {
    throw notSetUp();
  }
}

/** 32 bytes, and not a placeholder such as all zeros or one byte repeated. */
const realKey = (key: Uint8Array) => key.length === 32 && key.some((b) => b !== key[0]);

function checkKeyring(ring: FieldKeyring): void {
  if (!Object.hasOwn(ring.keys, ring.activeKeyId)) throw notSetUp();
  if (!realKey(ring.fingerprintKey)) throw notSetUp();
  for (const key of Object.values(ring.keys)) {
    if (!realKey(key) || constantTimeEqual(key, ring.fingerprintKey)) throw notSetUp();
  }
}

export function constantTimeEqual(a: Uint8Array | string, b: Uint8Array | string): boolean {
  const x = typeof a === "string" ? utf8(a) : a;
  const y = typeof b === "string" ? utf8(b) : b;
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function aad(part: "VALUE" | "KEY", owner: FieldOwner, keyId = ""): Bytes {
  if (!owner.ownerId || !owner.rowId || !SENSITIVE_FIELDS.includes(owner.field)) throw invalid("Say whose number this is and what kind.");
  return utf8(JSON.stringify(["lrv-payroll-field", VERSION, part, owner.ownerId.toLowerCase(), owner.field, owner.rowId.toLowerCase(), keyId]));
}

const importKey = (raw: Uint8Array, usage: "encrypt" | "decrypt") =>
  crypto.subtle.importKey("raw", new Uint8Array(raw), "AES-GCM", false, [usage]);

async function seal(raw: Uint8Array, nonce: Bytes, data: Bytes, additionalData: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData, tagLength: 128 }, await importKey(raw, "encrypt"), data));
}

async function open(raw: Uint8Array, nonce: Bytes, data: Bytes, additionalData: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData, tagLength: 128 }, await importKey(raw, "decrypt"), data));
}

function pack(wrapNonce: Bytes, wrapped: Bytes, body: Bytes): string {
  const out = new Uint8Array(HEADER_BYTES + body.length);
  out[0] = VERSION;
  out.set(wrapNonce, 1);
  out.set(wrapped, 1 + NONCE_BYTES);
  out.set(body, HEADER_BYTES);
  return toBase64(out);
}

function unpack(value: EncryptedValue): { wrapNonce: Bytes; wrapped: Bytes; body: Bytes; nonce: Bytes } {
  const all = fromBase64(value.ciphertext);
  const nonce = fromBase64(value.nonce);
  if (all[0] !== VERSION || all.length <= HEADER_BYTES + 16 || nonce.length !== NONCE_BYTES) throw cannotDecrypt();
  return { wrapNonce: all.slice(1, 1 + NONCE_BYTES), wrapped: all.slice(1 + NONCE_BYTES, HEADER_BYTES), body: all.slice(HEADER_BYTES), nonce };
}

async function unwrap(ring: FieldKeyring, owner: FieldOwner, value: EncryptedValue) {
  const parts = unpack(value);
  if (!Object.hasOwn(ring.keys, value.keyId)) throw cannotDecrypt();
  return { ...parts, dataKey: await open(ring.keys[value.keyId], parts.wrapNonce, parts.wrapped, aad("KEY", owner, value.keyId)) };
}

export async function encrypt(ring: FieldKeyring, owner: FieldOwner, plaintext: string): Promise<EncryptedValue> {
  checkKeyring(ring);
  if (plaintext === "" || plaintext.length > 200) throw invalid("There is no number to store.");
  const dataKey = crypto.getRandomValues(new Uint8Array(32));
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const wrapNonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const body = await seal(dataKey, nonce, utf8(plaintext), aad("VALUE", owner));
  const wrapped = await seal(ring.keys[ring.activeKeyId], wrapNonce, dataKey, aad("KEY", owner, ring.activeKeyId));
  dataKey.fill(0);
  return { ciphertext: pack(wrapNonce, wrapped, body), nonce: toBase64(nonce), keyId: ring.activeKeyId };
}

export async function decrypt(ring: FieldKeyring, owner: FieldOwner, value: EncryptedValue): Promise<string> {
  try {
    const { dataKey, nonce, body } = await unwrap(ring, owner, value);
    const plain = await open(dataKey, nonce, body, aad("VALUE", owner));
    dataKey.fill(0);
    return new TextDecoder("utf-8", { fatal: true }).decode(plain);
  } catch {
    throw cannotDecrypt();
  }
}

/** Moves a value to the active master key. The encrypted number itself is not touched or decrypted here; rotation.ts opens both to compare. */
export async function rewrap(ring: FieldKeyring, owner: FieldOwner, value: EncryptedValue): Promise<EncryptedValue> {
  checkKeyring(ring);
  if (value.keyId === ring.activeKeyId) return value;
  try {
    const { dataKey, body } = await unwrap(ring, owner, value);
    const wrapNonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const wrapped = await seal(ring.keys[ring.activeKeyId], wrapNonce, dataKey, aad("KEY", owner, ring.activeKeyId));
    dataKey.fill(0);
    return { ciphertext: pack(wrapNonce, wrapped, body), nonce: value.nonce, keyId: ring.activeKeyId };
  } catch {
    throw cannotDecrypt();
  }
}

/**
 * Keyed hash, 64 hex characters. The owner is left out on purpose, so the same
 * account entered for two people gives the same fingerprint.
 */
async function fingerprint(ring: FieldKeyring, parts: string[]): Promise<string> {
  checkKeyring(ring);
  const key = await crypto.subtle.importKey("raw", new Uint8Array(ring.fingerprintKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(JSON.stringify(["lrv-payroll-fingerprint", 1, ...parts]))));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const ssnFingerprint = (ring: FieldKeyring, ssn: string) => fingerprint(ring, ["SSN", ssn]);
export const einFingerprint = (ring: FieldKeyring, ein: string) => fingerprint(ring, ["EIN", ein]);
export const bankFingerprint = (ring: FieldKeyring, routing: string, account: string) => fingerprint(ring, ["BANK", routing, account]);

// ---------- Input checks. The number typed is never repeated in a message. ----------

/** Nine digits; dashes or spaces in the usual places are accepted. Refuses ranges never issued, and taxpayer numbers that are not SSNs. */
export function cleanSsn(input: unknown): string {
  if (typeof input !== "string" || !/^\d{3}[- ]?\d{2}[- ]?\d{4}$/.test(input.trim())) throw invalid("Enter all 9 digits of the Social Security number.");
  const ssn = input.replace(/\D/g, "");
  if (ssn.startsWith("000") || ssn.startsWith("666") || ssn.startsWith("9") || ssn.slice(3, 5) === "00" || ssn.slice(5) === "0000") {
    throw invalid("That is not a valid Social Security number. Check the card and enter it again.");
  }
  return ssn;
}

/** Nine digits, with or without the dash. Only the shape is checked. */
export function cleanEin(input: unknown): string {
  if (typeof input !== "string" || !/^\d{2}-?\d{7}$/.test(input.trim())) throw invalid("Enter all 9 digits of the employer identification number.");
  return input.replace(/\D/g, "");
}

export function cleanRouting(input: unknown): string {
  const value = typeof input === "string" ? input.trim() : "";
  if (!/^\d{9}$/.test(value) || value === "000000000" || !isValidRoutingNumber(value)) {
    throw invalid("That routing number is not valid. Check the 9 digits on a check or with the bank.");
  }
  return value;
}

export function cleanAccount(input: unknown): string {
  const value = typeof input === "string" ? input.trim() : "";
  if (!/^\d{4,17}$/.test(value) || /^0+$/.test(value)) throw invalid("Enter the account number: 4 to 17 digits, no spaces.");
  return value;
}
