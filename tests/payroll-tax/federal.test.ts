// Synthetic data. Federal income tax, Social Security, Medicare, FUTA.
import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import type { FilingStatus } from "../../supabase/functions/_shared/payroll/contract.ts";
import { hasWarning, pay, tax, w4 } from "./helpers.ts";

// Official values: Publication 15-T (2027), wage bracket tables for a 2020+
// W-4, BIWEEKLY. The IRS builds those tables from the percentage method at
// the middle of each wage row, rounded to a dollar. So the percentage
// method at the middle of the row must round to the printed number.
// Row $1,500-$1,520 (middle $1,510) and row $2,400-$2,420 (middle $2,410).
// Columns: MFJ standard, MFJ checkbox, HoH standard, HoH checkbox, Single standard, Single checkbox.
const COLUMNS: [FilingStatus, boolean][] = [
  ["MARRIED_JOINT", false],
  ["MARRIED_JOINT", true],
  ["HEAD_OF_HOUSEHOLD", false],
  ["HEAD_OF_HOUSEHOLD", true],
  ["SINGLE_OR_MFS", false],
  ["SINGLE_OR_MFS", true],
];
const PRINTED: [number, number[]][] = [
  [1510_00, [23, 95, 55, 117, 95, 157]],
  [2410_00, [116, 203, 160, 284, 203, 355]],
];
for (const [wage, printed] of PRINTED) {
  COLUMNS.forEach(([filingStatus, step2Checkbox], i) => {
    test(`Pub 15-T biweekly table: $${wage / 100} ${filingStatus}${step2Checkbox ? " checkbox" : ""} = $${printed[i]}`, () => {
      const p = pay(wage);
      p.profile.w4 = w4({ filingStatus, step2Checkbox });
      assert.equal(Math.round(tax(calculatePay(p), "FIT").cents / 100), printed[i]);
    });
  });
}

test("single, exact cents: $1,510 biweekly", () => {
  // 1c 1,510 x 26 = 39,260. 1g 8,600. 1i 30,660.
  // Row 20,800: 1,280 + 12% x (30,660 - 20,800) = 1,280 + 1,183.20 = 2,463.20.
  // 2h 2,463.20 / 26 = 94.738 -> 94.74.
  assert.equal(tax(calculatePay(pay(1510_00)), "FIT").cents, 94_74);
});

test("Step 3 credits, Step 4(a), 4(b) and 4(c)", () => {
  // Credits: 94.74 - (2,000 / 26 = 76.923 -> 76.92) = 17.82.
  const a = pay(1510_00);
  a.profile.w4 = w4({ step3CreditsCents: 2000_00 });
  assert.equal(tax(calculatePay(a), "FIT").cents, 17_82);
  // Credits larger than the tax: zero, never negative.
  const z = pay(1510_00);
  z.profile.w4 = w4({ step3CreditsCents: 9000_00 });
  assert.equal(tax(calculatePay(z), "FIT").cents, 0);
  // 4(a) 5,200 and 4(b) 2,600: 39,260 + 5,200 - (2,600 + 8,600) = 33,260.
  // 1,280 + 12% x 12,460 = 2,775.20; / 26 = 106.738 -> 106.74. Plus 4(c) 25.00 = 131.74.
  const b = pay(1510_00);
  b.profile.w4 = w4({ step4aOtherIncomeCents: 5200_00, step4bDeductionsCents: 2600_00, step4cExtraCents: 25_00 });
  assert.equal(tax(calculatePay(b), "FIT").cents, 131_74);
});

test("top bracket, married filing jointly with Step 2 checkbox, monthly", () => {
  // 50,000 x 12 = 600,000. Checkbox: 1g is 0.
  // 106,645.25 + 37% x (600,000 - 413,425) = 106,645.25 + 69,032.75 = 175,678.00; / 12 = 14,639.833 -> 14,639.83.
  const p = pay(50_000_00);
  p.employer.payPeriodsPerYear = 12;
  p.profile.w4 = w4({ filingStatus: "MARRIED_JOINT", step2Checkbox: true });
  assert.equal(tax(calculatePay(p), "FIT").cents, 14_639_83);
});

test("W-4 from 2019 or earlier", () => {
  // Married, 2 allowances, $3,000 biweekly, extra $10.
  // 78,000 - 2 x 4,300 = 69,400. MFJ standard: 2,560 + 12% x (69,400 - 45,900) = 5,380.00; / 26 = 206.923 -> 206.92; + 10 = 216.92.
  const m = pay(3000_00);
  m.profile.w4 = { version: "2019_OR_EARLIER", maritalStatus: "MARRIED", allowances: 2, extraCents: 10_00, exempt: false, signedOn: "2019-06-03" };
  assert.equal(tax(calculatePay(m), "FIT").cents, 216_92);
  // Single, 0 allowances, $1,000 biweekly. No line 1g on an old form.
  // 26,000: 1,280 + 12% x 5,200 = 1,904.00; / 26 = 73.230 -> 73.23.
  const s = pay(1000_00);
  s.profile.w4 = { version: "2019_OR_EARLIER", maritalStatus: "SINGLE", allowances: 0, extraCents: 0, exempt: false, signedOn: "2019-06-03" };
  assert.equal(tax(calculatePay(s), "FIT").cents, 73_23);
});

test("exempt W-4: no federal income tax, wages still reported, warning", () => {
  const p = pay(1510_00);
  p.profile.w4 = w4({ exempt: true });
  const r = calculatePay(p);
  assert.deepEqual(tax(r, "FIT"), { code: "FIT", taxableWagesCents: 1510_00, cents: 0 });
  assert.equal(tax(r, "SS_EE").cents, 93_62); // FICA still applies
  assert.ok(hasWarning(r, /W-4 claims exempt/));
});

test("Social Security and Medicare, ordinary paycheck", () => {
  // 1,510 x 6.2% = 93.62. 1,510 x 1.45% = 21.895 -> 21.90.
  const r = calculatePay(pay(1510_00));
  assert.equal(tax(r, "SS_EE").cents, 93_62);
  assert.equal(tax(r, "SS_ER").cents, 93_62);
  assert.equal(tax(r, "MED_EE").cents, 21_90);
  assert.equal(tax(r, "MED_ER").cents, 21_90);
  assert.equal(tax(r, "ADDL_MED").cents, 0);
});

test("Social Security wage base crossed mid-paycheck", () => {
  // Base 192,300. Year to date 190,000, this check 5,000: only 2,300 taxed. 2,300 x 6.2% = 142.60.
  const p = pay(5000_00);
  p.yearToDate.socialSecurityWagesCents = 190_000_00;
  const r = calculatePay(p);
  assert.deepEqual(tax(r, "SS_EE"), { code: "SS_EE", taxableWagesCents: 2300_00, cents: 142_60 });
  assert.deepEqual(tax(r, "SS_ER"), { code: "SS_ER", taxableWagesCents: 2300_00, cents: 142_60 });
  assert.equal(tax(r, "MED_EE").cents, 72_50); // no cap: 5,000 x 1.45%
  assert.ok(hasWarning(r, /Social Security wage cap/));
  // Already over the base: nothing, and no warning.
  p.yearToDate.socialSecurityWagesCents = 192_300_00;
  const over = calculatePay(p);
  assert.equal(tax(over, "SS_EE").cents, 0);
  assert.ok(!hasWarning(over, /Social Security wage cap/));
});

test("Additional Medicare Tax starts in the paycheck that passes $200,000", () => {
  // Year to date 198,000, this check 5,000: 3,000 is over. 3,000 x 0.9% = 27.00. Employee only.
  const p = pay(5000_00);
  p.yearToDate.medicareWagesCents = 198_000_00;
  const r = calculatePay(p);
  assert.deepEqual(tax(r, "ADDL_MED"), { code: "ADDL_MED", taxableWagesCents: 3000_00, cents: 27_00 });
  assert.ok(hasWarning(r, /Additional Medicare Tax starts/));
  // Already past: all 5,000. 5,000 x 0.9% = 45.00. No "starts now" warning.
  p.yearToDate.medicareWagesCents = 250_000_00;
  const later = calculatePay(p);
  assert.equal(tax(later, "ADDL_MED").cents, 45_00);
  assert.ok(!hasWarning(later, /Additional Medicare Tax starts/));
});

test("FUTA wage base crossed mid-paycheck", () => {
  // Base 7,000. Year to date 6,500, this check 1,510: 500 taxed at 6.0% - 5.4% = 0.6% -> 3.00.
  const p = pay(1510_00);
  p.yearToDate.futaWagesCents = 6500_00;
  const r = calculatePay(p);
  assert.deepEqual(tax(r, "FUTA"), { code: "FUTA", taxableWagesCents: 500_00, cents: 3_00 });
  assert.ok(hasWarning(r, /FUTA wage cap/));
  // Under the base: 1,510 x 0.6% = 9.06.
  assert.equal(tax(calculatePay(pay(1510_00)), "FUTA").cents, 9_06);
});
