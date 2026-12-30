// Synthetic data. Whole-paycheck behaviour: deductions, bonus, net pay,
// warnings, table years, Denver tax, overtime helper.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calculatePay,
  splitOvertime,
  supportedYears,
  tablesVersionFor,
} from "../../supabase/functions/_shared/payroll/tax/index.ts";
import { denver, hasWarning, pay, tax, w4 } from "./helpers.ts";

test("pre-tax deduction lowers only the taxes it names; reimbursement is not wages", () => {
  // $1,510 gross, $100 retirement that lowers FIT and CO_SIT only, $25 reimbursement.
  // FIT wages 1,410: 36,660 - 8,600 = 28,060. 1,280 + 12% x 7,260 = 2,151.20; / 26 = 82.74.
  // CO wages 1,410: 36,660 - 5,500 = 31,160. 925 + 6,159 x 4.2% = 1,183.678; / 26 = 45.53 -> $46.
  // Social Security 1,510 x 6.2% = 93.62. Medicare 21.90. FAMLI 6.49.
  // Net = 1,510 - (82.74 + 93.62 + 21.90 + 0 + 46.00 + 6.49) - 100 + 25 = 1,184.25.
  const p = pay(1510_00);
  p.deductions = [{ kind: "RETIREMENT_PRETAX", label: "Synthetic retirement", cents: 100_00, lowers: ["FIT", "CO_SIT"] }];
  p.reimbursementCents = 25_00;
  const r = calculatePay(p);
  assert.deepEqual(tax(r, "FIT"), { code: "FIT", taxableWagesCents: 1410_00, cents: 82_74 });
  assert.deepEqual(tax(r, "CO_SIT"), { code: "CO_SIT", taxableWagesCents: 1410_00, cents: 46_00 });
  assert.equal(tax(r, "SS_EE").taxableWagesCents, 1510_00);
  assert.equal(tax(r, "FUTA").taxableWagesCents, 1510_00);
  assert.equal(r.grossCents, 1510_00);
  assert.equal(r.netCents, 1184_25);
});

test("net pay always equals the contract formula", () => {
  const p = pay(2345_67);
  p.deductions = [
    { kind: "HEALTH_PRETAX", label: "Synthetic health", cents: 123_45, lowers: ["FIT", "SS_EE", "SS_ER", "MED_EE", "MED_ER", "ADDL_MED", "CO_SIT"] },
    { kind: "OTHER_POSTTAX", label: "Synthetic after-tax", cents: 10_00, lowers: [] },
  ];
  p.reimbursementCents = 42_10;
  const r = calculatePay(p);
  const taxes = r.employeeTaxes.reduce((s, l) => s + l.cents, 0);
  const deductions = r.deductions.reduce((s, d) => s + d.cents, 0);
  assert.equal(r.netCents, r.grossCents - taxes - deductions + r.reimbursementCents);
});

test("a deduction that names one half of a tax lowers both halves", () => {
  // $200 health, names SS_EE and MED_EE only. Both halves use 1,310.
  // 1,310 x 6.2% = 81.22. 1,310 x 1.45% = 18.995 -> 19.00.
  const p = pay(1510_00);
  p.deductions = [{ kind: "HEALTH_PRETAX", label: "Synthetic health", cents: 200_00, lowers: ["SS_EE", "MED_EE"] }];
  const r = calculatePay(p);
  assert.deepEqual(tax(r, "SS_ER"), { code: "SS_ER", taxableWagesCents: 1310_00, cents: 81_22 });
  assert.deepEqual(tax(r, "MED_ER"), { code: "MED_ER", taxableWagesCents: 1310_00, cents: 19_00 });
  assert.equal(tax(r, "FIT").taxableWagesCents, 1510_00);
});

test("bonus paid with regular wages is taxed as one payment (aggregate method)", () => {
  // 1,510 regular + 500 bonus = 2,010.
  // FIT: 52,260 - 8,600 = 43,660. 1,280 + 12% x 22,860 = 4,023.20; / 26 = 154.74.
  // Social Security 2,010 x 6.2% = 124.62.
  // Colorado: 52,260 - 5,500 = 46,760. 925 + 21,759 x 4.2% = 1,838.878; / 26 = 70.73 -> $71.
  const p = pay(1510_00);
  p.earnings.push({ kind: "BONUS", hours: null, cents: 500_00 });
  const r = calculatePay(p);
  assert.equal(r.grossCents, 2010_00);
  assert.equal(tax(r, "FIT").cents, 154_74);
  assert.equal(tax(r, "SS_EE").cents, 124_62);
  assert.equal(tax(r, "CO_SIT").cents, 71_00);
});

test("zero pay: every line is zero and it is flagged", () => {
  const r = calculatePay(pay(0));
  for (const l of [...r.employeeTaxes, ...r.employerTaxes]) assert.equal(l.cents, 0, l.code);
  assert.equal(r.employeeTaxes.length, 7);
  assert.equal(r.employerTaxes.length, 8);
  assert.equal(r.netCents, 0);
  assert.ok(hasWarning(r, /Net pay is zero/));
  // No earning lines at all behaves the same.
  const empty = pay(0);
  empty.earnings = [];
  assert.equal(calculatePay(empty).netCents, 0);
});

test("deductions larger than pay: warnings, not an error", () => {
  const p = pay(100_00);
  p.deductions = [{ kind: "GARNISHMENT", label: "Synthetic order", cents: 150_00, lowers: [], noPercentageLimit: true }];
  const r = calculatePay(p);
  assert.ok(r.netCents < 0);
  assert.ok(hasWarning(r, /Net pay is below zero/));
  assert.ok(hasWarning(r, /Deductions \(\$150\.00\) are more than gross pay \(\$100\.00\)/));
});

test("statutory exemption: the line is zero and flagged", () => {
  const p = pay(1510_00);
  p.profile.exemptFrom = ["FUTA"];
  const r = calculatePay(p);
  assert.deepEqual(tax(r, "FUTA"), { code: "FUTA", taxableWagesCents: 0, cents: 0 });
  assert.ok(hasWarning(r, /Marked exempt from FUTA/));
});

test("a payday with no tables throws; it never borrows another year", () => {
  assert.throws(() => calculatePay(pay(1000_00, { payday: "2028-01-07" })), /federal tax tables for 2028 are not in the app yet, so payday 2028-01-07 cannot/);
  assert.throws(() => calculatePay(pay(1000_00, { payday: "2026-12-31" })), /federal tax tables for 2026 are not in the app yet, so payday 2026-12-31 cannot/);
  assert.throws(() => tablesVersionFor("2028-01-07"), /tax tables for 2028 are not in the app yet/);
  assert.throws(() => calculatePay(pay(1000_00, { payday: "May 14" })), /Payday must be a real date/);
});

test("tables version and supported years", () => {
  assert.deepEqual(supportedYears(), [2027]);
  assert.equal(tablesVersionFor("2027-12-31"), "US-2027.1/CO-2027.1");
  assert.equal(calculatePay(pay(1000_00)).tablesVersion, "US-2027.1/CO-2027.1");
});

test("bad input is refused with a clear message", () => {
  assert.throws(() => calculatePay(pay(1000.5)), /whole number of cents/);
  assert.throws(() => calculatePay(pay(-5)), /cannot be below zero/);
  const other = pay(1000_00);
  other.profile.staffId = "synthetic-staff-2";
  assert.throws(() => calculatePay(other), /does not belong to this staff member/);
  for (const periods of [1, 27]) {
    const p = pay(1000_00);
    p.employer.payPeriodsPerYear = periods;
    assert.throws(() => calculatePay(p), /Pay periods per year must be one of/);
  }
  const bad = pay(1000_00);
  bad.profile.w4 = w4({ filingStatus: "WIDOW" as never });
  assert.throws(() => calculatePay(bad), /Unknown W-4 filing status/);
});

test("Denver occupational privilege tax: off unless switched on", () => {
  // The lines are always there; switched off they are zero, wages included.
  const base = calculatePay(pay(1510_00));
  assert.deepEqual(tax(base, "DEN_OPT_EE"), { code: "DEN_OPT_EE", taxableWagesCents: 0, cents: 0 });
  assert.deepEqual(tax(base, "DEN_OPT_ER"), { code: "DEN_OPT_ER", taxableWagesCents: 0, cents: 0 });
  // Denver figures given but the employer switch is off: ignored.
  const off = calculatePay(pay(1510_00, {
    denverOpt: { denverEarningsThisPaycheckCents: 900_00, denverEarningsEarlierThisMonthCents: 0, alreadyTakenThisMonth: false },
  }));
  assert.deepEqual(tax(off, "DEN_OPT_EE"), { code: "DEN_OPT_EE", taxableWagesCents: 0, cents: 0 });
  assert.equal(off.netCents, base.netCents);
  assert.equal(off.tablesVersion, "US-2027.1/CO-2027.1");
});

test("Denver occupational privilege tax: $5.75 and $4.00 once a month at $500 of Denver pay", () => {
  // 300 this check + 250 earlier in the month = 550, at least 500: due.
  const due = calculatePay(denver(pay(1510_00), { denverEarningsThisPaycheckCents: 300_00, denverEarningsEarlierThisMonthCents: 250_00, alreadyTakenThisMonth: false }));
  assert.deepEqual(tax(due, "DEN_OPT_EE"), { code: "DEN_OPT_EE", taxableWagesCents: 550_00, cents: 5_75 });
  assert.deepEqual(tax(due, "DEN_OPT_ER"), { code: "DEN_OPT_ER", taxableWagesCents: 550_00, cents: 4_00 });
  assert.equal(due.netCents, calculatePay(pay(1510_00)).netCents - 5_75);
  assert.equal(due.tablesVersion, "US-2027.1/CO-2027.1/DEN-2027.1");
  // 300 + 100 = 400, under 500: nothing.
  const under = calculatePay(denver(pay(1510_00), { denverEarningsThisPaycheckCents: 300_00, denverEarningsEarlierThisMonthCents: 100_00, alreadyTakenThisMonth: false }));
  assert.equal(tax(under, "DEN_OPT_EE").cents, 0);
  assert.equal(tax(under, "DEN_OPT_ER").cents, 0);
  // Already taken this month: nothing more.
  const again = calculatePay(denver(pay(1510_00), { denverEarningsThisPaycheckCents: 900_00, denverEarningsEarlierThisMonthCents: 900_00, alreadyTakenThisMonth: true }));
  assert.equal(tax(again, "DEN_OPT_EE").cents, 0);
});

test("overtime helper: a non-discretionary bonus raises the overtime premium", () => {
  // $20.00 an hour, 45 hours, 5 of them overtime, $90 bonus for the week.
  // Straight time 45 x 20 = 900. Regular rate (900 + 90) / 45 = 22.00.
  // OVERTIME_BASE 5 x 20 = 100.00. Premium 5 x 22.00 x 0.5 = 55.00 (50.00 if the bonus were left out).
  // All 5 overtime hours are over 40 in the week, so the whole premium is the federal one.
  assert.deepEqual(
    splitOvertime({ hourlyRateCents: 2000, totalHoursWorked: 45, overtimeHours: 5, federalOvertimeHours: 5, nondiscretionaryBonusCents: 90_00 }),
    { regularRateCents: 2200, overtimeBaseCents: 100_00, overtimePremiumCents: 55_00, overtimePremiumFlsaCents: 55_00, overtimePremiumCoCents: 0, premiumWithoutBonusCents: 50_00 },
  );
  // Same week, but 2 of the 5 overtime hours are Colorado-only (a day over 12 hours):
  // federal 3 x 11.00 = 33.00, Colorado-only the other 22.00.
  const mixed = splitOvertime({ hourlyRateCents: 2000, totalHoursWorked: 45, overtimeHours: 5, federalOvertimeHours: 3, nondiscretionaryBonusCents: 90_00 });
  assert.deepEqual([mixed.overtimePremiumCents, mixed.overtimePremiumFlsaCents, mixed.overtimePremiumCoCents], [55_00, 33_00, 22_00]);
  // A 38-hour week with one 14-hour day: 2 overtime hours, none of them federal.
  // $20.00 an hour, no bonus: premium 2 x 10.00 = 20.00, all Colorado-only.
  const coOnly = splitOvertime({ hourlyRateCents: 2000, totalHoursWorked: 38, overtimeHours: 2, federalOvertimeHours: 0, nondiscretionaryBonusCents: 0 });
  assert.deepEqual([coOnly.overtimePremiumCents, coOnly.overtimePremiumFlsaCents, coOnly.overtimePremiumCoCents], [20_00, 0, 20_00]);
  assert.throws(
    () => splitOvertime({ hourlyRateCents: 2000, totalHoursWorked: 45, overtimeHours: 5, federalOvertimeHours: 6, nondiscretionaryBonusCents: 0 }),
    /Federal overtime hours cannot be more/,
  );
  // No bonus, part hours: $19.05, 42.5 hours, 2.5 overtime.
  // Base 2.5 x 19.05 = 47.625 -> 47.63. Premium 2.5 x 9.525 = 23.8125 -> 23.81.
  assert.deepEqual(
    splitOvertime({ hourlyRateCents: 1905, totalHoursWorked: 42.5, overtimeHours: 2.5, federalOvertimeHours: 2.5, nondiscretionaryBonusCents: 0 }),
    { regularRateCents: 1905, overtimeBaseCents: 47_63, overtimePremiumCents: 23_81, overtimePremiumFlsaCents: 23_81, overtimePremiumCoCents: 0, premiumWithoutBonusCents: 23_81 },
  );
  assert.throws(
    () => splitOvertime({ hourlyRateCents: 2000, totalHoursWorked: 4, overtimeHours: 5, federalOvertimeHours: 0, nondiscretionaryBonusCents: 0 }),
    /cannot be more than total hours/,
  );
});

test("a garnishment is held to the order's own share of disposable earnings", () => {
  const order = (cents: number, limit?: number | null) => ({ kind: "GARNISHMENT" as const, label: "Synthetic order", cents, lowers: [], ...(limit === undefined ? {} : { maxDisposableBasisPoints: limit }) });
  const voluntary = { kind: "OTHER_POSTTAX" as const, label: "Synthetic plan", cents: 100_00, lowers: [] };
  const run = (deductions: PayInput["deductions"]) => calculatePay({ ...pay(1000_00), deductions });
  const plain = run([]);
  const disposable = plain.netCents; // pay left after required taxes; the voluntary plan does not lower it
  const quarter = Math.floor(disposable / 4);
  const capped = run([voluntary, order(500_00, 2500)]);
  assert.deepEqual(capped.deductions.map((d) => d.cents), [100_00, quarter]);
  assert.equal(capped.netCents, disposable - 100_00 - quarter);
  assert.ok(capped.warnings.some((w) => /was lowered from/.test(w)));
  assert.ok(!("maxDisposableBasisPoints" in capped.deductions[1]), "the limit is not kept on the paystub");
  // Under the limit nothing changes.
  assert.equal(run([order(50_00, 2500)]).deductions[0].cents, 50_00);
  // No stored answer: refused. Only a stored "the order states none" takes the full amount.
  for (const unanswered of [order(500_00), order(500_00, null), { ...order(500_00), noPercentageLimit: false }]) {
    assert.throws(() => run([unanswered]), /no percentage limit on file/);
  }
  const open = run([{ ...order(500_00), noPercentageLimit: true }]);
  assert.equal(open.deductions[0].cents, 500_00);
  assert.ok(!("noPercentageLimit" in open.deductions[0]), "the answer is not kept on the paystub");
  assert.throws(() => run([{ ...order(500_00, 2500), noPercentageLimit: true }]), /keep one/);
  // A second order gets only what its own limit leaves after the first.
  assert.deepEqual(run([order(900_00, 5000), order(100_00, 2500)]).deductions.map((d) => d.cents), [Math.floor(disposable / 2), 0]);
  assert.throws(() => run([order(1_00, 0)]), /limit .* is not valid/);
});
