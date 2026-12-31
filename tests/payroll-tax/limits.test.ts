// Synthetic data. Limits on withholding, yearly maximum true-up, Colorado
// unemployment rate periods, Denver tax split, validation, reversals.
import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import type { CoSuiRates, PayInput } from "../../supabase/functions/_shared/payroll/contract.ts";
import { denver, dr, hasWarning, pay, sui, tax, w4 } from "./helpers.ts";

test("zero wages: extra withholding is not taken and net pay stays at zero", () => {
  const p = pay(0);
  p.profile.w4 = w4({ step4cExtraCents: 25_00 });
  p.profile.dr0004 = dr({ annualAllowanceCents: 5500_00, extraCents: 50_00 });
  const r = calculatePay(p);
  assert.equal(tax(r, "FIT").cents, 0);
  assert.equal(tax(r, "CO_SIT").cents, 0);
  assert.equal(r.netCents, 0);
  assert.ok(hasWarning(r, /W-4 extra withholding of \$25\.00 could not be taken in full\. \$0\.00 was taken/));
  assert.ok(hasWarning(r, /DR 0004 extra withholding of \$50\.00 could not be taken in full\. \$0\.00 was taken/));
});

test("small wages: amounts are cut back in the stated order", () => {
  // $30.00 biweekly, W-4 extra 25.00, DR 0004 extra 50.00.
  // 1. Social Security 30 x 6.2% = 1.86. Medicare 30 x 1.45% = 0.435 -> 0.44.
  // 2. FAMLI 30 x 0.43% = 0.129 -> 0.13.
  // 3, 4. Income tax figured from the forms: 0 (780 a year is under every zero band).
  // Left: 30.00 - 1.86 - 0.44 - 0.13 = 27.57.
  // 6. W-4 extra 25.00 fits: 2.57 left.
  // 7. DR 0004 extra 50.00: only 2.57 left, and Colorado is whole dollars -> 2.00.
  // Net = 0.57.
  const p = pay(30_00);
  p.profile.w4 = w4({ step4cExtraCents: 25_00 });
  p.profile.dr0004 = dr({ annualAllowanceCents: 5500_00, extraCents: 50_00 });
  const r = calculatePay(p);
  assert.equal(tax(r, "SS_EE").cents, 1_86);
  assert.equal(tax(r, "MED_EE").cents, 44);
  assert.equal(tax(r, "CO_FAMLI_EE").cents, 13);
  assert.equal(tax(r, "FIT").cents, 25_00);
  assert.equal(tax(r, "CO_SIT").cents, 2_00);
  assert.equal(r.netCents, 57);
  assert.ok(!hasWarning(r, /W-4 extra withholding/));
  assert.ok(hasWarning(r, /DR 0004 extra withholding of \$50\.00 could not be taken in full\. \$2\.00 was taken/));
});

test("extra withholding that fits is taken in full", () => {
  // $1,510 biweekly: 94.74 + 25.00 = 119.74. Colorado 49.73 + 50 = 99.73 -> $100.
  const p = pay(1510_00);
  p.profile.w4 = w4({ step4cExtraCents: 25_00 });
  p.profile.dr0004 = dr({ annualAllowanceCents: 5500_00, extraCents: 50_00 });
  const r = calculatePay(p);
  assert.equal(tax(r, "FIT").cents, 119_74);
  assert.equal(tax(r, "CO_SIT").cents, 100_00);
  assert.ok(!hasWarning(r, /could not be taken/));
});

test("Social Security yearly maximum: the cap-crossing check lands the year exactly on it", () => {
  // Maximum for each half: 192,300 x 6.2% = 11,922.60.
  // Wages so far 190,000 (6.2% = 11,780.00). This check 5,000: 2,300 is under the base. Plain figure 142.60.
  const p = pay(5000_00);
  p.yearToDate.socialSecurityWagesCents = 190_000_00;
  // Employee half has drifted one cent high: 11,922.60 - 11,780.01 = 142.59.
  // Employer half has drifted two cents low: 11,922.60 - 11,779.98 = 142.62.
  p.yearToDate.taxCents = { SS_EE: 11_780_01, SS_ER: 11_779_98 };
  const r = calculatePay(p);
  assert.equal(tax(r, "SS_EE").cents, 142_59);
  assert.equal(tax(r, "SS_ER").cents, 142_62);
  assert.equal(11_780_01 + tax(r, "SS_EE").cents, 11_922_60);
  assert.equal(11_779_98 + tax(r, "SS_ER").cents, 11_922_60);
  // Without the year-to-date tax, the plain figure is used, and that is flagged.
  p.yearToDate.taxCents = {};
  const plain = calculatePay(p);
  assert.equal(tax(plain, "SS_EE").cents, 142_60);
  assert.ok(hasWarning(plain, /Year-to-date tax was not given for SS_EE, SS_ER/));
  // The running total is kept on every check, not only the cap-crossing one.
  // No wages so far but 0.07 of tax on file: 5,000 x 6.2% = 310.00, less 0.07 = 309.93.
  const early = pay(5000_00);
  early.yearToDate.taxCents = { SS_EE: 7 };
  assert.equal(tax(calculatePay(early), "SS_EE").cents, 309_93);
});

test("FUTA yearly maximum is trued up the same way", () => {
  // Maximum 7,000 x 0.6% = 42.00. Wages so far 6,500 (39.00), tax so far 39.01. 42.00 - 39.01 = 2.99.
  const p = pay(1510_00);
  p.yearToDate.futaWagesCents = 6500_00;
  p.yearToDate.taxCents = { FUTA: 39_01 };
  assert.equal(tax(calculatePay(p), "FUTA").cents, 2_99);
});

test("a year-to-date tax that does not fit the wages is not trued up, and is flagged", () => {
  const p = pay(5000_00);
  p.yearToDate.socialSecurityWagesCents = 190_000_00;
  p.yearToDate.taxCents = { SS_EE: 11_000_00 };
  const r = calculatePay(p);
  assert.equal(tax(r, "SS_EE").cents, 142_60);
  assert.ok(hasWarning(r, /Social Security \(employee\) withheld so far this year does not match/));
});

function withRates(p: PayInput, rates: CoSuiRates): PayInput {
  p.employer.coSuiRates = rates;
  return p;
}

test("Colorado unemployment: itemised rates in millionths; there is no combined rate", () => {
  // Synthetic rates: base 1.525%, support 0.17%, solvency 0%. 1,000 x 1.525% = 15.25; x 0.17% = 1.70. Total 16.95.
  const y = "2027-01-01";
  const rates: CoSuiRates = { base: { ratePerMillion: 15250, effectiveFrom: y }, support: { ratePerMillion: 1700, effectiveFrom: y }, solvency: { ratePerMillion: 0, effectiveFrom: y } };
  const r = calculatePay(withRates(pay(1000_00), rates));
  assert.equal(sui(r), 16_95);
  assert.deepEqual(["CO_SUI_BASE", "CO_SUI_SUPPORT", "CO_SUI_SOLVENCY"].map((c) => tax(r, c).cents), [15_25, 1_70, 0]);
  // No rates: refused.
  const none = pay(1000_00);
  (none.employer as { coSuiRates?: CoSuiRates }).coSuiRates = undefined;
  assert.throws(() => calculatePay(none), /unemployment rate is missing/);
});

test("Colorado unemployment: each rate's period must cover the payday", () => {
  const good = { ratePerMillion: 1700, effectiveFrom: "2027-01-01" };
  const zero = { ratePerMillion: 0, effectiveFrom: "2027-01-01" };
  // Last year's rate with no end date covers last year only.
  assert.throws(
    () => calculatePay(withRates(pay(1000_00), { base: { ratePerMillion: 15300, effectiveFrom: "2026-01-01" }, support: good, solvency: zero })),
    /covers 2026-01-01 to 2026-12-31, not payday 2027-05-14/,
  );
  // An end date before the payday.
  assert.throws(
    () => calculatePay(withRates(pay(1000_00), { base: { ratePerMillion: 15300, effectiveFrom: "2027-01-01", effectiveTo: "2027-03-31" }, support: good, solvency: zero })),
    /covers 2027-01-01 to 2027-03-31/,
  );
  // A period stated to run across years is accepted.
  const r = calculatePay(withRates(pay(1000_00), { base: { ratePerMillion: 15300, effectiveFrom: "2026-07-01", effectiveTo: "2027-06-30" }, support: good, solvency: zero }));
  assert.equal(sui(r), 17_00);
  // Dates that do not exist.
  assert.throws(
    () => calculatePay(withRates(pay(1000_00), { base: { ratePerMillion: 15300, effectiveFrom: "2027-02-30" }, support: good, solvency: zero })),
    /real start date/,
  );
});

test("Denver: another employer withholds the employee tax (form TD269), employer amount still due", () => {
  const den = { denverEarningsThisPaycheckCents: 600_00, denverEarningsEarlierThisMonthCents: 0, alreadyTakenThisMonth: false };
  const r = calculatePay(denver(pay(1510_00), { ...den, employeeCoveredByOtherEmployer: true, employerAlreadyPaidThisMonth: false }));
  assert.equal(tax(r, "DEN_OPT_EE").cents, 0);
  assert.equal(tax(r, "DEN_OPT_ER").cents, 4_00);
  assert.equal(r.netCents, calculatePay(pay(1510_00)).netCents);
  // Employer amount already recorded this month: nothing more.
  const again = calculatePay(denver(pay(1510_00), { ...den, employeeCoveredByOtherEmployer: true, employerAlreadyPaidThisMonth: true }));
  assert.equal(tax(again, "DEN_OPT_ER").cents, 0);
  // The employer side must be stated when the employee side is covered elsewhere.
  assert.throws(() => calculatePay(denver(pay(1510_00), { ...den, employeeCoveredByOtherEmployer: true })), /employer amount was already recorded/);
  // Employee already taken, employer not yet: the two are separate.
  const split = calculatePay(denver(pay(1510_00), { ...den, alreadyTakenThisMonth: true, employerAlreadyPaidThisMonth: false }));
  assert.equal(tax(split, "DEN_OPT_EE").cents, 0);
  assert.equal(tax(split, "DEN_OPT_ER").cents, 4_00);
  // Switched on for the employer but no Denver figures for the paycheck: refused, never assumed.
  const noFigures = pay(1510_00);
  noFigures.employer.denverOptEnabled = true;
  assert.throws(() => calculatePay(noFigures), /Denver pay figures for this paycheck were not given/);
});

test("employeeTaxes holds every employee-side line, and net pay reconciles with Denver on", () => {
  const p = pay(1510_00);
  p.deductions = [{ kind: "OTHER_POSTTAX", label: "Synthetic after-tax", cents: 10_00, lowers: [] }];
  p.reimbursementCents = 5_00;
  const r = calculatePay(denver(p, { denverEarningsThisPaycheckCents: 600_00, denverEarningsEarlierThisMonthCents: 0, alreadyTakenThisMonth: false }));
  const lines = r.employeeTaxes;
  assert.deepEqual(lines.map((l) => l.code), ["FIT", "SS_EE", "MED_EE", "ADDL_MED", "CO_SIT", "CO_FAMLI_EE", "DEN_OPT_EE"]);
  const withheld = lines.reduce((s, l) => s + l.cents, 0);
  // 94.74 + 93.62 + 21.90 + 0 + 50.00 + 6.49 + 5.75 = 272.50.
  assert.equal(withheld, 272_50);
  assert.equal(r.netCents, r.grossCents - withheld - 10_00 + 5_00);
  assert.deepEqual(r.employerTaxes.map((l) => l.code), ["SS_ER", "MED_ER", "FUTA", "CO_SUI_BASE", "CO_SUI_SUPPORT", "CO_SUI_SOLVENCY", "CO_FAMLI_ER", "DEN_OPT_ER"]);
  // With Denver off the same lines are there, the Denver ones at zero.
  const off = calculatePay(pay(1510_00));
  assert.deepEqual(off.employeeTaxes.map((l) => l.code), lines.map((l) => l.code));
  assert.deepEqual(tax(off, "DEN_OPT_EE"), { code: "DEN_OPT_EE", taxableWagesCents: 0, cents: 0 });
  assert.deepEqual(tax(off, "DEN_OPT_ER"), { code: "DEN_OPT_ER", taxableWagesCents: 0, cents: 0 });
});

test("dates that do not exist are refused", () => {
  assert.throws(() => calculatePay(pay(1000_00, { payday: "2027-02-31" })), /Payday must be a real date/);
  assert.throws(() => calculatePay(pay(1000_00, { payday: "2027-02-29" })), /Payday must be a real date/); // 2027 is not a leap year
  assert.throws(() => calculatePay(pay(1000_00, { periodEnd: "2027-04-31" })), /periodEnd must be a real date/);
  assert.throws(() => calculatePay(pay(1000_00, { periodStart: "2027-05-10", periodEnd: "2027-05-09" })), /starts after it ends/);
});

test("amounts too large to add up exactly are refused", () => {
  const p = pay(0);
  p.earnings = [
    { kind: "REGULAR", hours: null, cents: 9_000_000_000_000_000 },
    { kind: "REGULAR", hours: null, cents: 9_000_000_000_000_000 },
  ];
  assert.throws(() => calculatePay(p), /too large/);
  assert.throws(() => calculatePay(pay(9_000_000_000_000_000)), /too large/);
});

test("a deduction whose settings do not fit its kind is flagged", () => {
  const p = pay(1510_00);
  p.deductions = [
    { kind: "RETIREMENT_PRETAX", label: "Synthetic retirement", cents: 50_00, lowers: ["FIT", "CO_SIT", "SS_EE", "CO_SUI_BASE"] },
    { kind: "GARNISHMENT", label: "Synthetic order", cents: 20_00, lowers: ["FIT"], noPercentageLimit: true },
    { kind: "HEALTH_PRETAX", label: "Synthetic health", cents: 30_00, lowers: [] },
  ];
  const r = calculatePay(p);
  assert.ok(hasWarning(r, /"Synthetic retirement" is a retirement deduction but is set to lower SS_EE, CO_SUI_BASE wages/));
  assert.ok(hasWarning(r, /"Synthetic order" is an after-tax deduction but is set to lower taxable wages \(FIT\)/));
  assert.ok(hasWarning(r, /"Synthetic health" is a pre-tax deduction but lowers no taxable wages/));
  // A retirement deduction set up the usual way is not flagged.
  const ok = pay(1510_00);
  ok.deductions = [{ kind: "RETIREMENT_PRETAX", label: "Synthetic retirement", cents: 50_00, lowers: ["FIT", "CO_SIT"] }];
  assert.ok(!hasWarning(calculatePay(ok), /Synthetic retirement/));
});

test("gross pay below zero: no tax is figured and the caller is sent to the correction path", () => {
  const p = pay(100_00);
  p.earnings.push({ kind: "ADJUSTMENT", hours: null, cents: -300_00 });
  p.profile.w4 = w4({ step4cExtraCents: 25_00 });
  const r = calculatePay(p);
  assert.equal(r.grossCents, -200_00);
  assert.equal(r.employeeTaxes.length + r.employerTaxes.length, 15);
  for (const l of [...r.employeeTaxes, ...r.employerTaxes]) assert.deepEqual([l.taxableWagesCents, l.cents], [0, 0], l.code);
  assert.equal(r.netCents, -200_00);
  assert.ok(hasWarning(r, /Gross pay is below zero \(-\$200\.00\)\. This engine does not figure reversals/));
  assert.ok(hasWarning(r, /correction path/));
  assert.ok(!hasWarning(r, /Deductions \(/));
});

test("exempt W-4 reminder names the yearly renewal date", () => {
  const p = pay(1510_00);
  p.profile.w4 = w4({ exempt: true });
  assert.ok(hasWarning(calculatePay(p), /a new one is needed by 02\/15 each year/));
});
