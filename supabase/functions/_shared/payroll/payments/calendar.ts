// Banking-day arithmetic. The holiday list is supplied by the caller (from the
// Federal Reserve's published schedule); nothing here knows any holiday.

import type { IsoDate } from "../contract.ts";
import { addDays, dayOfWeek, isIsoDate } from "./util.ts";

export interface BankCalendar {
  /** Bank holidays, as observed. */
  holidays: IsoDate[];
  /** The holiday list is complete from this date through `coversThrough`. */
  coversFrom: IsoDate;
  coversThrough: IsoDate;
  /** Where the holiday list came from. */
  source: string;
}

export type BankingDayAnswer = "YES" | "NO" | "UNKNOWN";

/** UNKNOWN means the calendar does not cover the date, so nothing may rely on it. */
export function bankingDay(date: IsoDate, calendar: BankCalendar): BankingDayAnswer {
  if (!isIsoDate(date)) return "UNKNOWN";
  if (date < calendar.coversFrom || date > calendar.coversThrough) return "UNKNOWN";
  const dow = dayOfWeek(date);
  if (dow === 0 || dow === 6) return "NO";
  return calendar.holidays.includes(date) ? "NO" : "YES";
}

/** Steps by banking days (negative goes back). Null when the calendar runs out. */
export function addBankingDays(date: IsoDate, count: number, calendar: BankCalendar): IsoDate | null {
  const step = count < 0 ? -1 : 1;
  let remaining = Math.abs(count);
  let current = date;
  while (remaining > 0) {
    current = addDays(current, step);
    const answer = bankingDay(current, calendar);
    if (answer === "UNKNOWN") return null;
    if (answer === "YES") remaining--;
  }
  return current;
}

/** The date itself when it is a banking day, otherwise the one before it. */
export function onOrBeforeBankingDay(date: IsoDate, calendar: BankCalendar): IsoDate | null {
  let current = date;
  for (let i = 0; i < 14; i++) {
    const answer = bankingDay(current, calendar);
    if (answer === "UNKNOWN") return null;
    if (answer === "YES") return current;
    current = addDays(current, -1);
  }
  return null;
}
