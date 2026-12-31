// Regular rate of pay for one workweek, so a non-discretionary bonus is
// counted in overtime. Rule: regular rate = all pay for the week (other than
// the overtime premium) divided by all hours worked; the premium is half the
// regular rate for each overtime hour.
// Sources: 29 CFR 778.109 and 778.110
// (https://www.ecfr.gov/current/title-29/part-778/subpart-B), and Colorado
// COMPS Order rule 4.1.1 (time and one-half of the regular rate).
// This helper covers one hourly rate for the week. It does not decide which
// hours are overtime: the caller says how many overtime hours there are and
// how many of them the federal Fair Labor Standards Act requires (hours over
// 40 in the workweek). The rest are overtime only Colorado requires (for
// example hours over 12 in a day in a week of 40 hours or fewer). The two
// premiums are kept apart because Form W-2 box 12 code TT counts only the
// federal one.

import type { Cents } from "../contract.ts";
import { assertWhole, bigDivRound } from "./money.ts";

export interface OvertimeSplitInput {
  /** Base hourly rate in cents. Up to two decimals of a cent are kept. */
  hourlyRateCents: number;
  /** All hours worked in the workweek, overtime included. */
  totalHoursWorked: number;
  overtimeHours: number;
  /**
   * The part of `overtimeHours` that federal law requires to be paid as
   * overtime: hours worked over 40 in the workweek. Never more than
   * `overtimeHours`. Has no default; the caller must work it out.
   */
  federalOvertimeHours: number;
  /** Non-discretionary bonus earned for this workweek. 0 if none. */
  nondiscretionaryBonusCents: Cents;
}

export interface OvertimeSplit {
  /** Regular rate of pay in cents per hour, to four decimals. */
  regularRateCents: number;
  /** OVERTIME_BASE: overtime hours at the base hourly rate. */
  overtimeBaseCents: Cents;
  /** Both premiums together: half the regular rate for each overtime hour. */
  overtimePremiumCents: Cents;
  /** OVERTIME_PREMIUM_FLSA: the premium for the federal overtime hours. */
  overtimePremiumFlsaCents: Cents;
  /** OVERTIME_PREMIUM_CO: the rest. The two always add up to `overtimePremiumCents`. */
  overtimePremiumCoCents: Cents;
  /** What the premium would be if the bonus were left out. */
  premiumWithoutBonusCents: Cents;
}

/**
 * Rounding: hours are read to the thousandth. Each money result is rounded
 * to the nearest cent, half up. The whole premium is rounded once; the
 * federal part is rounded the same way and the Colorado-only part is what is
 * left, so the two add up exactly. The bonus itself is paid on its own BONUS
 * line; it is not part of any overtime amount.
 */
export function splitOvertime(input: OvertimeSplitInput): OvertimeSplit {
  const { hourlyRateCents, totalHoursWorked, overtimeHours, federalOvertimeHours, nondiscretionaryBonusCents } = input;
  for (const [name, v] of [["hourlyRateCents", hourlyRateCents], ["totalHoursWorked", totalHoursWorked], ["overtimeHours", overtimeHours], ["federalOvertimeHours", federalOvertimeHours]] as const) {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(`${name} must be zero or more.`);
  }
  assertWhole(nondiscretionaryBonusCents, "nondiscretionaryBonusCents");
  if (nondiscretionaryBonusCents < 0) throw new Error("nondiscretionaryBonusCents must be zero or more.");
  if (overtimeHours > totalHoursWorked) throw new Error("Overtime hours cannot be more than total hours worked.");
  if (federalOvertimeHours > overtimeHours) throw new Error("Federal overtime hours cannot be more than the overtime hours.");

  const rate = BigInt(Math.round(hourlyRateCents * 100)); // hundredths of a cent
  const total = BigInt(Math.round(totalHoursWorked * 1000)); // thousandths of an hour
  const ot = BigInt(Math.round(overtimeHours * 1000));
  const fedOt = BigInt(Math.round(federalOvertimeHours * 1000));
  if (total === 0n) {
    return { regularRateCents: hourlyRateCents, overtimeBaseCents: 0, overtimePremiumCents: 0, overtimePremiumFlsaCents: 0, overtimePremiumCoCents: 0, premiumWithoutBonusCents: 0 };
  }
  // Straight-time pay plus bonus, in (cents * 100,000).
  const weekPay = rate * total + BigInt(nondiscretionaryBonusCents) * 100000n;
  const overtimePremiumCents = bigDivRound(weekPay * ot, 2n * total * 100000n);
  const overtimePremiumFlsaCents = bigDivRound(weekPay * fedOt, 2n * total * 100000n);
  return {
    regularRateCents: bigDivRound(weekPay * 10000n, total * 100n) / 10000,
    overtimeBaseCents: bigDivRound(rate * ot, 100000n),
    overtimePremiumCents,
    overtimePremiumFlsaCents,
    overtimePremiumCoCents: overtimePremiumCents - overtimePremiumFlsaCents,
    premiumWithoutBonusCents: bigDivRound(rate * ot, 200000n),
  };
}
