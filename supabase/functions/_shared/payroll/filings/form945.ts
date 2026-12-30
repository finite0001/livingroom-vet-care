// Form 945 figures for one year: backup withholding taken from contractors.
// Lines follow the Instructions for Form 945 (2026), https://www.irs.gov/instructions/i945.
// Withholding on pensions or gambling winnings is not handled here.

import type { Cents, ContractorPayment, FederalDepositSchedule, IsoDate } from "../contract.ts";
import { monthOf, yearOf } from "../schedule/dates.ts";
import { nextDayRule } from "../schedule/deposits.ts";
import { depositRulesFor } from "../schedule/rules.ts";
import { check, money, unsentCheck } from "./stubMath.ts";
import type { Check } from "./stubMath.ts";
import { form945RulesFor } from "./tables.ts";

export interface Form945Input {
  /** The payday (`paidOn`) decides the year and the day. `sentOn` null: approved but not sent, so it is left out and fails a check. Left out: not known, and counted. */
  payments: (Pick<ContractorPayment, "contractorId" | "paidOn" | "backupWithholdingCents"> & { sentOn?: IsoDate | null })[];
  year: number;
  /** Form 945 tax deposited for the year. */
  depositsCents: Cents;
  /** The year's own Form 945 schedule at its start. Null when its lookback amount was not entered. */
  schedule: FederalDepositSchedule | null;
}

export interface Form945 {
  form: "945";
  year: number;
  layoutRevision: string;
  /** Line 1: withholding on pensions, military retirement and gambling winnings. Always zero here. */
  line1OtherWithheldCents: Cents;
  line2BackupWithholdingCents: Cents;
  line3TotalTaxCents: Cents;
  line4DepositsCents: Cents;
  line5BalanceDueCents: Cents;
  line6OverpaymentCents: Cents;
  /** Lines 7a to 7l, January to December. Null when the form leaves them blank. */
  line7MonthlyCents: Cents[] | null;
  /** Form 945-A, the tax by day. Null when it is not needed. */
  form945A: { paidOn: IsoDate; cents: Cents }[] | null;
  checks: Check[];
  notes: string[];
}

export function form945(input: Form945Input): Form945 {
  const { year } = input;
  const rules = form945RulesFor(year);
  const mine = input.payments.filter((p) => yearOf(p.paidOn) === year && p.backupWithholdingCents !== 0);
  const days = new Map<IsoDate, Cents>();
  for (const p of mine) {
    if (!Number.isInteger(p.backupWithholdingCents) || p.backupWithholdingCents < 0) throw new Error(`The tax held back on ${p.paidOn} must be whole cents, zero or more.`);
    if (p.sentOn !== null) days.set(p.paidOn, (days.get(p.paidOn) ?? 0) + p.backupWithholdingCents);
  }
  const daily = [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([paidOn, cents]) => ({ paidOn, cents }));
  const line3 = daily.reduce((t, d) => t + d.cents, 0);
  const balance = line3 - input.depositsCents;
  const small = line3 < rules.smallYearUnderCents;

  const rule = nextDayRule(input.schedule ?? "MONTHLY");
  const trigger = depositRulesFor(year).federal.nextDayTriggerCents;
  for (const d of daily) rule.reached(d.paidOn, d.cents, trigger);
  // Line 7 is for a monthly depositor all year; anyone else fills in Form 945-A.
  const known = small || input.schedule !== null;
  const monthly = !small && known && rule.schedule() === "MONTHLY";
  const byDay = !small && known && !monthly;

  const notes: string[] = [];
  if (!rules.layoutConfirmedForYear) notes.push(`Line numbers follow ${rules.layoutRevision}. Check them against the ${year} form before filing.`);
  if (small) notes.push(`Line 3 is under ${money(rules.smallYearUnderCents)}, so line 7 and Form 945-A are left blank.`);
  if (byDay) notes.push("Attach Form 945-A with the daily amounts and leave line 7 blank.");
  if (balance > 0) {
    notes.push(small ? "The balance may be paid with the return, if it is filed on time." : "The balance should have been deposited. Deposit it now; do not send it with the return.");
  }

  return {
    form: "945", year, layoutRevision: rules.layoutRevision,
    line1OtherWithheldCents: 0,
    line2BackupWithholdingCents: line3,
    line3TotalTaxCents: line3,
    line4DepositsCents: input.depositsCents,
    line5BalanceDueCents: Math.max(0, balance),
    line6OverpaymentCents: Math.max(0, -balance),
    line7MonthlyCents: monthly ? Array.from({ length: 12 }, (_, i) => daily.filter((d) => monthOf(d.paidOn) === i + 1).reduce((t, d) => t + d.cents, 0)) : null,
    form945A: byDay ? daily : null,
    checks: [
      unsentCheck(mine.filter((p) => p.sentOn === null).map((p) => ({ who: p.contractorId, payday: p.paidOn })), false),
      check(
        known,
        "The payment schedule for this tax is known.",
        `The Form 945 payment schedule for ${year} is not known, so line 7 and Form 945-A cannot be filled in. Enter the total tax from the ${depositRulesFor(year).form945.lookbackYear} Form 945, or zero if none was filed.`,
      ),
      check(
        balance === 0 || (small && balance > 0),
        balance === 0 ? `Deposits equal the tax for the year (${money(line3)}).` : `Deposits are ${money(balance)} short of the tax. Under the ${money(rules.smallYearUnderCents)} rule this may be paid with the return.`,
        balance > 0
          ? `Deposits (${money(input.depositsCents)}) are ${money(balance)} less than the tax (${money(line3)}). Find the missing deposit before filing.`
          : `Deposits (${money(input.depositsCents)}) are ${money(-balance)} more than the tax (${money(line3)}). Check for a double payment.`,
      ),
    ],
    notes,
  };
}
