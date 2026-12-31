// What is owed to each agency because of each pay run.

import { AGENCIES, AGENCY_OF, TAX_CODES } from "../contract.ts";
import type {
  Agency, ColoradoWithholdingFrequency, IsoDate, Liability, Paystub, TaxAmount, TaxCode,
} from "../contract.ts";
import {
  addDays, isoDate, lastDayOfMonth, minDate, monthOf, quarterEnd, quarterOf, toEpochDay, weekday, yearOf,
} from "./dates.ts";
import type { DenverOptFrequency } from "./types.ts";

/**
 * The filing frequencies that decide a return period. Each is asked for only
 * when a liability for that agency exists, and none has a default.
 */
export interface ReturnPeriodSettings {
  /** Assigned by the Colorado Department of Revenue. Needed for CO_DOR. */
  coloradoWithholdingFrequency?: ColoradoWithholdingFrequency;
  /** Needed for DENVER_OPT. */
  denverOptFrequency?: DenverOptFrequency;
}

/**
 * Last day of the return (filing) period a payday's liability is reported
 * in. These are the same periods the deposit and filing calendars use:
 * - IRS_941 (Form 941), CO_UI and CO_FAMLI (quarterly reports): the quarter.
 * - IRS_940 (Form 940) and IRS_945 (Form 945): the calendar year, because
 *   both are annual returns.
 * - CO_DOR: the quarter, the month, or the Saturday-to-Friday week (the
 *   year's last one ends December 31), by the assigned filing frequency.
 * - DENVER_OPT: the month or the quarter, by the Denver filing frequency.
 */
export function returnPeriodEndFor(agency: Agency, payday: IsoDate, settings: ReturnPeriodSettings = {}): IsoDate {
  toEpochDay(payday);
  const year = yearOf(payday);
  const month = monthOf(payday);
  const quarter = quarterEnd(year, quarterOf(payday));
  switch (agency) {
    case "IRS_941":
    case "CO_UI":
    case "CO_FAMLI":
      return quarter;
    case "IRS_940":
    case "IRS_945":
      return isoDate(year, 12, 31);
    case "CO_DOR": {
      const f = settings.coloradoWithholdingFrequency;
      if (f === "QUARTERLY") return quarter;
      if (f === "MONTHLY") return lastDayOfMonth(year, month);
      if (f === "WEEKLY") {
        const friday = addDays(payday, (5 - weekday(payday) + 7) % 7);
        return minDate(friday, isoDate(year, 12, 31));
      }
      throw new Error("The Colorado withholding filing frequency is needed to work out the return period. Enter the one the Department of Revenue assigned.");
    }
    case "DENVER_OPT": {
      const f = settings.denverOptFrequency;
      if (f === "MONTHLY") return lastDayOfMonth(year, month);
      if (f === "QUARTERLY") return quarter;
      throw new Error("The Denver filing frequency is needed to work out the return period for Denver occupational privilege tax.");
    }
    default:
      throw new Error(`No return period rule for agency "${String(agency)}".`);
  }
}

/**
 * One liability per agency per pay run, with one line per tax code.
 *
 * Every paystub carries a line for every code, many at zero. An agency whose
 * lines are all zero in a run gets no liability; within an agency that is
 * owed something, zero lines are kept so the itemisation is complete.
 */
export function liabilitiesFor(stubs: Paystub[], settings: ReturnPeriodSettings = {}): Liability[] {
  const runs = new Map<string, { runId: string; payday: string; byCode: Map<TaxCode, number> }>();
  for (const stub of stubs) {
    const key = `${stub.payday}|${stub.runId}`;
    let run = runs.get(key);
    if (!run) {
      run = { runId: stub.runId, payday: stub.payday, byCode: new Map() };
      runs.set(key, run);
    }
    for (const line of [...stub.employeeTaxes, ...stub.employerTaxes]) {
      if (!(line.code in AGENCY_OF)) {
        throw new Error(`Paystub ${stub.stubId} has an unknown tax code "${line.code}".`);
      }
      if (line.code === "BACKUP_WH") {
        throw new Error(`Paystub ${stub.stubId} has backup withholding on it. That belongs to contractor payments, never a paycheck.`);
      }
      if (!Number.isInteger(line.cents)) {
        throw new Error(`Paystub ${stub.stubId} has a ${line.code} amount that is not whole cents.`);
      }
      run.byCode.set(line.code, (run.byCode.get(line.code) ?? 0) + line.cents);
    }
  }

  const out: Liability[] = [];
  for (const key of [...runs.keys()].sort()) {
    const run = runs.get(key)!;
    for (const agency of AGENCIES) {
      const lines: TaxAmount[] = TAX_CODES
        .filter((code) => AGENCY_OF[code] === agency && run.byCode.has(code))
        .map((code) => ({ code, cents: run.byCode.get(code)! }));
      if (lines.every((l) => l.cents === 0)) continue;
      out.push({
        runId: run.runId,
        payday: run.payday,
        agency,
        returnPeriodEnd: returnPeriodEndFor(agency, run.payday, settings),
        lines,
        cents: lines.reduce((sum, l) => sum + l.cents, 0),
      });
    }
  }
  return out;
}
