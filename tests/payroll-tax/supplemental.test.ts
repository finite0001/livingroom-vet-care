// Synthetic data. Bonus (supplemental wage) withholding, IRS Publication 15
// (2027) section 7.
//
// The Publication's Examples 2 to 4 use a monthly, single employee with a
// 2027 W-4 and nothing in Steps 2 to 4: $2,000 salary, then a $1,000 bonus,
// then a second $2,000 bonus. The Publication works them with the wage
// bracket tables ($62, $171, $411). This engine uses the percentage method,
// so each figure is worked here from Publication 15-T Worksheet 1A:
//   $2,000: 24,000 - 8,600 = 15,400. 10% x (15,400 - 8,000) = 740.00; / 12 = 61.67.
//   $3,000: 36,000 - 8,600 = 27,400. 1,280 + 12% x (27,400 - 20,800) = 2,072.00; / 12 = 172.67.
//   $5,000: 60,000 - 8,600 = 51,400. 1,280 + 12% x (51,400 - 20,800) = 4,952.00; / 12 = 412.67.
import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import type { PayInput } from "../../supabase/functions/_shared/payroll/contract.ts";
import { choose, hasWarning, pay, tax, w4 } from "./helpers.ts";

function monthly(regularCents: number, bonusCents: number): PayInput {
  const p = pay(regularCents);
  p.employer.payPeriodsPerYear = 12;
  p.earnings = [];
  if (regularCents > 0) p.earnings.push({ kind: "SALARY", hours: null, cents: regularCents });
  if (bonusCents > 0) p.earnings.push({ kind: "BONUS", hours: null, cents: bonusCents });
  return p;
}
const YTD0 = { yearToDateSupplementalWagesCents: 0 };

test("regular monthly salary of $2,000: 61.67 (the Publication's table gives $62)", () => {
  assert.equal(tax(calculatePay(monthly(2000_00, 0)), "FIT").cents, 61_67);
});

test("Example 2, method 1b: $1,000 bonus combined with the $2,000 salary", () => {
  // 172.67 - 61.67 = 111.00. (Publication, by its tables: 171 - 62 = 109.)
  const r = calculatePay(choose(monthly(0, 1000_00), {
    ...YTD0,
    supplemental: { method: "AGGREGATE", aggregateWith: { fitTaxableWagesCents: 2000_00, fitWithheldCents: 61_67 } },
  }));
  assert.equal(tax(r, "FIT").cents, 111_00);
  // Social Security and Medicare still apply to a bonus: 1,000 x 6.2% = 62.00; x 1.45% = 14.50.
  assert.equal(tax(r, "SS_EE").cents, 62_00);
  assert.equal(tax(r, "MED_EE").cents, 14_50);
});

test("Example 3, method 1a: flat 22% of the $1,000 bonus = $220", () => {
  const r = calculatePay(choose(monthly(0, 1000_00), {
    ...YTD0,
    supplemental: { method: "FLAT_RATE", incomeTaxWithheldFromRegularWages: true },
  }));
  assert.equal(tax(r, "FIT").cents, 220_00);
});

test("Example 4: second bonus of $2,000 in the same period = $240", () => {
  // 412.67 - 61.67 (salary) - 111.00 (first bonus) = 240.00. The Publication also gets $240.
  const r = calculatePay(choose(monthly(0, 2000_00), {
    yearToDateSupplementalWagesCents: 1000_00,
    supplemental: {
      method: "AGGREGATE",
      aggregateWith: {
        fitTaxableWagesCents: 2000_00,
        fitWithheldCents: 61_67,
        earlierSupplementalWagesCents: 1000_00,
        earlierSupplementalFitWithheldCents: 111_00,
      },
    },
  }));
  assert.equal(tax(r, "FIT").cents, 240_00);
});

test("a stand-alone bonus with no method chosen is refused", () => {
  assert.throws(() => calculatePay(monthly(0, 1000_00)), /bonus with no regular wages/);
  assert.throws(() => calculatePay(choose(monthly(0, 1000_00), { supplemental: { method: "AGGREGATE" } })), /give the last regular paycheck/);
});

test("bonus paid with regular wages is one payment; a prior paycheck on top is refused", () => {
  // 2,000 + 1,000 on one check: 172.67, the same as one $3,000 payment.
  assert.equal(tax(calculatePay(choose(monthly(2000_00, 1000_00), YTD0)), "FIT").cents, 172_67);
  assert.equal(tax(calculatePay(choose(monthly(2000_00, 1000_00), { ...YTD0, supplemental: { method: "AGGREGATE" } })), "FIT").cents, 172_67);
  assert.throws(
    () => calculatePay(choose(monthly(2000_00, 1000_00), { supplemental: { method: "AGGREGATE", aggregateWith: { fitTaxableWagesCents: 2000_00, fitWithheldCents: 61_67 } } })),
    /already has regular wages/,
  );
});

test("flat rate: refused unless income tax was withheld from regular wages this year or last", () => {
  assert.throws(() => calculatePay(choose(monthly(0, 1000_00), { supplemental: { method: "FLAT_RATE" } })), /flat rate is allowed only/);
  assert.throws(
    () => calculatePay(choose(monthly(0, 1000_00), { supplemental: { method: "FLAT_RATE", incomeTaxWithheldFromRegularWages: false } })),
    /flat rate is allowed only/,
  );
  // With regular wages on the same check: 61.67 on the salary + 220.00 on the bonus.
  const mixed = calculatePay(choose(monthly(2000_00, 1000_00), { ...YTD0, supplemental: { method: "FLAT_RATE", incomeTaxWithheldFromRegularWages: true } }));
  assert.equal(tax(mixed, "FIT").cents, 281_67);
});

test("a method with no BONUS line is refused", () => {
  assert.throws(() => calculatePay(choose(monthly(2000_00, 0), { supplemental: { method: "FLAT_RATE", incomeTaxWithheldFromRegularWages: true } })), /no BONUS line/);
});

test("bonus pay over $1,000,000 in the year: 37% on the part over, whatever the W-4 says", () => {
  const flat = { method: "FLAT_RATE", incomeTaxWithheldFromRegularWages: true } as const;
  // 999,500 so far + 1,000 now: 500 under, 500 over. 500 x 22% = 110.00; 500 x 37% = 185.00. Total 295.00.
  const r = calculatePay(choose(monthly(0, 1000_00), { yearToDateSupplementalWagesCents: 999_500_00, supplemental: flat }));
  assert.equal(tax(r, "FIT").cents, 295_00);
  assert.ok(hasWarning(r, /over \$1,000,000\.00/));
  // Exempt W-4: nothing on the part under, still 185.00 on the part over.
  const ex = monthly(0, 1000_00);
  ex.profile.w4 = w4({ exempt: true });
  assert.equal(tax(calculatePay(choose(ex, { yearToDateSupplementalWagesCents: 999_500_00, supplemental: flat })), "FIT").cents, 185_00);
  // Already over: all of it. 1,000 x 37% = 370.00.
  assert.equal(tax(calculatePay(choose(monthly(0, 1000_00), { yearToDateSupplementalWagesCents: 1_000_000_00, supplemental: flat })), "FIT").cents, 370_00);
});

test("$1,000,000 boundary: exactly at the line is not over; one cent more is", () => {
  const flat = { method: "FLAT_RATE", incomeTaxWithheldFromRegularWages: true } as const;
  const at = calculatePay(choose(monthly(0, 1000_00), { yearToDateSupplementalWagesCents: 999_000_00, supplemental: flat }));
  assert.equal(tax(at, "FIT").cents, 220_00);
  assert.ok(!hasWarning(at, /over \$1,000,000\.00/));
  const below = calculatePay(choose(monthly(0, 1000_00), { yearToDateSupplementalWagesCents: 998_999_99, supplemental: flat }));
  assert.ok(!hasWarning(below, /over \$1,000,000\.00/));
  const above = calculatePay(choose(monthly(0, 1000_00), { yearToDateSupplementalWagesCents: 999_000_01, supplemental: flat }));
  assert.ok(hasWarning(above, /\$0\.01 of this bonus was taxed at the required top rate/));
});

test("year-to-date bonus pay left out: zero is used and it is flagged", () => {
  const r = calculatePay(monthly(2000_00, 1000_00));
  assert.equal(tax(r, "FIT").cents, 172_67);
  assert.ok(hasWarning(r, /Year-to-date bonus pay was not given/));
  assert.ok(!hasWarning(calculatePay(choose(monthly(2000_00, 1000_00), YTD0)), /Year-to-date bonus pay was not given/));
});
