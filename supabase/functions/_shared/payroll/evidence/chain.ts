// Tamper-evident audit chain. Pure.
//
// The database is the authority. The formula here is the one in
// supabase/migrations/20261224181100_audit_chain.sql (workforce.audit_hash),
// reproduced byte for byte so a copy of the log can be checked outside the
// database:
//
//   row_hash = sha256_hex( utf8( jsonb_build_array(
//       prev_hash, chain_seq, id, actor, action, subject, details,
//       to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
//   )::text ) )
//
// The first row's prev_hash is 64 zeros. Each later row's prev_hash is the
// row_hash of the row before it, and chain_seq goes up by one each time, so
// changing, removing or reordering any row breaks every link after it.
//
// "::text" of a jsonb value is Postgres's own layout, written out here by
// `pgJsonbText`:
// - ", " between array items and object members, ": " after a key;
// - object keys in jsonb's stored order: shorter keys first, then by bytes;
// - strings with \" \\ \b \f \n \r \t, other control characters as \u00xx,
//   everything else as it is;
// - numbers as Postgres numeric prints them.
// Numbers are the one place a JSON reader can lose what the database holds:
// jsonb keeps a number's trailing zeros (1.50 stays 1.50) and JavaScript does
// not. Whole numbers that JavaScript holds exactly are safe, and so are
// decimals with no trailing zero. Anything else is refused, never guessed.
// Audit details hold counts, cents, ids and hashes, so this does not arise
// in practice.
//
// The daily anchor (count, last hash, date) is meant to be emailed to the
// accountant: a copy outside the database is what makes a rewrite of the
// whole chain detectable.

import { isSha256Hex, sha256Hex } from "./canonical.ts";
import type { GuardOptions } from "./guard.ts";
import { assertNoSensitive, SensitiveDataError } from "./guard.ts";

export const GENESIS_HASH = "0".repeat(64);

/**
 * One row of workforce.audit, named as the database names it.
 *
 * `id` is part of the hash. The read RPC (public.payroll_audit_read) does
 * not return it yet, nor `prev_hash`; until it does, rows read through it
 * cannot be checked here and must be checked with public.payroll_audit_verify.
 */
export interface AuditRow {
  /** chain_seq: 1 for the first row, then up by one each time. */
  seq: number;
  /** workforce.audit.id. */
  id: number;
  /**
   * The time as the database returns it in JSON: an ISO date and time with
   * an offset (or Z) and up to six decimal places, for example
   * "2027-01-13T09:00:00.123456-07:00". Any offset gives the same hash.
   */
  created_at: string;
  actor: string | null;
  action: string;
  subject: string | null;
  /** The jsonb details, as parsed JSON. */
  details: unknown;
  /** Checked against the row before when present. */
  prev_hash?: string;
  row_hash: string;
}

/** What a row is hashed from: everything but the hashes. */
export type AuditRowContent = Pick<AuditRow, "seq" | "id" | "created_at" | "actor" | "action" | "subject" | "details">;

export class ChainFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChainFormatError";
  }
}

function pgString(text: string, path: string): string {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x22) out += '\\"';
    else if (code === 0x5c) out += "\\\\";
    else if (code === 0x08) out += "\\b";
    else if (code === 0x0c) out += "\\f";
    else if (code === 0x0a) out += "\\n";
    else if (code === 0x0d) out += "\\r";
    else if (code === 0x09) out += "\\t";
    else if (code === 0) throw new ChainFormatError(`${path} holds a character the database cannot store.`);
    else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, "0")}`;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) throw new ChainFormatError(`${path} holds a broken character.`);
      out += text[i] + text[i + 1];
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) throw new ChainFormatError(`${path} holds a broken character.`);
    else out += text[i];
  }
  return `${out}"`;
}

function pgNumber(value: number, path: string): string {
  if (!Number.isFinite(value)) throw new ChainFormatError(`${path} is not a finite number.`);
  if (Number.isInteger(value)) {
    if (!Number.isSafeInteger(value)) throw new ChainFormatError(`${path} is a whole number too large to read back exactly.`);
    return Object.is(value, -0) ? "0" : String(value);
  }
  const text = String(value);
  if (!/^-?\d+\.\d+$/.test(text)) throw new ChainFormatError(`${path} is a number that cannot be written the way the database writes it.`);
  return text;
}

const encoder = new TextEncoder();

/** jsonb's key order: shorter keys first (by bytes), then byte by byte. */
function compareKeys(a: string, b: string): number {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  if (x.length !== y.length) return x.length - y.length;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** A parsed JSON value as Postgres prints the same jsonb value with ::text. */
export function pgJsonbText(value: unknown, path = "$"): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return pgString(value, path);
  if (typeof value === "number") return pgNumber(value, path);
  if (Array.isArray(value)) {
    return `[${value.map((item, index) => {
      if (item === undefined) throw new ChainFormatError(`${path}[${index}] is undefined.`);
      return pgJsonbText(item, `${path}[${index}]`);
    }).join(", ")}]`;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new ChainFormatError(`${path} is not plain data.`);
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(record).sort(compareKeys)) {
      if (record[key] === undefined) throw new ChainFormatError(`${path}.${key} is undefined.`);
      parts.push(`${pgString(key, path)}: ${pgJsonbText(record[key], `${path}.${key}`)}`);
    }
    return `{${parts.join(", ")}}`;
  }
  throw new ChainFormatError(`${path} is not plain data.`);
}

const TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?(?::?\d{2})?)$/;

/** Days from 1970-01-01 to a calendar date. Whole-number arithmetic only. */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(days: number): [number, number, number] {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (month <= 2 ? 1 : 0), month, day];
}

/**
 * The hashed form of a row's time: to_char(created_at at time zone 'UTC',
 * 'YYYY-MM-DD"T"HH24:MI:SS.US'), for example "2027-01-13T16:00:00.123456".
 *
 * The text is read digit by digit, never through a Date (which keeps only
 * milliseconds) and never through a clock or the machine's time zone. The
 * offset in the text is taken off to reach UTC, and the decimal places are
 * padded with zeros to six, which is all the database keeps.
 */
export function utcMicrosText(createdAt: string): string {
  const m = typeof createdAt === "string" ? TIME.exec(createdAt) : null;
  if (!m) throw new ChainFormatError("The row time must be a date and time with an offset, like 2027-01-13T09:00:00.123456-07:00.");
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number);
  const monthDays = [31, (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > monthDays[month - 1] || hour > 23 || minute > 59 || second > 59) {
    throw new ChainFormatError("The row time is not a real date and time.");
  }
  let offsetSeconds = 0;
  if (m[8] !== "Z") {
    const digits = m[8].slice(1).replace(/:/g, "");
    const oh = Number(digits.slice(0, 2));
    const om = Number(digits.slice(2, 4) || "0");
    const os = Number(digits.slice(4, 6) || "0");
    if (oh > 15 || om > 59 || os > 59) throw new ChainFormatError("The row time has an offset that is not valid.");
    offsetSeconds = (m[8][0] === "-" ? -1 : 1) * (oh * 3600 + om * 60 + os);
  }
  const total = daysFromCivil(year, month, day) * 86400 + hour * 3600 + minute * 60 + second - offsetSeconds;
  const days = Math.floor(total / 86400);
  const rest = total - days * 86400;
  const [y, mo, d] = civilFromDays(days);
  if (y < 1 || y > 9999) throw new ChainFormatError("The row time is outside the years this check can write.");
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${String(y).padStart(4, "0")}-${two(mo)}-${two(d)}T${two(Math.floor(rest / 3600))}:${two(Math.floor((rest % 3600) / 60))}:${two(rest % 60)}.${(m[7] ?? "").padEnd(6, "0")}`;
}

/** The exact text the database hashes for a row. */
export function chainHashInput(previousHash: string, row: AuditRowContent): string {
  if (!isSha256Hex(previousHash)) throw new ChainFormatError("The previous hash is not a SHA-256 hash.");
  if (!Number.isSafeInteger(row.seq) || row.seq < 1) throw new ChainFormatError("The row position must be a whole number, 1 or more.");
  if (!Number.isSafeInteger(row.id)) {
    throw new ChainFormatError("The row id is missing. It is part of the hash, so the row cannot be checked without it.");
  }
  if (typeof row.action !== "string") throw new ChainFormatError("The row action is missing.");
  for (const [name, v] of [["actor", row.actor], ["subject", row.subject]] as const) {
    if (v !== null && typeof v !== "string") throw new ChainFormatError(`The row ${name} must be an id or null.`);
  }
  if (row.details === undefined) throw new ChainFormatError("The row details are missing. Use null when the database holds null.");
  return pgJsonbText([previousHash, row.seq, row.id, row.actor, row.action, row.subject, row.details, utcMicrosText(row.created_at)]);
}

/**
 * workforce.audit_hash for one row. Also refuses SSN and bank number shapes
 * in the action and details, which must never be logged.
 */
export async function chainHash(previousHash: string, row: AuditRowContent, guard: GuardOptions = {}): Promise<string> {
  const input = chainHashInput(previousHash, row);
  assertNoSensitive({ action: row.action, details: row.details }, guard);
  return sha256Hex(input);
}

/**
 * Builds the next row the way the database trigger does, for tests and for
 * rehearsing an export. Pass null for the first one. The real log is only
 * ever written by the database.
 */
export async function nextRecord(
  previous: Pick<AuditRow, "seq" | "row_hash"> | null,
  content: Omit<AuditRowContent, "seq">,
  guard: GuardOptions = {},
): Promise<AuditRow> {
  const seq = previous ? previous.seq + 1 : 1;
  const prev_hash = previous ? previous.row_hash : GENESIS_HASH;
  const row: AuditRowContent = { seq, id: content.id, created_at: content.created_at, actor: content.actor, action: content.action, subject: content.subject, details: content.details };
  const row_hash = await chainHash(prev_hash, row, guard);
  return { ...row, prev_hash, row_hash };
}

export type BrokenReason = "OUT_OF_ORDER" | "PREVIOUS_HASH_DOES_NOT_MATCH" | "RECORD_WAS_CHANGED" | "HOLDS_SENSITIVE_DATA";

export interface ChainCheck {
  ok: boolean;
  /** Records checked and found good. */
  verifiedCount: number;
  lastSeq: number | null;
  lastHash: string;
  /** The first broken link. Null when the chain is whole. */
  broken: { index: number; seq: number; reason: BrokenReason; message: string } | null;
}

export interface VerifyOptions extends GuardOptions {
  /** Check a later part of the chain, starting after an anchor already trusted. */
  after?: { seq: number; hash: string };
}

/**
 * Walks the chain oldest first and reports the first broken link, as
 * workforce.audit_verify does. Rows must be in ascending `seq` (the read RPC
 * returns newest first: reverse a page before passing it in), starting at 1
 * or right after `options.after`.
 *
 * Each row's hash is recomputed from the hash of the row before it, so the
 * link is checked whether or not the rows carry `prev_hash`. When they do,
 * a row that no longer points at the row before it is reported as such;
 * when they do not, the same fault shows up as a hash that does not match.
 */
export async function verifyChain(records: AuditRow[], options: VerifyOptions = {}): Promise<ChainCheck> {
  let expectedSeq = options.after ? options.after.seq + 1 : 1;
  let expectedPrev = options.after ? options.after.hash : GENESIS_HASH;
  let lastSeq: number | null = options.after ? options.after.seq : null;
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    const fail = (reason: BrokenReason, message: string): ChainCheck => ({
      ok: false,
      verifiedCount: index,
      lastSeq,
      lastHash: expectedPrev,
      broken: { index, seq: record.seq, reason, message },
    });
    if (record.seq !== expectedSeq) {
      return fail("OUT_OF_ORDER", `Expected record ${expectedSeq} but found ${record.seq}. A record is missing or out of order.`);
    }
    if (record.prev_hash !== undefined && record.prev_hash !== expectedPrev) {
      return fail("PREVIOUS_HASH_DOES_NOT_MATCH", `Record ${record.seq} does not link to the record before it.`);
    }
    let hash: string;
    try {
      hash = await chainHash(expectedPrev, record, options);
    } catch (error) {
      if (error instanceof SensitiveDataError) {
        return fail("HOLDS_SENSITIVE_DATA", `Record ${record.seq} holds a value shaped like a Social Security or bank number.`);
      }
      return fail("RECORD_WAS_CHANGED", `Record ${record.seq} cannot be read as the database wrote it.`);
    }
    if (hash !== record.row_hash) {
      return fail(
        "RECORD_WAS_CHANGED",
        record.prev_hash !== undefined
          ? `Record ${record.seq} was changed after it was written.`
          : `Record ${record.seq} was changed after it was written, or the record before it was.`,
      );
    }
    expectedSeq += 1;
    expectedPrev = record.row_hash;
    lastSeq = record.seq;
  }
  return { ok: true, verifiedCount: records.length, lastSeq, lastHash: expectedPrev, broken: null };
}

/** A row for the daily anchor, with the day it belongs to. */
export interface AnchorRow {
  seq: number;
  row_hash: string;
  /**
   * The America/Denver calendar date (YYYY-MM-DD) of the row's created_at.
   * The caller works it out (the database does: created_at at time zone
   * 'America/Denver'); nothing here does time-zone arithmetic.
   */
  denverDate: string;
}

export interface DailyAnchor {
  /** The America/Denver day (YYYY-MM-DD) the anchor covers. */
  date: string;
  /** Records written that day. */
  count: number;
  /** All records up to the end of that day. */
  totalCount: number;
  firstSeq: number | null;
  lastSeq: number | null;
  /** The chain's last hash at the end of that day. */
  lastHash: string;
  subject: string;
  body: string;
}

/**
 * The summary to email to the accountant each day. Rows must be the whole
 * chain so far, oldest first, each with its America/Denver date. With no
 * date given, it covers the day of the last row.
 */
export function dailyAnchor(records: AnchorRow[], date?: string): DailyAnchor {
  const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  for (let i = 0; i < records.length; i++) {
    if (!isDay(records[i].denverDate)) throw new Error(`Record ${records[i].seq} has no America/Denver date in the form YYYY-MM-DD.`);
    if (i > 0 && (records[i].seq <= records[i - 1].seq || records[i].denverDate < records[i - 1].denverDate)) {
      throw new Error("The records must be in the order they were written.");
    }
  }
  const day = date ?? (records.length > 0 ? records[records.length - 1].denverDate : "");
  if (!isDay(day)) throw new Error("Give a date in the form YYYY-MM-DD.");
  const upTo = records.filter((record) => record.denverDate <= day);
  const onDay = upTo.filter((record) => record.denverDate === day);
  const last = upTo.length > 0 ? upTo[upTo.length - 1] : null;
  const lastHash = last ? last.row_hash : GENESIS_HASH;
  const count = onDay.length;
  return {
    date: day,
    count,
    totalCount: upTo.length,
    firstSeq: count > 0 ? onDay[0].seq : null,
    lastSeq: last ? last.seq : null,
    lastHash,
    subject: `Payroll audit log check for ${day}`,
    body: [
      `Payroll audit log, ${day} (Denver time).`,
      `Records written that day: ${count}.`,
      `Last record number: ${last ? last.seq : "none"}.`,
      `Last hash: ${lastHash}`,
      "Please keep this email. It lets you confirm later that no payroll record was changed.",
    ].join("\n"),
  };
}
