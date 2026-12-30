// Money and text helpers shared by the exporters. Pure.

import type { Cents, IsoDate } from "../contract.ts";
import { PostingBlockedError } from "./types.ts";

export function assertCents(value: Cents, what: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new PostingBlockedError("NOT_CENTS", `${what} is not a whole number of cents.`);
  }
}

/** 123456 -> "1234.56". No currency sign, no thousands separator. */
export function centsToDecimal(cents: Cents): string {
  assertCents(cents, "An amount");
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** 123456 -> 1234.56 as a JSON number. */
export function centsToNumber(cents: Cents): number {
  return Number(centsToDecimal(cents));
}

export function sumCents(values: Cents[]): Cents {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function assertIsoDate(value: IsoDate, what: string): void {
  const match = ISO_DATE.exec(value);
  const month = match ? Number(match[2]) : 0;
  const day = match ? Number(match[3]) : 0;
  if (!match || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new PostingBlockedError("BAD_DATE", `${what} is not a date in the form YYYY-MM-DD.`);
  }
}

export type DateStyle = "MM/DD/YYYY" | "DD/MM/YYYY" | "YYYY-MM-DD";

export function formatDate(value: IsoDate, style: DateStyle): string {
  assertIsoDate(value, "A date");
  const [year, month, day] = value.split("-");
  if (style === "MM/DD/YYYY") return `${month}/${day}/${year}`;
  if (style === "DD/MM/YYYY") return `${day}/${month}/${year}`;
  return value;
}

/** "2027-01" for a payday in January 2027. */
export function monthOf(date: IsoDate): string {
  assertIsoDate(date, "A date");
  return date.slice(0, 7);
}

/** "2027-Q1" for a payday in January to March 2027. */
export function quarterOf(date: IsoDate): string {
  assertIsoDate(date, "A date");
  return `${date.slice(0, 4)}-Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
}

/** True when a spreadsheet would treat the text as a formula. */
export function startsLikeFormula(text: string): boolean {
  return /^[\s]*[-=+@]/.test(text) || /^[\t\r\n]/.test(text);
}

/**
 * One CSV text cell. Always quoted, quotes doubled, line breaks flattened.
 * Text a spreadsheet would run as a formula gets a leading apostrophe.
 */
export function csvCell(value: string | null): string {
  const flat = (value ?? "").replace(/[\r\n]+/g, " ");
  const safe = startsLikeFormula(flat) ? `'${flat}` : flat;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** One CSV amount cell: plain digits, or empty for zero. */
export function csvAmount(cents: Cents): string {
  assertCents(cents, "An amount");
  if (cents < 0) {
    throw new PostingBlockedError("NEGATIVE_AMOUNT", "A journal line cannot be negative.");
  }
  return cents === 0 ? "" : centsToDecimal(cents);
}

export function csvFile(rows: string[][]): string {
  return rows.map((row) => row.join(",")).join("\r\n") + "\r\n";
}
