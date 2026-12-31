// Synthetic data. Every wage cap and every bracket edge, at the line and
// one cent either side.
//
// The federal rows below were read from the Publication 15-T (2027) PDF text
// by a script, separately from the engine's own table file, so a typing
// slip in either one shows up here. [at least $, tentative amount in cents, rate %]
import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import { coloradoWithholdingCents } from "../../supabase/functions/_shared/payroll/tax/colorado.ts";
import { COLORADO_2027 } from "../../supabase/functions/_shared/payroll/tax/tables/colorado-2027.ts";
import type { FilingStatus } from "../../supabase/functions/_shared/payroll/contract.ts";
import { denver, dr, hasWarning, pay, tax, w4 } from "./helpers.ts";

type Row = [number, number, number];
const PUBLISHED: Record<"standard" | "checkbox", Record<FilingStatus, Row[]>> = {
  standard: {
    MARRIED_JOINT: [[0, 0, 0], [20300, 0, 10], [45900, 256000, 12], [124350, 1197400, 22], [238550, 3709800, 24], [436950, 8471400, 32], [549400, 12069800, 35], [813950, 21329050, 37]],
    SINGLE_OR_MFS: [[0, 0, 0], [8000, 0, 10], [20800, 128000, 12], [60025, 598700, 22], [117125, 1854900, 24], [216325, 4235700, 32], [272550, 6034900, 35], [669375, 19923775, 37]],
    HEAD_OF_HOUSEHOLD: [[0, 0, 0], [16325, 0, 10], [34575, 182500, 12], [85975, 799300, 22], [125425, 1667200, 24], [224625, 4048000, 32], [280875, 5848000, 35], [677675, 19736000, 37]],
  },
  checkbox: {
    MARRIED_JOINT: [[0, 0, 0], [16600, 0, 10], [29400, 128000, 12], [68625, 598700, 22], [125725, 1854900, 24], [224925, 4235700, 32], [281150, 6034900, 35], [413425, 10664525, 37]],
    SINGLE_OR_MFS: [[0, 0, 0], [8300, 0, 10], [14700, 64000, 12], [34313, 299350, 22], [62863, 927450, 24], [112463, 2117850, 32], [140575, 3017450, 35], [338988, 9961888, 37]],
    HEAD_OF_HOUSEHOLD: [[0, 0, 0], [12463, 0, 10], [21588, 91250, 12], [47288, 399650, 22], [67013, 833600, 24], [116613, 2024000, 32], [144738, 2924000, 35], [343138, 9868000, 37]],
  },
};

/** Half-up division, written out here so the test does not lean on the engine's helper. */
function half(n: bigint, d: bigint): number {
  return Number((n * 2n + d) / (2n * d));
}

// Semiannual pay (2 periods) so one cent of pay is two cents a year.
// Pay is set so the adjusted annual wage lands exactly on the edge:
// pay = (edge + line 1g) / 2, where 1g is 12,900 (MFJ) or 8,600, or 0 with the checkbox.
for (const kind of ["standard", "checkbox"] as const) {
  for (const status of Object.keys(PUBLISHED[kind]) as FilingStatus[]) {
    test(`federal bracket edges: ${status} ${kind}`, () => {
      const rows = PUBLISHED[kind][status];
      const line1g = kind === "checkbox" ? 0 : status === "MARRIED_JOINT" ? 12_900_00 : 8_600_00;
      const fit = (payCents: number): number => {
        const p = pay(payCents);
        p.employer.payPeriodsPerYear = 2;
        p.profile.w4 = w4({ filingStatus: status, step2Checkbox: kind === "checkbox" });
        return tax(calculatePay(p), "FIT").cents;
      };
      for (let i = 1; i < rows.length; i++) {
        const [edge, base, rate] = rows[i];
        const [prevEdge, prevBase, prevRate] = rows[i - 1];
        const payAtEdge = (edge * 100 + line1g) / 2;
        // At the edge: the printed tentative amount, halved.
        assert.equal(fit(payAtEdge), half(BigInt(base), 2n), `at ${edge}`);
        // One cent of pay above: two cents a year into the new row.
        assert.equal(fit(payAtEdge + 1), half(BigInt(base) * 100n + 2n * BigInt(rate), 200n), `above ${edge}`);
        // One cent of pay below: still the row before.
        const intoPrev = BigInt((edge - prevEdge) * 100 - 2);
        assert.equal(fit(payAtEdge - 1), half(BigInt(prevBase) * 100n + intoPrev * BigInt(prevRate), 200n), `below ${edge}`);
      }
    });
  }
}

test("federal edge worked by hand: single with checkbox at 34,313", () => {
  // The printed amount at 34,313 is 2,993.50, a few cents under the row before it:
  // just below, 640 + 12% x (34,312.98 - 14,700) = 2,993.5576; / 2 = 1,496.78.
  // At the edge, 2,993.50 / 2 = 1,496.75. One cent of pay above, (2,993.50 + 22% x 0.02) / 2 = 1,496.75.
  const fit = (payCents: number): number => {
    const p = pay(payCents);
    p.employer.payPeriodsPerYear = 2;
    p.profile.w4 = w4({ step2Checkbox: true });
    return tax(calculatePay(p), "FIT").cents;
  };
  assert.equal(fit(17_156_49), 1496_78);
  assert.equal(fit(17_156_50), 1496_75);
  assert.equal(fit(17_156_51), 1496_75);
});

test("Colorado bracket edges, printed-form reading, to the cent", () => {
  // Cents instead of whole dollars so the edges can be seen. Yearly amounts.
  const cents = { ...COLORADO_2027, withholding: { ...COLORADO_2027.withholding, roundToCents: 1 } };
  const co = (annual: number): number => coloradoWithholdingCents(annual, 1, w4(), dr(), cents);
  // Row 1 runs through 25,000.99: 25,000.99 x 3.7% = 925.0366.
  assert.equal(co(25_000_99), 925_04);
  assert.equal(co(25_001_00), 925_00); // row 2: 925 + 0
  assert.equal(co(25_001_01), 925_00); // 925 + 0.01 x 4.2%
  // 100,000.99: 925 + 74,999.99 x 4.2% = 4,074.99958.
  assert.equal(co(100_000_99), 4075_00);
  assert.equal(co(100_001_00), 4075_00);
  assert.equal(co(100_002_00), 4075_04); // + 1.00 x 4.4%
  // 500,000.99: 4,075 + 399,999.99 x 4.4% = 21,674.99956.
  assert.equal(co(500_000_99), 21_675_00);
  assert.equal(co(500_001_00), 21_675_00);
  assert.equal(co(500_002_00), 21_675_07); // + 1.00 x 7.4%
  // 750,000.99: 21,675 + 249,999.99 x 7.4% = 40,174.99926.
  assert.equal(co(750_000_99), 40_175_00);
  assert.equal(co(750_001_00), 40_175_00);
  assert.equal(co(750_002_00), 40_175_08); // + 1.00 x 7.9%
  // 1,000,000.99: 40,175 + 249,999.99 x 7.9% = 59,924.99921.
  assert.equal(co(1_000_000_99), 59_925_00);
  assert.equal(co(1_000_001_00), 59_925_00);
  assert.equal(co(1_000_002_00), 59_925_08); // + 1.00 x 8.4%
});

test("Colorado: the form's reading and the workbook's reading differ by $1 on some paychecks", () => {
  // Single, no DR 0004, $1,218.90 biweekly. 1c 31,691.40; 1e 26,191.40.
  // Printed form: 925 + (26,191.40 - 25,001) x 4.2% = 974.9968; / 26 = 37.49988 -> $37.
  // Workbook:     925 + (26,191.40 - 25,000) x 4.2% = 975.0388; / 26 = 37.50149 -> $38.
  assert.equal(tax(calculatePay(pay(1218_90)), "CO_SIT").cents, 37_00);
  assert.equal(tax(calculatePay(pay(1218_90), { coloradoBracketReading: "PRINTED_FORM" }), "CO_SIT").cents, 37_00);
  assert.equal(tax(calculatePay(pay(1218_90), { coloradoBracketReading: "WORKBOOK" }), "CO_SIT").cents, 38_00);
  // The table's own setting is what applies when no override is given.
  const workbook = { ...COLORADO_2027, withholding: { ...COLORADO_2027.withholding, bracketReading: "WORKBOOK" as const } };
  assert.equal(coloradoWithholdingCents(1218_90, 26, w4(), null, workbook), 38_00);
  assert.throws(() => calculatePay(pay(1218_90), { coloradoBracketReading: "OTHER" as never }), /Unknown Colorado bracket reading/);
});

test("Social Security wage base: at the line and one cent either side", () => {
  // Base 192,300.00, this check 1,000.00.
  const run = (ytd: number) => {
    const p = pay(1000_00);
    p.yearToDate.socialSecurityWagesCents = ytd;
    return calculatePay(p);
  };
  const under = run(191_299_99); // ends one cent short of the base
  assert.equal(tax(under, "SS_EE").taxableWagesCents, 1000_00);
  assert.ok(!hasWarning(under, /Social Security wage cap/));
  const at = run(191_300_00); // ends exactly on the base
  assert.deepEqual(tax(at, "SS_EE"), { code: "SS_EE", taxableWagesCents: 1000_00, cents: 62_00 });
  assert.ok(hasWarning(at, /Social Security wage cap/));
  const over = run(191_300_01); // one cent is over the base
  assert.equal(tax(over, "SS_EE").taxableWagesCents, 999_99);
  assert.equal(tax(over, "SS_ER").taxableWagesCents, 999_99);
  assert.equal(tax(run(192_299_99), "SS_EE").taxableWagesCents, 1);
  assert.equal(tax(run(192_300_00), "SS_EE").taxableWagesCents, 0);
});

test("Additional Medicare threshold: only wages OVER $200,000 count", () => {
  const run = (ytd: number) => {
    const p = pay(1000_00);
    p.yearToDate.medicareWagesCents = ytd;
    return calculatePay(p);
  };
  assert.equal(tax(run(198_999_99), "ADDL_MED").taxableWagesCents, 0);
  const at = run(199_000_00); // ends exactly on 200,000: nothing is over
  assert.equal(tax(at, "ADDL_MED").taxableWagesCents, 0);
  assert.ok(!hasWarning(at, /Additional Medicare/));
  const over = run(199_000_01);
  assert.equal(tax(over, "ADDL_MED").taxableWagesCents, 1);
  assert.ok(hasWarning(over, /Additional Medicare Tax starts/));
  // Year to date exactly 200,000: the whole check is over. 1,000 x 0.9% = 9.00.
  assert.deepEqual(tax(run(200_000_00), "ADDL_MED"), { code: "ADDL_MED", taxableWagesCents: 1000_00, cents: 9_00 });
});

test("FUTA wage base: at the line and one cent either side", () => {
  // Base 7,000.00, this check 1,000.00.
  const run = (ytd: number) => {
    const p = pay(1000_00);
    p.yearToDate.futaWagesCents = ytd;
    return calculatePay(p);
  };
  assert.ok(!hasWarning(run(5_999_99), /FUTA wage cap/));
  assert.equal(tax(run(5_999_99), "FUTA").taxableWagesCents, 1000_00);
  assert.deepEqual(tax(run(6_000_00), "FUTA"), { code: "FUTA", taxableWagesCents: 1000_00, cents: 6_00 });
  assert.ok(hasWarning(run(6_000_00), /FUTA wage cap/));
  assert.equal(tax(run(6_000_01), "FUTA").taxableWagesCents, 999_99);
  assert.equal(tax(run(7_000_00), "FUTA").taxableWagesCents, 0);
});

test("Colorado unemployment wage base: at the line and one cent either side", () => {
  // Base 32,100.00, this check 1,000.00.
  const run = (ytd: number) => {
    const p = pay(1000_00);
    p.yearToDate.coSuiWagesCents = ytd;
    return calculatePay(p);
  };
  assert.equal(tax(run(31_099_99), "CO_SUI_BASE").taxableWagesCents, 1000_00);
  assert.ok(!hasWarning(run(31_099_99), /unemployment wage cap/));
  assert.equal(tax(run(31_100_00), "CO_SUI_BASE").taxableWagesCents, 1000_00);
  assert.ok(hasWarning(run(31_100_00), /unemployment wage cap/));
  assert.equal(tax(run(31_100_01), "CO_SUI_BASE").taxableWagesCents, 999_99);
  assert.equal(tax(run(32_100_00), "CO_SUI_BASE").taxableWagesCents, 0);
});

test("FAMLI wage cap: at the line and one cent either side", () => {
  // Cap 192,300.00, this check 1,000.00.
  const run = (ytd: number) => {
    const p = pay(1000_00);
    p.employer.famliEmployerSharePaid = true;
    p.yearToDate.coFamliWagesCents = ytd;
    return calculatePay(p);
  };
  assert.equal(tax(run(191_299_99), "CO_FAMLI_EE").taxableWagesCents, 1000_00);
  assert.ok(!hasWarning(run(191_299_99), /FAMLI wage cap/));
  assert.equal(tax(run(191_300_00), "CO_FAMLI_EE").taxableWagesCents, 1000_00);
  assert.ok(hasWarning(run(191_300_00), /FAMLI wage cap/));
  assert.equal(tax(run(191_300_01), "CO_FAMLI_EE").taxableWagesCents, 999_99);
  assert.equal(tax(run(191_300_01), "CO_FAMLI_ER").taxableWagesCents, 999_99);
  assert.equal(tax(run(192_300_00), "CO_FAMLI_EE").cents, 0);
});

test("Denver $500 a month: at the line and one cent either side", () => {
  const run = (thisCheck: number) =>
    calculatePay(denver(pay(1510_00), { denverEarningsThisPaycheckCents: thisCheck, denverEarningsEarlierThisMonthCents: 200_00, alreadyTakenThisMonth: false }));
  assert.equal(tax(run(299_99), "DEN_OPT_EE").cents, 0); // 499.99
  assert.equal(tax(run(299_99), "DEN_OPT_ER").cents, 0);
  assert.equal(tax(run(300_00), "DEN_OPT_EE").cents, 5_75); // 500.00: "at least $500"
  assert.equal(tax(run(300_00), "DEN_OPT_ER").cents, 4_00);
  assert.equal(tax(run(300_01), "DEN_OPT_EE").cents, 5_75);
});

test("Colorado exempt W-4 report: only when pay works out to MORE than $200 a week", () => {
  // Biweekly: 200 x 52 / 26 = 400.00 a paycheck is exactly $200 a week.
  const run = (cents: number) => {
    const p = pay(cents);
    p.profile.w4 = w4({ exempt: true });
    return calculatePay(p);
  };
  assert.ok(!hasWarning(run(399_99), /send a copy of an exempt W-4/));
  assert.ok(!hasWarning(run(400_00), /send a copy of an exempt W-4/));
  assert.ok(hasWarning(run(400_01), /send a copy of an exempt W-4/));
  // With a DR 0004 on file the rule does not apply.
  const p = pay(2000_00);
  p.profile.w4 = w4({ exempt: true });
  p.profile.dr0004 = dr({ annualAllowanceCents: 5500_00 });
  assert.ok(!hasWarning(calculatePay(p), /send a copy of an exempt W-4/));
});
