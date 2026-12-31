// Synthetic data. Colorado withholding (DR 1098), unemployment, FAMLI.
//
// The official DR 1098 calculator workbook could be read here only as text
// (its table matches the form); its formulas could not be opened. Every
// value below is hand-worked from the printed form's lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import { coloradoWithholdingCents } from "../../supabase/functions/_shared/payroll/tax/colorado.ts";
import { COLORADO_2027 } from "../../supabase/functions/_shared/payroll/tax/tables/colorado-2027.ts";
import type { CoSuiRates } from "../../supabase/functions/_shared/payroll/contract.ts";
import { dr, hasWarning, pay, sui, suiRates, tax, w4 } from "./helpers.ts";

test("no DR 0004: each filing status, $2,000 biweekly", () => {
  // 1c = 2,000 x 26 = 52,000.
  // Single: 1e 46,500. 925 + (46,500 - 25,001) x 4.2% = 1,827.958; / 26 = 70.31 -> $70.
  const s = calculatePay(pay(2000_00));
  assert.equal(tax(s, "CO_SIT").cents, 70_00);
  assert.ok(hasWarning(s, /No Colorado DR 0004 on file/));
  // Married filing jointly: 1e 41,000. 925 + 15,999 x 4.2% = 1,596.958; / 26 = 61.42 -> $61.
  const m = pay(2000_00);
  m.profile.w4 = w4({ filingStatus: "MARRIED_JOINT" });
  assert.equal(tax(calculatePay(m), "CO_SIT").cents, 61_00);
  // Head of household: 1e 43,500. 925 + 18,499 x 4.2% = 1,701.958; / 26 = 65.46 -> $65.
  const h = pay(2000_00);
  h.profile.w4 = w4({ filingStatus: "HEAD_OF_HOUSEHOLD" });
  assert.equal(tax(calculatePay(h), "CO_SIT").cents, 65_00);
  // Old W-4 marked married uses the married filing jointly amount.
  const l = pay(2000_00);
  l.profile.w4 = { version: "2019_OR_EARLIER", maritalStatus: "MARRIED", allowances: 0, extraCents: 0, exempt: false, signedOn: "2019-06-03" };
  assert.equal(tax(calculatePay(l), "CO_SIT").cents, 61_00);
});

test("each of the six brackets", () => {
  const monthly = (cents: number): number => {
    const p = pay(cents);
    p.employer.payPeriodsPerYear = 12;
    return tax(calculatePay(p), "CO_SIT").cents;
  };
  // Row 1, biweekly 1,000: 1e 20,500 x 3.7% = 758.50; / 26 = 29.17 -> $29.
  assert.equal(tax(calculatePay(pay(1000_00)), "CO_SIT").cents, 29_00);
  // Row 3, monthly 10,000: 1e 114,500. 4,075 + 14,499 x 4.4% = 4,712.956; / 12 = 392.75 -> $393.
  assert.equal(monthly(10_000_00), 393_00);
  // Row 4, monthly 50,000: 1e 594,500. 21,675 + 94,499 x 7.4% = 28,667.926; / 12 = 2,388.99 -> $2,389.
  assert.equal(monthly(50_000_00), 2389_00);
  // Row 5, monthly 70,000: 1e 834,500. 40,175 + 84,499 x 7.9% = 46,850.421; / 12 = 3,904.20 -> $3,904.
  assert.equal(monthly(70_000_00), 3904_00);
  // Row 6, monthly 100,000: 1e 1,194,500. 59,925 + 194,499 x 8.4% = 76,262.916; / 12 = 6,355.24 -> $6,355.
  assert.equal(monthly(100_000_00), 6355_00);
});

test("with a DR 0004: line 2, line 3 credit, extra, and a blank line 2", () => {
  // Line 2 = 0 (a real zero), extra 15. 1e 52,000. 925 + 26,999 x 4.2% = 2,058.958; / 26 = 79.19; + 15 = 94.19 -> $94.
  const a = pay(2000_00);
  a.profile.dr0004 = dr({ annualAllowanceCents: 0, extraCents: 15_00 });
  const ra = calculatePay(a);
  assert.equal(tax(ra, "CO_SIT").cents, 94_00);
  assert.ok(!hasWarning(ra, /DR 0004/));
  // Same with a 500 tax credit allowance: (2,058.958 - 500) / 26 = 59.96; + 15 = 74.96 -> $75.
  const b = pay(2000_00);
  b.profile.dr0004 = dr({ annualAllowanceCents: 0, extraCents: 15_00, taxCreditAllowanceCents: 500_00 });
  assert.equal(tax(calculatePay(b), "CO_SIT").cents, 75_00);
  // Line 2 left blank: use the W-4 status amount (single 5,500). 70.31 + 15 = 85.31 -> $85.
  const c = pay(2000_00);
  // The database stores a blank line 2 as null with the flag set.
  c.profile.dr0004 = dr({ annualAllowanceCents: null, line2Blank: true, extraCents: 15_00 });
  assert.equal(tax(calculatePay(c), "CO_SIT").cents, 85_00);
  // The flag and the amount must agree: a number marked blank, or no number and not marked blank, is refused.
  c.profile.dr0004 = dr({ annualAllowanceCents: 0, line2Blank: true });
  assert.throws(() => calculatePay(c), /marked blank but has an amount/);
  c.profile.dr0004 = dr({ annualAllowanceCents: null, line2Blank: false });
  assert.throws(() => calculatePay(c), /no amount but is not marked blank/);
});

test("the printed-table quirk: column B is 25,001, and the gap stays in row 1", () => {
  // Shown in cents (rounding to a cent, not a dollar) so the quirk is visible.
  const cents = { ...COLORADO_2027, withholding: { ...COLORADO_2027.withholding, roundToCents: 1 } };
  const annual = (wage: number): number =>
    coloradoWithholdingCents(wage, 1, w4(), dr(), cents);
  assert.equal(annual(25_000_00), 925_00); // 25,000 x 3.7%
  assert.equal(annual(25_000_50), 925_02); // in the gap: 25,000.50 x 3.7% = 925.0185
  assert.equal(annual(25_001_00), 925_00); // row 2 starts: 925 + 0
  assert.equal(annual(25_002_00), 925_04); // 925 + (25,002 - 25,001) x 4.2% = 925.042, not 925.084
  assert.equal(annual(100_000_00), 4074_96); // 925 + 74,999 x 4.2% = 4,074.958
  assert.equal(annual(100_001_00), 4075_00);
  // With the real whole-dollar rounding the quirk disappears.
  const real = (wage: number): number =>
    coloradoWithholdingCents(wage, 1, w4(), dr(), COLORADO_2027);
  assert.equal(real(25_000_50), 925_00);
  assert.equal(real(100_000_00), 4075_00);
});

test("exempt W-4: zero without a DR 0004, figured normally with one", () => {
  const p = pay(2000_00);
  p.profile.w4 = w4({ exempt: true });
  const r = calculatePay(p);
  assert.equal(tax(r, "CO_SIT").cents, 0);
  assert.ok(hasWarning(r, /No Colorado tax was withheld/));
  p.profile.dr0004 = dr({ annualAllowanceCents: 5500_00 });
  assert.equal(tax(calculatePay(p), "CO_SIT").cents, 70_00);
});

test("unemployment: three rates itemised, wage base crossed mid-paycheck", () => {
  // Base 32,100. Year to date 31,000, this check 2,000: 1,100 chargeable.
  // Base rate 1.53% -> 16.83. Support 0.17% -> 1.87. Solvency 0% -> 0. Total 18.70.
  const p = pay(2000_00);
  p.yearToDate.coSuiWagesCents = 31_000_00;
  p.employer.coSuiRates = suiRates(15300, 1700, 0);
  const r = calculatePay(p);
  // There is no total line: the three lines are the whole premium, each on the same wages.
  assert.equal(sui(r), 18_70);
  assert.deepEqual(r.employerTaxes.filter((l) => l.code.startsWith("CO_SUI")), [
    { code: "CO_SUI_BASE", taxableWagesCents: 1100_00, cents: 16_83 },
    { code: "CO_SUI_SUPPORT", taxableWagesCents: 1100_00, cents: 1_87 },
    { code: "CO_SUI_SOLVENCY", taxableWagesCents: 1100_00, cents: 0 },
  ]);
  assert.ok(hasWarning(r, /Colorado unemployment wage cap/));
});

test("unemployment: a single rate on the base line; the other two lines are still there at zero", () => {
  // 1,510 x 1.70% = 25.67.
  const r = calculatePay(pay(1510_00));
  assert.equal(sui(r), 25_67);
  assert.deepEqual(tax(r, "CO_SUI_BASE"), { code: "CO_SUI_BASE", taxableWagesCents: 1510_00, cents: 25_67 });
  assert.deepEqual(tax(r, "CO_SUI_SUPPORT"), { code: "CO_SUI_SUPPORT", taxableWagesCents: 1510_00, cents: 0 });
  assert.deepEqual(tax(r, "CO_SUI_SOLVENCY"), { code: "CO_SUI_SOLVENCY", taxableWagesCents: 1510_00, cents: 0 });
});

test("unemployment: bad rate settings are refused", () => {
  const make = (rates: CoSuiRates) => {
    const p = pay(1000_00);
    p.employer.coSuiRates = rates;
    return p;
  };
  const d = "2027-01-01";
  // The three rates cannot come to more than 100%.
  assert.throws(() => calculatePay(make(suiRates(600_000, 300_000, 200_000))), /add up to more than 100%/);
  // A rate that starts after the payday.
  assert.throws(
    () => calculatePay(make({ base: { ratePerMillion: 15300, effectiveFrom: "2027-07-01" }, support: { ratePerMillion: 1700, effectiveFrom: d }, solvency: { ratePerMillion: 0, effectiveFrom: d } })),
    /covers 2027-07-01 to 2027-12-31, not payday 2027-05-14/,
  );
  // A solvency rate in a year with no surcharge: allowed, but flagged.
  // 1,000 x 1.53% = 15.30; x 0.17% = 1.70; x 1.35% = 13.50. Total 30.50.
  const r = calculatePay(make(suiRates(15300, 1700, 13500)));
  assert.equal(sui(r), 30_50);
  assert.ok(hasWarning(r, /no solvency surcharge in 2027/));
  // The rate is never defaulted.
  const missing = pay(1000_00);
  (missing.employer as { coSuiRates?: CoSuiRates }).coSuiRates = undefined;
  assert.throws(() => calculatePay(missing), /unemployment rate is missing/);
});

test("FAMLI: employee share always, employer share only when switched on", () => {
  // 1,510 x 0.43% = 6.493 -> 6.49.
  const off = calculatePay(pay(1510_00));
  assert.equal(tax(off, "CO_FAMLI_EE").cents, 6_49);
  assert.deepEqual(tax(off, "CO_FAMLI_ER"), { code: "CO_FAMLI_ER", taxableWagesCents: 1510_00, cents: 0 });
  const p = pay(1510_00);
  p.employer.famliEmployerSharePaid = true;
  const on = calculatePay(p);
  assert.equal(tax(on, "CO_FAMLI_EE").cents, 6_49);
  assert.equal(tax(on, "CO_FAMLI_ER").cents, 6_49);
  // The employer share does not change net pay.
  assert.equal(on.netCents, off.netCents);
  // Half a cent rounds up: 50.00 x 0.43% = 0.215 -> 0.22.
  assert.equal(tax(calculatePay(pay(50_00)), "CO_FAMLI_EE").cents, 22);
});

test("FAMLI wage cap crossed mid-paycheck", () => {
  // Cap 192,300. Year to date 192,000, this check 1,000: 300 x 0.43% = 1.29.
  const p = pay(1000_00);
  p.yearToDate.coFamliWagesCents = 192_000_00;
  const r = calculatePay(p);
  assert.deepEqual(tax(r, "CO_FAMLI_EE"), { code: "CO_FAMLI_EE", taxableWagesCents: 300_00, cents: 1_29 });
  assert.ok(hasWarning(r, /FAMLI wage cap/));
});
