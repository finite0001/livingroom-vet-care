// Holiday calendars, one table per calendar per year, each with its source.
// Asking about a date with no table throws: never guess a holiday.
//
// IRS      - District of Columbia legal holidays. These move federal due dates.
// BANK     - Federal Reserve holidays. Bank payments do not settle on these days.
// COLORADO - Colorado state holidays. These move Colorado due dates.

import type { IsoDate } from "../contract.ts";
import { addDays, formatDate, isWeekend, yearOf } from "./dates.ts";

export type CalendarId = "IRS" | "BANK" | "COLORADO";

export interface HolidayTable {
  calendar: CalendarId;
  year: number;
  source: string;
  /** False when the official list for that year was not published when this was written. */
  confirmed: boolean;
  /** Last date this table may be used for. Missing means the whole year. */
  coversThrough?: IsoDate;
  note?: string;
  days: Record<IsoDate, string>;
}

const PUB15 = "https://www.irs.gov/pub/irs-pdf/p15.pdf";
const USC_6103 = "https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title5-section6103";
const FED = "https://www.frbservices.org/about/holiday-schedules";
const FED_K8 = "https://www.federalreserve.gov/aboutthefed/k8.htm";
const CO_SOS = "https://www.coloradosos.gov/pubs/info_center/holidayCalendar.html";
const CRS_24_11_101 = "Colorado Revised Statutes 24-11-101 (legal holidays)";

export const HOLIDAY_TABLES: HolidayTable[] = [
  {
    calendar: "IRS",
    year: 2027,
    source: `${PUB15} (Publication 15 for 2027, section 11)`,
    confirmed: true,
    days: {
      "2027-01-01": "New Year's Day",
      "2027-01-18": "Birthday of Martin Luther King, Jr.",
      "2027-02-15": "Washington's Birthday",
      "2027-04-16": "District of Columbia Emancipation Day",
      "2027-05-31": "Memorial Day",
      "2027-06-18": "Juneteenth (observed)",
      "2027-07-05": "Independence Day (observed)",
      "2027-09-06": "Labor Day",
      "2027-10-11": "Columbus Day",
      "2027-11-11": "Veterans Day",
      "2027-11-25": "Thanksgiving Day",
      "2027-12-24": "Christmas Day (observed)",
      "2027-12-31": "New Year's Day 2028 (observed)",
    },
  },
  {
    calendar: "IRS",
    year: 2028,
    source: `${USC_6103} (third Monday of January and of February); ${FED}`,
    confirmed: false,
    coversThrough: "2028-02-29",
    note: "Publication 15 for 2028 was not published yet. January and February only, taken from the federal holiday statute. Replace with the full 2028 list.",
    days: {
      "2028-01-17": "Birthday of Martin Luther King, Jr.",
      "2028-02-21": "Washington's Birthday",
    },
  },
  {
    calendar: "BANK",
    year: 2026,
    source: `${FED_K8} and ${FED} (Independence Day falls on a Saturday; the Reserve Banks are open the Friday before)`,
    confirmed: true,
    note: "Needed because a January payday counts bank days back into December.",
    days: {
      "2026-01-01": "New Year's Day",
      "2026-01-19": "Martin Luther King Jr. Day",
      "2026-02-16": "Presidents Day",
      "2026-05-25": "Memorial Day",
      "2026-06-19": "Juneteenth",
      "2026-09-07": "Labor Day",
      "2026-10-12": "Columbus Day",
      "2026-11-11": "Veterans Day",
      "2026-11-26": "Thanksgiving Day",
      "2026-12-25": "Christmas Day",
    },
  },
  {
    calendar: "BANK",
    year: 2027,
    source: `${FED} (holidays on a Saturday are not observed on the Friday)`,
    confirmed: true,
    days: {
      "2027-01-01": "New Year's Day",
      "2027-01-18": "Martin Luther King Jr. Day",
      "2027-02-15": "Presidents Day",
      "2027-05-31": "Memorial Day",
      "2027-07-05": "Independence Day (observed)",
      "2027-09-06": "Labor Day",
      "2027-10-11": "Columbus Day",
      "2027-11-11": "Veterans Day",
      "2027-11-25": "Thanksgiving Day",
    },
  },
  {
    calendar: "BANK",
    year: 2028,
    source: `${FED} (holidays on a Saturday are not observed on the Friday)`,
    confirmed: true,
    days: {
      "2028-01-17": "Martin Luther King Jr. Day",
      "2028-02-21": "Presidents Day",
      "2028-05-29": "Memorial Day",
      "2028-06-19": "Juneteenth",
      "2028-07-04": "Independence Day",
      "2028-09-04": "Labor Day",
      "2028-10-09": "Columbus Day",
      "2028-11-23": "Thanksgiving Day",
      "2028-12-25": "Christmas Day",
    },
  },
  {
    calendar: "COLORADO",
    year: 2027,
    source: `${CO_SOS} (state office closures for 2027)`,
    confirmed: true,
    note: "Taken from a state office closure list. The City and County of Denver keeps its own holiday list, which was not checked.",
    days: {
      "2027-01-01": "New Year's Day",
      "2027-01-18": "Birthday of Dr. Martin Luther King, Jr.",
      "2027-02-15": "Washington-Lincoln Day",
      "2027-05-31": "Memorial Day",
      "2027-06-18": "Juneteenth (observed)",
      "2027-07-05": "Independence Day (observed)",
      "2027-09-06": "Labor Day",
      "2027-10-04": "Frances Xavier Cabrini Day",
      "2027-11-11": "Veterans' Day",
      "2027-11-25": "Thanksgiving",
      "2027-12-24": "Christmas (observed)",
    },
  },
  {
    calendar: "COLORADO",
    year: 2028,
    source: CRS_24_11_101,
    confirmed: false,
    coversThrough: "2028-02-29",
    note: "The 2028 state closure list was not published yet. January and February only, from the statute. Replace with the full 2028 list.",
    days: {
      "2028-01-17": "Birthday of Dr. Martin Luther King, Jr.",
      "2028-02-21": "Washington-Lincoln Day",
    },
  },
];

const HOLIDAYS_OF: Record<CalendarId, string> = { IRS: "IRS holidays", BANK: "bank holidays", COLORADO: "Colorado state holidays" };

export function holidayTableFor(calendar: CalendarId, date: IsoDate): HolidayTable {
  const year = yearOf(date);
  const table = HOLIDAY_TABLES.find((t) => t.calendar === calendar && t.year === year);
  if (!table) {
    throw new Error(
      `The ${HOLIDAYS_OF[calendar]} for ${year} are not in the app yet, so a date could not be worked out. They must be added first.`,
    );
  }
  if (table.coversThrough && date > table.coversThrough) {
    throw new Error(
      `The ${HOLIDAYS_OF[calendar]} for ${year} are only in the app through ${formatDate(table.coversThrough)}, so a date could not be worked out. The rest must be added first.`,
    );
  }
  return table;
}

export function holidayName(date: IsoDate, calendar: CalendarId): string | null {
  return holidayTableFor(calendar, date).days[date] ?? null;
}

/** A business day on every calendar given. */
export function isBusinessDay(date: IsoDate, calendars: CalendarId[]): boolean {
  if (isWeekend(date)) return false;
  return calendars.every((c) => holidayName(date, c) === null);
}

/** The date itself when it is a business day, otherwise the next one. */
export function nextBusinessDay(date: IsoDate, calendars: CalendarId[]): IsoDate {
  let d = date;
  while (!isBusinessDay(d, calendars)) d = addDays(d, 1);
  return d;
}

/** The date itself when it is a business day, otherwise the one before. */
export function previousBusinessDay(date: IsoDate, calendars: CalendarId[]): IsoDate {
  let d = date;
  while (!isBusinessDay(d, calendars)) d = addDays(d, -1);
  return d;
}

/** Move forward (count > 0) or back (count < 0) by whole business days. */
export function addBusinessDays(date: IsoDate, count: number, calendars: CalendarId[]): IsoDate {
  let d = date;
  const step = count < 0 ? -1 : 1;
  for (let left = Math.abs(count); left > 0; ) {
    d = addDays(d, step);
    if (isBusinessDay(d, calendars)) left--;
  }
  return d;
}
