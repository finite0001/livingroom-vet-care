// Colorado wage withholding: form DR 1098 (2027). Line numbers in comments
// are the form's own.

import type { Dr0004, FilingStatus, W4Current, W4Legacy } from "../contract.ts";
import type { ColoradoBracketReading, ColoradoTables } from "./tables/types.ts";
import { pickRow } from "./federal.ts";
import { assertWhole, bigDivRound, safeMul } from "./money.ts";

export function validateDr0004(dr: Dr0004 | null): void {
  if (dr === null) return;
  if (!dr || typeof dr !== "object") throw new Error("DR 0004 must be an object or null.");
  if (!Number.isSafeInteger(dr.formYear) || dr.formYear < 2022 || dr.formYear > 2100) {
    throw new Error("DR 0004 formYear must be the year printed on the form.");
  }
  if (typeof dr.line2Blank !== "boolean") throw new Error("DR 0004 line2Blank must be true or false.");
  // Blank and a number are different answers, and the flag must agree with which one was given.
  if (dr.line2Blank) {
    if (dr.annualAllowanceCents !== null) throw new Error("DR 0004 line 2 is marked blank but has an amount. Clear one or the other.");
  } else {
    if (dr.annualAllowanceCents === null) throw new Error("DR 0004 line 2 has no amount but is not marked blank.");
    assertWhole(dr.annualAllowanceCents, "DR 0004 annualAllowanceCents");
    if (dr.annualAllowanceCents < 0) throw new Error("DR 0004 amounts cannot be below zero.");
  }
  assertWhole(dr.extraCents, "DR 0004 extraCents");
  assertWhole(dr.taxCreditAllowanceCents, "DR 0004 taxCreditAllowanceCents");
  if (dr.extraCents < 0 || dr.taxCreditAllowanceCents < 0) throw new Error("DR 0004 amounts cannot be below zero.");
}

/** Filing status DR 1098 line 1d uses when there is no DR 0004 amount. */
export function coloradoStatus(w4: W4Current | W4Legacy): FilingStatus {
  if (w4.version === "2020_OR_LATER") return w4.filingStatus;
  // An old W-4 has no Step 1(c). Married maps to married filing jointly,
  // single to single, the same way the federal tables treat it.
  return w4.maritalStatus === "MARRIED" ? "MARRIED_JOINT" : "SINGLE_OR_MFS";
}

/**
 * Colorado withholding for one pay period, in cents. Does not look at the
 * W-4 exempt box; the caller handles that.
 *
 * Two readings of the bracket table exist, because the state is not
 * consistent with itself. The printed DR 1098 starts rows 2 to 6 at 25,001,
 * 100,001 and so on, and line 2b says to subtract that column. The state's
 * calculator workbook is reported to subtract 25,000, 100,000 and so on
 * instead. The two differ by one dollar of wages per row, under 9 cents
 * of tax a year, which moves the whole-dollar result by $1 on a small
 * share of paychecks. The default is the printed form
 * ("PRINTED_FORM"); "WORKBOOK" moves each row start down one dollar.
 * Under the printed form, adjusted wages in the one-dollar gap between two
 * rows (for example $25,000.50) stay in the lower row.
 *
 * Rounding: lines 1c to 3c are exact. Line 3e is rounded once, to the
 * nearest whole dollar, 50 cents going up, because Colorado requires
 * withholding in whole dollars.
 */
export function coloradoWithholdingCents(
  taxableWagesCents: number,
  periods: number,
  w4: W4Current | W4Legacy,
  dr0004: Dr0004 | null,
  t: ColoradoTables,
  reading?: ColoradoBracketReading,
): number {
  const w = t.withholding;
  const offset = (reading ?? w.bracketReading) === "WORKBOOK" ? w.workbookOffsetCents : 0;
  const rows = offset === 0
    ? w.rows
    : w.rows.map((r) => (r.atLeastCents > 0 ? { ...r, atLeastCents: r.atLeastCents - offset } : r));
  const dr = dr0004;
  const annual = safeMul(taxableWagesCents, periods, "Yearly wages"); // 1c
  // Line 2 left blank (or no DR 0004 at all): the allowance comes from the W-4 filing status.
  const line1d = dr && !dr.line2Blank && dr.annualAllowanceCents !== null
    ? dr.annualAllowanceCents
    : w.allowanceByStatusCents[coloradoStatus(w4)];
  const line1e = Math.max(0, annual - line1d);
  const row = pickRow(rows, line1e);
  // 2d = D + (1e - B) * E, kept exact as (cents * 10,000).
  const line2dTimes10k = BigInt(row.baseCents) * 10000n +
    BigInt(line1e - row.atLeastCents) * BigInt(row.rateBasisPoints);
  const line3a = BigInt(dr ? dr.taxCreditAllowanceCents : 0) * 10000n;
  const line3bTimes10k = line2dTimes10k > line3a ? line2dTimes10k - line3a : 0n;
  const line3d = BigInt(dr ? dr.extraCents : 0);
  // 3e = 3b / periods + 3d, rounded once to roundToCents.
  const scale = 10000n * BigInt(periods);
  const unit = BigInt(w.roundToCents);
  return bigDivRound(line3bTimes10k + line3d * scale, scale * unit) * w.roundToCents;
}
