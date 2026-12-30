// The bank holiday list the payment and run rules need, from schedule/.
import type { BankCalendar } from "../payments/calendar.ts";
import { HOLIDAY_TABLES } from "../schedule/holidays.ts";

export function bankCalendar(): BankCalendar {
  const tables = HOLIDAY_TABLES.filter((t) => t.calendar === "BANK").sort((a, b) => a.year - b.year);
  if (tables.length === 0) throw new Error("No bank holiday list is loaded.");
  // Only an unbroken run of years counts as covered.
  const covered = [tables[0]];
  for (const table of tables.slice(1)) {
    if (table.year !== covered[covered.length - 1].year + 1) break;
    covered.push(table);
  }
  return {
    holidays: covered.flatMap((t) => Object.keys(t.days)).sort(),
    coversFrom: `${covered[0].year}-01-01`,
    coversThrough: `${covered[covered.length - 1].year}-12-31`,
    source: covered.map((t) => t.source).join("; "),
  };
}
