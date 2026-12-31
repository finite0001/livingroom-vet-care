// Small hand-written checks for data that comes back from the database.
// A failed check names the field, never the value.

export class ShapeError extends Error {
  path: string;
  constructor(path: string) {
    super(`Unexpected data from the database at ${path}.`);
    this.name = "ShapeError";
    this.path = path;
  }
}

export type Check<T> = (value: unknown, path: string) => T;
export type Row = Record<string, unknown>;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fail = (path: string): never => {
  throw new ShapeError(path);
};

export const row: Check<Row> = (v, p) => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Row) : fail(p));
export const text: Check<string> = (v, p) => (typeof v === "string" && v !== "" ? v : fail(p));
export const anyText: Check<string> = (v, p) => (typeof v === "string" ? v : fail(p));
/** A staff account can have a blank name. One blank must not stop everyone else's page. */
export const personName: Check<string> = (v, p) => (anyText(v, p).trim() === "" ? "Unnamed" : (v as string));
export const flag: Check<boolean> = (v, p) => (typeof v === "boolean" ? v : fail(p));
export const uuid: Check<string> = (v, p) => (typeof v === "string" && UUID.test(v) ? v : fail(p));
export const cents: Check<number> = (v, p) => (typeof v === "number" && Number.isSafeInteger(v) ? v : fail(p));
export const count: Check<number> = (v, p) => (cents(v, p) >= 0 ? (v as number) : fail(p));
export const amount: Check<number> = (v, p) => (typeof v === "number" && Number.isFinite(v) ? v : fail(p));
export const digest: Check<string> = (v, p) => (typeof v === "string" && /^[0-9a-f]{64}$/.test(v) ? v : fail(p));
export const last4: Check<string> = (v, p) => (typeof v === "string" && /^\d{4}$/.test(v) ? v : fail(p));
export const instant: Check<string> = (v, p) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : fail(p));
export const day: Check<string> = (v, p) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return fail(p);
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : fail(p);
};

export function oneOf<T extends string>(values: readonly T[]): Check<T> {
  return (v, p) => (values.includes(v as T) ? (v as T) : fail(p));
}
/** Null or missing becomes null. */
export function orNull<T>(check: Check<T>): Check<T | null> {
  return (v, p) => (v === null || v === undefined ? null : check(v, p));
}
export function list<T>(check: Check<T>): Check<T[]> {
  return (v, p) => (Array.isArray(v) ? v.map((x, i) => check(x, `${p}[${i}]`)) : fail(p));
}
/** Checks the named fields and returns only those. */
export function shape<T extends object>(fields: { [K in keyof T]-?: Check<T[K]> }): Check<T> {
  return (v, p) => {
    const r = row(v, p);
    const out: Row = {};
    for (const key of Object.keys(fields) as (keyof T & string)[]) {
      const value = fields[key](r[key], `${p}.${key}`);
      if (value !== undefined) out[key] = value;
    }
    return out as T;
  };
}
export function maybe<T>(check: Check<T>): Check<T | undefined> {
  return (v, p) => (v === null || v === undefined ? undefined : check(v, p));
}
