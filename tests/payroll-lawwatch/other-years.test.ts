// Nothing borrows another year's numbers, and the refusal reads as a plain sentence.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coUnemploymentRulesFor, efw2LayoutFor, famliRulesFor, form940RulesFor, form941RulesFor, form945RulesFor, necRulesFor, w2RulesFor } from "../../supabase/functions/_shared/payroll/filings/index.ts";
import { yearsWithAllTables } from "../../supabase/functions/_shared/payroll/lawwatch/tables.ts";
import { runRulesFor } from "../../supabase/functions/_shared/payroll/runs/rules.ts";
import { coloradoFrequencyFromAnnual, depositRulesFor, federalScheduleFromLookback, filingRulesFor, form945ScheduleFromLookback, HOLIDAY_TABLES, holidayTableFor } from "../../supabase/functions/_shared/payroll/schedule/index.ts";
import { coloradoTablesFor, denverTablesFor, federalTablesFor } from "../../supabase/functions/_shared/payroll/tax/tables/index.ts";

const PER_YEAR: Record<string, (year: number) => unknown> = {
  "tax payment rules": depositRulesFor, "filing dates": filingRulesFor, "Form 941": form941RulesFor, "Form 940": form940RulesFor, "Form 945": form945RulesFor,
  "Colorado unemployment": coUnemploymentRulesFor, "Colorado FAMLI": famliRulesFor, "Form W-2": w2RulesFor, "Form 1099-NEC": necRulesFor,
  "pay rules": (y) => runRulesFor(`${y}-01-01`), "federal tax tables": (y) => federalTablesFor(`${y}-01-01`), "Colorado tax tables": (y) => coloradoTablesFor(`${y}-01-01`), "Denver tax tables": (y) => denverTablesFor(`${y}-01-01`),
  "tax payment rules ": (y) => federalScheduleFromLookback(y, 0), "tax payment rules  ": (y) => form945ScheduleFromLookback(y, 0), "tax payment rules   ": (y) => coloradoFrequencyFromAnnual(y, 0),
};
/** One or more whole sentences, with no file, table or code name in it. */
const plain = (what: string) => (error: Error) =>
  error.message.includes(what.trim()) && /are not in the app yet/.test(error.message) && /\.$/.test(error.message) && !/\.ts\b|\/|_|[a-z][A-Z]\w*\(/.test(error.message);

test("a year with no figures is refused in plain words, everywhere", () => {
  assert.deepEqual(yearsWithAllTables(), [2027]);
  for (const [what, read] of Object.entries(PER_YEAR)) {
    assert.doesNotThrow(() => read(2027), what);
    for (const year of [2025, 2028, 2029]) assert.throws(() => read(year), plain(what), `${what} ${year}`);
  }
  // The 2027 wage file layout is not published yet either.
  for (const year of [2027, 2028]) assert.throws(() => efw2LayoutFor(year), /layout for \d{4} is not in the app yet\. .*\.$/);
});

test("holidays: past the last day covered, a date is refused and not worked out", () => {
  for (const [calendar, last] of [["IRS", "2028-02-29"], ["COLORADO", "2028-02-29"], ["BANK", "2028-12-31"]] as const) {
    assert.doesNotThrow(() => holidayTableFor(calendar, last));
    for (const day of last === "2028-12-31" ? ["2029-01-01"] : ["2028-03-01", "2029-01-01"]) assert.throws(() => holidayTableFor(calendar, day), /holidays for \d{4} are .*could not be worked out/);
  }
  assert.equal(HOLIDAY_TABLES.length, 7, "a new table: check the days above again");
});
