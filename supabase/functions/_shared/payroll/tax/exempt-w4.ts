// The last day a new exempt Form W-4 can be given for a year.

import type { IsoDate } from "../contract.ts";
import { nextBusinessDay } from "../schedule/holidays.ts";
import { federalTablesFor } from "./tables/index.ts";

/**
 * An exempt W-4 lasts through February 15 of the next year (IRS Publication 15 (2027), section 9). The date
 * moves when it is a weekend or a legal holiday: the calendar in Publication 15 leaves that to the reader,
 * and Publication 509 (2027) prints the moved dates, February 16 to give a new form and February 17 to begin
 * withholding, because February 15, 2027 is Washington's Birthday.
 */
export function movedRenewalDay(year: number, monthDay: string): IsoDate {
  return nextBusinessDay(`${year}-${monthDay}`, ["IRS"]);
}

export function exemptW4RenewBy(year: number): IsoDate {
  return movedRenewalDay(year, federalTablesFor(`${year}-01-01`).exemptW4.renewByMonthDay);
}
