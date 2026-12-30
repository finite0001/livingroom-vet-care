// Canonical JSON and SHA-256. Pure. Uses Web Crypto, which Deno and Node share.
//
// Canonical form: object keys sorted by code unit, no spaces, undefined
// object values dropped, strings and numbers as JSON.stringify writes them.
// Only plain data is allowed, so the same record always gives the same text.

export class CanonicalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CanonicalError";
  }
}

export function canonicalJson(value: unknown, path = "$"): string {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new CanonicalError(`${path} is not a finite number.`);
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item, index) => {
      if (item === undefined) throw new CanonicalError(`${path}[${index}] is undefined.`);
      return canonicalJson(item, `${path}[${index}]`);
    }).join(",")}]`;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new CanonicalError(`${path} is not plain data.`);
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(record).sort()) {
      if (record[key] === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJson(record[key], `${path}.${key}`)}`);
    }
    return `{${parts.join(",")}}`;
  }
  throw new CanonicalError(`${path} is not plain data.`);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}
