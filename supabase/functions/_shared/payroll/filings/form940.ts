// Form 940 figures for one year, from approved paystubs. One state (Colorado).

import type { Cents, Paystub } from "../contract.ts";
import { quarterOf } from "../schedule/dates.ts";
import {
  byStaff, check, deductionsLowering, inYear, money, mulRate, sumGross, sumTax, sumWages,
} from "./stubMath.ts";
import type { Check } from "./stubMath.ts";
import { form940RulesFor } from "./tables.ts";

export interface Form940Input {
  stubs: Paystub[];
  year: number;
  /** FUTA tax deposited for the year, as confirmed by the caller. */
  depositsCents: Cents;
  /** Were the FUTA wages also subject to Colorado unemployment premiums? */
  stateUnemploymentCoverage: "ALL" | "SOME" | "NONE";
  /** Were all Colorado unemployment premiums paid by the Form 940 due date? */
  stateUnemploymentPaidOnTime: boolean;
  /**
   * Colorado's credit reduction rate for the year, in basis points (0 when the
   * state is not on the list). Leave out to use the table value, if published.
   */
  creditReductionBasisPoints?: number;
}

export interface Form940 {
  form: "940";
  year: number;
  layoutRevision: string;
  line1aState: string;
  line3TotalPaymentsCents: Cents;
  line4ExemptPaymentsCents: Cents;
  line5OverWageBaseCents: Cents;
  line6SubtotalCents: Cents;
  line7TaxableFutaWagesCents: Cents;
  line8FutaTaxBeforeAdjustmentsCents: Cents;
  line9AllWagesExcludedFromStateCents: Cents;
  /** Null when the worksheet in the instructions is needed; this code does not do the worksheet. */
  line10SomeWagesExcludedOrLateCents: Cents | null;
  line11CreditReductionCents: Cents | null;
  line12TotalFutaTaxCents: Cents;
  line13DepositsCents: Cents;
  line14BalanceDueCents: Cents;
  line15OverpaymentCents: Cents;
  /** Part 5. Null when line 12 is not over the deposit amount. */
  line16aQuarter1Cents: Cents | null;
  line16bQuarter2Cents: Cents | null;
  line16cQuarter3Cents: Cents | null;
  line16dQuarter4Cents: Cents | null;
  line17TotalCents: Cents | null;
  checks: Check[];
  notes: string[];
}

export function form940(input: Form940Input): Form940 {
  const { year } = input;
  const rules = form940RulesFor(year);
  const stubs = inYear(input.stubs, year);
  const notes: string[] = [];
  const checks: Check[] = [];
  if (!rules.layoutConfirmedForYear) {
    notes.push(`Line numbers follow ${rules.layoutRevision}. Check them against the ${year} form before filing.`);
  }

  const line3 = sumGross(stubs);
  const line4 = stubs.reduce((s, stub) => s + deductionsLowering(stub, "FUTA"), 0);
  const line7 = sumWages(stubs, "FUTA");
  const line5 = line3 - line4 - line7;
  const line6 = line4 + line5;
  const line8 = mulRate(line7, rules.netRatePerThousand, 1000);

  const line9 = input.stateUnemploymentCoverage === "NONE" ? mulRate(line7, rules.stateCreditPerThousand, 1000) : 0;
  const worksheetNeeded = input.stateUnemploymentCoverage === "SOME" ||
    (input.stateUnemploymentCoverage === "ALL" && !input.stateUnemploymentPaidOnTime);
  const line10 = worksheetNeeded ? null : 0;
  checks.push(check(
    !worksheetNeeded,
    "Line 10 is not needed.",
    "Line 10 needs the worksheet in the Form 940 instructions (some wages were not covered by state unemployment, or state premiums were paid late). It is not worked out here.",
  ));

  const bp = input.creditReductionBasisPoints ?? rules.creditReductionBasisPoints;
  const line11 = bp === null ? null : mulRate(line7, bp, 10_000);
  checks.push(check(
    bp !== null,
    bp === 0 ? `No credit reduction for ${rules.state}.` : `Credit reduction for ${rules.state} applied. Attach Schedule A (Form 940).`,
    `Credit reduction for ${rules.state} is not confirmed. ${rules.creditReductionNote} Enter the rate (0 if none) before filing.`,
  ));

  const line12 = line8 + line9 + (line10 ?? 0) + (line11 ?? 0);
  const line13 = input.depositsCents;
  const balance = line12 - line13;

  checks.push(check(
    line5 >= 0,
    "Payments over the wage base are not negative.",
    `Line 5 works out to ${money(line5)}. Taxable FUTA wages are more than total payments less exempt payments.`,
  ));
  const over = [...byStaff(stubs).entries()]
    .filter(([, list]) => sumWages(list, "FUTA") > rules.wageBaseCents)
    .map(([id]) => id);
  checks.push(check(
    over.length === 0,
    `No employee has more than ${money(rules.wageBaseCents)} of FUTA wages.`,
    `FUTA wages are over ${money(rules.wageBaseCents)} for: ${over.join(", ")}.`,
  ));
  const accrued = sumTax(stubs, "FUTA");
  checks.push(check(
    Math.abs(accrued - line8) <= stubs.length + 1,
    `FUTA tax on the paychecks agrees with line 8 (${money(line8)}).`,
    `FUTA tax on the paychecks (${money(accrued)}) does not agree with line 8 (${money(line8)}).`,
  ));

  let quarters: [Cents, Cents, Cents, Cents] | null = null;
  if (line12 > rules.depositOverCents) {
    const q = [1, 2, 3, 4].map((n) => sumTax(stubs.filter((s) => quarterOf(s.payday) === n), "FUTA"));
    // Rounding differences and any credit reduction belong to the fourth quarter.
    q[3] = line12 - q[0] - q[1] - q[2];
    quarters = [q[0], q[1], q[2], q[3]];
    checks.push(check(q[3] >= 0, "Quarterly liabilities add up to line 12.", "Quarterly FUTA liabilities are more than line 12. Check the paychecks."));
  } else {
    notes.push(`Line 12 is ${money(rules.depositOverCents)} or less, so Part 5 is left blank.`);
  }
  if (balance > rules.depositOverCents) {
    notes.push(`The balance due is over ${money(rules.depositOverCents)}. It must be deposited, not paid with the return.`);
  } else if (balance > 0) {
    notes.push(`The balance due is ${money(rules.depositOverCents)} or less. It may be paid with the return.`);
  }
  checks.push(check(
    balance >= 0,
    balance === 0 ? "Deposits equal the tax for the year." : `Balance due: ${money(balance)}.`,
    `Deposits (${money(line13)}) are ${money(-balance)} more than the tax (${money(line12)}). Check for a double payment.`,
  ));

  return {
    form: "940", year, layoutRevision: rules.layoutRevision,
    line1aState: rules.state,
    line3TotalPaymentsCents: line3,
    line4ExemptPaymentsCents: line4,
    line5OverWageBaseCents: line5,
    line6SubtotalCents: line6,
    line7TaxableFutaWagesCents: line7,
    line8FutaTaxBeforeAdjustmentsCents: line8,
    line9AllWagesExcludedFromStateCents: line9,
    line10SomeWagesExcludedOrLateCents: line10,
    line11CreditReductionCents: line11,
    line12TotalFutaTaxCents: line12,
    line13DepositsCents: line13,
    line14BalanceDueCents: Math.max(0, balance),
    line15OverpaymentCents: Math.max(0, -balance),
    line16aQuarter1Cents: quarters ? quarters[0] : null,
    line16bQuarter2Cents: quarters ? quarters[1] : null,
    line16cQuarter3Cents: quarters ? quarters[2] : null,
    line16dQuarter4Cents: quarters ? quarters[3] : null,
    line17TotalCents: quarters ? line12 : null,
    checks, notes,
  };
}
