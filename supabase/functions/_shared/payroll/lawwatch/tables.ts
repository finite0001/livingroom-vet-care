// Every per-year payroll table in one place, not only the tax tables: which years have them all, and a
// fingerprint of what they say. People sign a year for that fingerprint, so changing any number, date,
// form name or source in any of them needs new signatures.

import { canonicalJson } from "../evidence/canonical.ts";
import { sha256Hex } from "../payments/util.ts";
import { HOLIDAY_TABLES } from "../schedule/holidays.ts";
import { supportedYears, tablesVersionFor, taxTablesIn } from "../tax/tables/index.ts";
import { depositRulesFor } from "../schedule/rules.ts";
import { filingRulesFor } from "../schedule/filingCalendar.ts";
import { coUnemploymentRulesFor, famliRulesFor, form940RulesFor, form941RulesFor, form945RulesFor, necRulesFor, w2RulesFor } from "../filings/tables.ts";
import { runRulesFor } from "../runs/rules.ts";

const PER_YEAR: Record<string, (year: number) => unknown> = {
  deposits: depositRulesFor,
  filingDates: filingRulesFor,
  form941: form941RulesFor,
  form940: form940RulesFor,
  form945: form945RulesFor,
  coUnemployment: coUnemploymentRulesFor,
  famli: famliRulesFor,
  w2: w2RulesFor,
  form1099Nec: necRulesFor,
  runs: (year) => runRulesFor(`${year}-01-01`),
};

export function yearsWithAllTables(): number[] {
  return supportedYears().filter((year) =>
    Object.values(PER_YEAR).every((rules) => {
      try {
        rules(year);
        return true;
      } catch {
        return false;
      }
    }),
  );
}

/** Everything the code holds for a year. Holidays of the next year count too: they move due dates for this one. So do the bank holidays of the year before: a January payday counts bank days back into December. */
export function lawValuesFor(year: number): Record<string, unknown> {
  return {
    ...taxTablesIn(year),
    ...Object.fromEntries(Object.entries(PER_YEAR).map(([name, rules]) => [name, rules(year)])),
    holidays: HOLIDAY_TABLES.filter((t) => t.year === year || t.year === year + 1 || (t.calendar === "BANK" && t.year === year - 1)),
  };
}

/** SHA-256 of every value held for the year. Throws when a table is missing. */
export function lawFingerprintFor(year: number): string {
  return sha256Hex(canonicalJson(lawValuesFor(year)));
}

/** What people sign and the gate compares: the readable label, a plus sign, then the fingerprint. */
export function lawVersionFor(year: number): string {
  return `${tablesVersionFor(`${year}-12-31`)}+${lawFingerprintFor(year)}`;
}
