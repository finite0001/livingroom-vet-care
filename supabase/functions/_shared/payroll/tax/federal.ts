// Federal income tax withholding: Publication 15-T Worksheet 1A, percentage
// method for automated payroll systems. Line numbers in comments are the
// worksheet's own.

import type { FilingStatus, W4Current, W4Legacy } from "../contract.ts";
import type { BracketRow, FederalTables } from "./tables/types.ts";
import { assertWhole, bigDivRound, isRealDate, mulDivRound, safeMul, safeSum } from "./money.ts";

const STATUSES: FilingStatus[] = ["SINGLE_OR_MFS", "MARRIED_JOINT", "HEAD_OF_HOUSEHOLD"];

/** The last row whose "at least" amount is not above the wage. */
export function pickRow(rows: BracketRow[], annualCents: number): BracketRow {
  let row = rows[0];
  for (const r of rows) if (r.atLeastCents <= annualCents) row = r;
  return row;
}

export function validateW4(w4: W4Current | W4Legacy): void {
  if (!w4 || typeof w4 !== "object") throw new Error("W-4 is missing.");
  if (typeof w4.exempt !== "boolean") throw new Error("W-4 exempt must be true or false.");
  if (!isRealDate(w4.signedOn)) throw new Error("W-4 signedOn must be the date the form was signed or received, like 2027-01-04.");
  if (w4.version === "2020_OR_LATER") {
    if (!STATUSES.includes(w4.filingStatus)) throw new Error(`Unknown W-4 filing status: ${String(w4.filingStatus)}`);
    if (typeof w4.step2Checkbox !== "boolean") throw new Error("W-4 Step 2 checkbox must be true or false.");
    for (const k of ["step3CreditsCents", "step4aOtherIncomeCents", "step4bDeductionsCents", "step4cExtraCents"] as const) {
      assertWhole(w4[k], `W-4 ${k}`);
      if (w4[k] < 0) throw new Error(`W-4 ${k} cannot be below zero.`);
    }
  } else if (w4.version === "2019_OR_EARLIER") {
    if (w4.maritalStatus !== "SINGLE" && w4.maritalStatus !== "MARRIED") {
      throw new Error(`Unknown W-4 marital status: ${String(w4.maritalStatus)}`);
    }
    if (!Number.isSafeInteger(w4.allowances) || w4.allowances < 0) {
      throw new Error("W-4 allowances must be a whole number, zero or more.");
    }
    assertWhole(w4.extraCents, "W-4 extraCents");
    if (w4.extraCents < 0) throw new Error("W-4 extraCents cannot be below zero.");
  } else {
    throw new Error(`Unknown W-4 version: ${String((w4 as { version?: unknown }).version)}`);
  }
}

/**
 * Federal income tax to withhold for one pay period, in cents.
 * Does not look at `exempt`; the caller handles that.
 *
 * Rounding: annual figures (lines 1c to 2g) are exact. Line 2h and line 3b
 * are each rounded to the nearest cent, half up. Publication 15-T
 * ("Rounding", https://www.irs.gov/pub/irs-pdf/p15t.pdf) lets an employer
 * round the tax to the nearest dollar but does not require it, and sets no
 * other rule for cents; this engine keeps cents and uses the same rule on
 * every paycheck. Rounded to dollars, the result matches the IRS wage
 * bracket tables except at exact half-dollar ties.
 */
export function federalIncomeTaxCents(
  taxableWagesCents: number,
  periods: number,
  w4: W4Current | W4Legacy,
  t: FederalTables,
): number {
  const p = federalIncomeTaxParts(taxableWagesCents, periods, w4, t);
  return p.beforeExtraCents + p.extraCents;
}

/** The same figure split in two: worksheet line 3c, and the extra amount on line 4a. */
export function federalIncomeTaxParts(
  taxableWagesCents: number,
  periods: number,
  w4: W4Current | W4Legacy,
  t: FederalTables,
): { beforeExtraCents: number; extraCents: number } {
  const fit = t.incomeTax;
  const annual = safeMul(taxableWagesCents, periods, "Yearly wages"); // 1c
  let adjusted: number; // 1i or 1l
  let rows: BracketRow[];
  let creditsCents = 0; // 3a
  let extraCents: number; // 4a

  if (w4.version === "2020_OR_LATER") {
    const line1g = w4.step2Checkbox
      ? 0
      : w4.filingStatus === "MARRIED_JOINT"
      ? fit.line1gMarriedJointCents
      : fit.line1gOtherCents;
    const line1e = safeSum([annual, w4.step4aOtherIncomeCents], "Yearly wages"); // 1c + 1d
    const line1h = safeSum([w4.step4bDeductionsCents, line1g], "W-4 deductions"); // 1f + 1g
    adjusted = Math.max(0, line1e - line1h);
    rows = (w4.step2Checkbox ? fit.step2Checkbox : fit.standard)[w4.filingStatus];
    creditsCents = w4.step3CreditsCents;
    extraCents = w4.step4cExtraCents;
  } else {
    adjusted = Math.max(0, annual - safeMul(w4.allowances, fit.legacyAllowanceCents, "W-4 allowances")); // 1j to 1l
    // Never the head of household table for an old W-4.
    rows = fit.standard[w4.maritalStatus === "MARRIED" ? "MARRIED_JOINT" : "SINGLE_OR_MFS"];
    extraCents = w4.extraCents;
  }

  const row = pickRow(rows, adjusted); // 2b to 2d
  // 2g = base + (adjusted - at least) * rate, kept exact as (cents * 10,000).
  const line2gTimes10k = BigInt(row.baseCents) * 10000n +
    BigInt(adjusted - row.atLeastCents) * BigInt(row.rateBasisPoints);
  const line2h = bigDivRound(line2gTimes10k, 10000n * BigInt(periods));
  const line3b = mulDivRound(creditsCents, 1, periods);
  const line3c = Math.max(0, line2h - line3b);
  return { beforeExtraCents: line3c, extraCents }; // 4b is their sum
}
