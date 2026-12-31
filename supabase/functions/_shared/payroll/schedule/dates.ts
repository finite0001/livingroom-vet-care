// Calendar-date helpers for payroll schedules. Pure: no clock access.
// Dates are ISO strings (YYYY-MM-DD) and are treated as plain calendar days.

import type { IsoDate } from "../contract.ts";

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function toEpochDay(date: IsoDate): number {
  const m = ISO.exec(date);
  if (!m) throw new Error(`Not a date in YYYY-MM-DD form: "${date}"`);
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    throw new Error(`Not a real calendar date: "${date}"`);
  }
  return Math.round(ms / DAY_MS);
}

export function fromEpochDay(day: number): IsoDate {
  const d = new Date(day * DAY_MS);
  return isoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function isoDate(year: number, month: number, day: number): IsoDate {
  const p = (n: number, w: number) => String(n).padStart(w, "0");
  return `${p(year, 4)}-${p(month, 2)}-${p(day, 2)}`;
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return fromEpochDay(toEpochDay(date) + days);
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekday(date: IsoDate): number {
  return (((toEpochDay(date) + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
}

export function isWeekend(date: IsoDate): boolean {
  const w = weekday(date);
  return w === 0 || w === 6;
}

export function yearOf(date: IsoDate): number {
  toEpochDay(date);
  return Number(date.slice(0, 4));
}

export function monthOf(date: IsoDate): number {
  toEpochDay(date);
  return Number(date.slice(5, 7));
}

export function dayOf(date: IsoDate): number {
  toEpochDay(date);
  return Number(date.slice(8, 10));
}

export type Quarter = 1 | 2 | 3 | 4;

export function quarterOf(date: IsoDate): Quarter {
  return (Math.floor((monthOf(date) - 1) / 3) + 1) as Quarter;
}

export function lastDayOfMonth(year: number, month: number): IsoDate {
  const d = new Date(Date.UTC(year, month, 0)); // day 0 of the next month
  return isoDate(year, month, d.getUTCDate());
}

export function firstDayOfMonth(year: number, month: number): IsoDate {
  return isoDate(year, month, 1);
}

/** The month after (year, month). */
export function nextMonth(year: number, month: number): { year: number; month: number } {
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

export function quarterStart(year: number, quarter: Quarter): IsoDate {
  return isoDate(year, (quarter - 1) * 3 + 1, 1);
}

export function quarterEnd(year: number, quarter: Quarter): IsoDate {
  return lastDayOfMonth(year, quarter * 3);
}

export function quarterMonths(quarter: Quarter): [number, number, number] {
  const first = (quarter - 1) * 3 + 1;
  return [first, first + 1, first + 2];
}

export function minDate(a: IsoDate, b: IsoDate): IsoDate {
  return a <= b ? a : b;
}

export function maxDate(a: IsoDate, b: IsoDate): IsoDate {
  return a >= b ? a : b;
}

/** "Tue, Jun 15, 2027" */
export function formatDate(date: IsoDate): string {
  return `${WEEKDAYS[weekday(date)]}, ${MONTHS[monthOf(date) - 1]} ${dayOf(date)}, ${yearOf(date)}`;
}

export function monthName(month: number): string {
  return MONTHS_LONG[month - 1];
}

/** "$1,234.56" from integer cents. */
export function formatMoney(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, "0")}`;
}
