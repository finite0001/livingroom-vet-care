import { z } from "zod";

const uuid = z.string().guid().refine(value => value === value.toLowerCase());
const instant = z.string().datetime({ offset: true }).refine(value =>
  Number.isFinite(Date.parse(value)) && !/\.\d{7}/.test(value));
const day = z.string().date();
const text = (max: number) => z.string().min(1).max(max).refine(value =>
  value.trim() === value && ![...value].some(c => {
    const n = c.charCodeAt(0);
    return (n < 32 && n !== 9 && n !== 10) || n === 127;
  }));

export const sealTokenSchema = z.string().regex(/^rx1\.[0-9a-f]{48}$/);
const code = z.string().regex(/^[0-9]{10}$/);
const count = z.number().int().nonnegative();
export const sealIssueSchema = z.object({
  action: z.literal("issue"), actor_id: uuid, authorization_id: uuid,
  authorization_hash: z.string().regex(/^[0-9a-f]{64}$/), pet_id: uuid, client_id: uuid,
  event_id: uuid, expected_seal_id: uuid.nullable(),
}).strict();
export const verificationRequestSchema = z.object({ action: z.literal("verify"), code }).strict();

const seal = z.object({
  id: uuid, event_id: uuid, issued_at: instant, revoked_at: instant.nullable(),
  check_count: count, last_checked_at: instant.nullable(),
}).strict().refine(s => (s.check_count === 0) === (s.last_checked_at === null)
  && (!s.last_checked_at || Date.parse(s.last_checked_at) >= Date.parse(s.issued_at))
  && (!s.revoked_at || Date.parse(s.revoked_at) >= Date.parse(s.last_checked_at ?? s.issued_at)));

const status = z.object({ version: z.literal(1), actor_id: uuid, authorization_id: uuid }).strict();
export const sealStatusSchema = status.extend({ seal: seal.nullable() });
export interface SealStatus extends z.infer<typeof sealStatusSchema> {}

export function matchesSealOrigin(url: string, origin: string): boolean {
  try {
    const u = new URL(url);
    return u.origin === origin && (u.protocol === "https:" ||
      (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) &&
      url === origin + "/rx" + u.hash && sealTokenSchema.safeParse(u.hash.slice(1)).success;
  } catch { return false; }
}

export const issuedSealSchema = z.object({
  status: status.extend({ seal: seal.refine(s => !s.revoked_at && !s.check_count) }),
  url: z.string().max(260).refine(value => {
    try { return matchesSealOrigin(value, new URL(value).origin); } catch { return false; }
  }), code,
}).strict();
export interface IssuedSeal extends z.infer<typeof issuedSealSchema> {}

// Only the fields needed to compare the physical original. Reject additional
// fields rather than forwarding a database document or staff response.
export const verificationSchema = z.object({
  version: z.literal(1), checked_at: instant, prior_checks: count,
  reference: z.string().regex(/^[0-9a-f]{8}$/), seal_reference: z.string().regex(/^[0-9a-f]{8}$/),
  issued_at: instant, signed_at: instant,
  starts_on: day, expires_on: day, patient_name: text(200), species: text(100),
  owner_name: text(200), prescriber_name: text(200), license_state: z.string().regex(/^(CO|Colorado)$/i),
  license_number: text(100), practice_name: text(200), practice_phone: text(100),
  medication: text(200), strength: text(200), form: text(100), route: text(100), directions: text(4000),
  quantity_per_fill: z.string().regex(/^(?:0|[1-9]\d{0,10})(?:\.\d{1,3})?$/).regex(/[1-9]/),
  unit: text(50), refills_authorized: count.max(1000),
}).strict().refine(v => {
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Denver",
    year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.parse(v.checked_at));
  return v.starts_on <= date && date <= v.expires_on &&
    Date.parse(v.signed_at) <= Date.parse(v.issued_at) && Date.parse(v.issued_at) <= Date.parse(v.checked_at);
});
export interface Verification extends z.infer<typeof verificationSchema> {}

export async function readVerificationJson(source: Request | Response, limit: number): Promise<unknown> {
  const length = source.headers.get("content-length");
  if (source.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
    (length !== null && (!/^[0-9]+$/.test(length) || Number(length) > limit)) || !source.body) {
    throw new Error("Invalid verification data");
  }
  const reader = source.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, data = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(data + decoder.decode());
      bytes += value.length;
      if (bytes > limit) throw new Error("Invalid verification length");
      data += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
