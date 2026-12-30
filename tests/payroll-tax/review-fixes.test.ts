// Synthetic data. Fixes from the independent re-review of the tax engine:
// voluntary extra withholding never pushes net pay below zero, an exempt W-4
// on a bonus-only check, the running-total method for percentage taxes, and
// the large-number guards. Every expected value is worked by hand in the
// comment above it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePay, mulDivRound } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import type { PayInput, PayResult, TaxCode } from "../../supabase/functions/_shared/payroll/contract.ts";
import { choose, dr, hasWarning, pay, sui, tax, w4 } from "./helpers.ts";

test("voluntary W-4 extra is limited to pay left after mandatory taxes AND deductions", () => {
  // Gross 1,000.00. Pre-tax health 950.00 lowers income tax, Social Security and Medicare wages (not FAMLI).
  // Social Security 50 x 6.2% = 3.10. Medicare 50 x 1.45% = 0.725 -> 0.73. FAMLI 1,000 x 0.43% = 4.30.
  // Income tax from the forms on 50.00 biweekly: 0. Mandatory taxes 8.13.
  // Left after mandatory taxes and the deduction: 1,000 - 8.13 - 950 = 41.87.
  // Step 4(c) asks for 100.00; only 41.87 is taken. Net pay 0.00 (it used to be -58.13).
  const p = pay(1000_00);
  p.deductions = [{ kind: "HEALTH_PRETAX", label: "Synthetic health", cents: 950_00, lowers: ["FIT", "CO_SIT", "SS_EE", "MED_EE"] }];
  p.profile.w4 = w4({ step4cExtraCents: 100_00 });
  const r = calculatePay(p);
  assert.equal(tax(r, "SS_EE").cents, 3_10);
  assert.equal(tax(r, "MED_EE").cents, 73);
  assert.equal(tax(r, "CO_FAMLI_EE").cents, 4_30);
  assert.equal(tax(r, "FIT").cents, 41_87);
  assert.equal(r.netCents, 0);
  assert.ok(hasWarning(r, /W-4 extra withholding of \$100\.00 could not be taken in full\. \$41\.87 was taken/));
  assert.ok(!hasWarning(r, /Net pay is below zero/));
});

test("voluntary DR 0004 extra is limited the same way, in whole dollars", () => {
  // Same paycheck, no W-4 extra, DR 0004 extra 60.00. 41.87 is left; Colorado is whole dollars -> 41.00. Net 0.87.
  const p = pay(1000_00);
  p.deductions = [{ kind: "HEALTH_PRETAX", label: "Synthetic health", cents: 950_00, lowers: ["FIT", "CO_SIT", "SS_EE", "MED_EE"] }];
  p.profile.dr0004 = dr({ annualAllowanceCents: 5500_00, extraCents: 60_00 });
  const r = calculatePay(p);
  assert.equal(tax(r, "CO_SIT").cents, 41_00);
  assert.equal(r.netCents, 87);
  assert.ok(hasWarning(r, /DR 0004 extra withholding of \$60\.00 could not be taken in full\. \$41\.00 was taken/));
});

test("an after-tax deduction also comes before a voluntary extra", () => {
  // Gross 100.00. Social Security 6.20, Medicare 1.45, FAMLI 0.43: 8.08. After-tax deduction 80.00.
  // Left: 100 - 8.08 - 80 = 11.92. Step 4(c) 25.00 -> 11.92 taken. Net 0.00.
  const p = pay(100_00);
  p.deductions = [{ kind: "OTHER_POSTTAX", label: "Synthetic after-tax", cents: 80_00, lowers: [] }];
  p.profile.w4 = w4({ step4cExtraCents: 25_00 });
  const r = calculatePay(p);
  assert.equal(tax(r, "FIT").cents, 11_92);
  assert.equal(r.netCents, 0);
});

test("a mandatory deduction larger than the pay still blocks: no extra is taken and net pay is below zero", () => {
  // Gross 100.00, garnishment 150.00, Step 4(c) 25.00. Mandatory taxes 8.08. Nothing is left for the extra.
  // Net = 100 - 8.08 - 150 = -58.08, flagged for the caller.
  const p = pay(100_00);
  p.deductions = [{ kind: "GARNISHMENT", label: "Synthetic order", cents: 150_00, lowers: [], payeeRef: "synthetic-payee-1", noPercentageLimit: true }];
  p.profile.w4 = w4({ step4cExtraCents: 25_00 });
  const r = calculatePay(p);
  assert.equal(tax(r, "FIT").cents, 0);
  assert.equal(r.netCents, -58_08);
  assert.ok(hasWarning(r, /Net pay is below zero/));
  assert.ok(hasWarning(r, /Deductions \(\$150\.00\) are more than gross pay/));
  assert.equal(r.deductions[0].payeeRef, "synthetic-payee-1");
});

function bonusOnly(cents: number, kind: "BONUS" | "COMMISSION" = "BONUS"): PayInput {
  const p = pay(0);
  p.earnings = [{ kind, hours: null, cents }];
  return p;
}

test("exempt W-4 on a bonus-only check: $0 federal income tax with no method chosen", () => {
  const p = choose(bonusOnly(1000_00), { yearToDateSupplementalWagesCents: 0 });
  p.profile.w4 = w4({ exempt: true });
  const r = calculatePay(p);
  assert.deepEqual(tax(r, "FIT"), { code: "FIT", taxableWagesCents: 1000_00, cents: 0 });
  assert.ok(hasWarning(r, /W-4 claims exempt\. No federal income tax was withheld/));
  // Social Security still applies: 1,000 x 6.2% = 62.00.
  assert.equal(tax(r, "SS_EE").cents, 62_00);
  // Not exempt: a method is still required.
  assert.throws(() => calculatePay(bonusOnly(1000_00)), /bonus with no regular wages/);
});

test("exempt W-4, bonus over $1,000,000 in the year: the required rate is withheld and the warning says so", () => {
  // 999,500 so far + 1,000 now: 500 over the line. 500 x 37% = 185.00, with no method chosen.
  const p = choose(bonusOnly(1000_00), { yearToDateSupplementalWagesCents: 999_500_00 });
  p.profile.w4 = w4({ exempt: true });
  const r = calculatePay(p);
  assert.equal(tax(r, "FIT").cents, 185_00);
  assert.ok(!hasWarning(r, /No federal income tax was withheld/));
  assert.ok(hasWarning(r, /W-4 claims exempt, but \$185\.00 of federal income tax was withheld/));
  assert.ok(hasWarning(r, /a new one is needed by 02\/15 each year/));
});

test("a COMMISSION line is supplemental pay, the same as a BONUS line", () => {
  // Alone on a check it needs a method; flat 22% of 1,000 = 220.00.
  assert.throws(() => calculatePay(bonusOnly(1000_00, "COMMISSION")), /bonus with no regular wages/);
  const flat = choose(bonusOnly(1000_00, "COMMISSION"), {
    yearToDateSupplementalWagesCents: 0,
    supplemental: { method: "FLAT_RATE", incomeTaxWithheldFromRegularWages: true },
  });
  assert.equal(tax(calculatePay(flat), "FIT").cents, 220_00);
});

test("large W-4 amounts are refused, not rounded off", () => {
  // Step 4(a) so large that yearly wages plus it cannot be held exactly.
  const a = pay(1000_00);
  a.profile.w4 = w4({ step4aOtherIncomeCents: Number.MAX_SAFE_INTEGER });
  assert.throws(() => calculatePay(a), /too large/);
  // Step 4(b) plus the standard amount.
  const b = pay(1000_00);
  b.profile.w4 = w4({ step4bDeductionsCents: Number.MAX_SAFE_INTEGER });
  assert.throws(() => calculatePay(b), /too large/);
  // Allowances times the amount per allowance on an old form.
  const c = pay(1000_00);
  c.profile.w4 = { version: "2019_OR_EARLIER", maritalStatus: "SINGLE", allowances: 9_000_000_000_000, extraCents: 0, exempt: false, signedOn: "2019-06-03" };
  assert.throws(() => calculatePay(c), /too large/);
});

test("mulDivRound is exported: half a cent rounds up", () => {
  assert.equal(mulDivRound(50_00, 43, 10000), 22); // 0.215 -> 0.22
  assert.equal(mulDivRound(25017, 145, 10000), 363); // 3.627465 -> 3.63
});

test("running total: the observed Medicare case gives 3.62 where rounding the check alone gives 3.63", () => {
  // Gross 250.17. Medicare wages for the year including this check: 10,916.74, so 10,666.57 before it.
  // Tax on 10,666.57 x 1.45% = 154.665265 -> 154.67 already withheld.
  // Tax on 10,916.74 x 1.45% = 158.29273 -> 158.29. This check: 158.29 - 154.67 = 3.62.
  const p = pay(250_17);
  p.yearToDate.medicareWagesCents = 10_666_57;
  p.yearToDate.taxCents = { MED_EE: 154_67, MED_ER: 154_67 };
  const r = calculatePay(p);
  assert.equal(tax(r, "MED_EE").cents, 3_62);
  assert.equal(tax(r, "MED_ER").cents, 3_62);
  assert.ok(!hasWarning(r, /Year-to-date tax was not given for [A-Z_, ]*MED_EE/));
  // Without the year-to-date tax: 250.17 x 1.45% = 3.627465 -> 3.63, and a warning.
  p.yearToDate.taxCents = {};
  const alone = calculatePay(p);
  assert.equal(tax(alone, "MED_EE").cents, 3_63);
  assert.ok(hasWarning(alone, /Year-to-date tax was not given for .*MED_EE/));
});

test("running total: FAMLI and Colorado unemployment follow the same method", () => {
  // Gross 333.33, 1,000.01 of wages before it for both.
  // FAMLI 0.43%: 1,000.01 -> 4.300043 -> 4.30 so far. 1,333.34 -> 5.733362 -> 5.73. This check 1.43
  //   (the check alone: 333.33 x 0.43% = 1.433319 -> 1.43, the same here).
  // Unemployment base 1.525%: 1,000.01 -> 15.2501525 -> 15.25 so far. 1,333.34 -> 20.333435 -> 20.33. This check 5.08
  //   (the check alone: 333.33 x 1.525% = 5.0832825 -> 5.08).
  // Support 0.17%: 1,000.01 -> 1.700017 -> 1.70 so far. 1,333.34 -> 2.266678 -> 2.27. This check 0.57
  //   (the check alone: 333.33 x 0.17% = 0.566661 -> 0.57).
  // FUTA 0.6%: 1,000.01 -> 6.00006 -> 6.00 so far. 1,333.34 -> 8.00004 -> 8.00. This check 2.00.
  // Social Security 6.2%: 1,000.01 -> 62.00062 -> 62.00 so far. 1,333.34 -> 82.66708 -> 82.67. This check 20.67.
  const p = pay(333_33);
  p.employer.coSuiRates = {
    base: { ratePerMillion: 15250, effectiveFrom: "2027-01-01" },
    support: { ratePerMillion: 1700, effectiveFrom: "2027-01-01" },
    solvency: { ratePerMillion: 0, effectiveFrom: "2027-01-01" },
  };
  p.yearToDate = {
    grossCents: 1000_01,
    socialSecurityWagesCents: 1000_01,
    medicareWagesCents: 1000_01,
    futaWagesCents: 1000_01,
    coSuiWagesCents: 1000_01,
    coFamliWagesCents: 1000_01,
    supplementalWagesCents: 0,
    // Medicare 1.45%: 1,000.01 -> 14.500145 -> 14.50 so far. 1,333.34 -> 19.33343 -> 19.33. This check 4.83.
    taxCents: { SS_EE: 62_00, SS_ER: 62_00, MED_EE: 14_50, MED_ER: 14_50, FUTA: 6_00, CO_FAMLI_EE: 4_30, CO_SUI_BASE: 15_25, CO_SUI_SUPPORT: 1_70, CO_SUI_SOLVENCY: 0 },
  };
  const r = calculatePay(p);
  assert.equal(tax(r, "SS_EE").cents, 20_67);
  assert.equal(tax(r, "SS_ER").cents, 20_67);
  assert.equal(tax(r, "MED_EE").cents, 4_83);
  assert.equal(tax(r, "FUTA").cents, 2_00);
  assert.equal(tax(r, "CO_FAMLI_EE").cents, 1_43);
  assert.equal(tax(r, "CO_SUI_BASE").cents, 5_08);
  assert.equal(tax(r, "CO_SUI_SUPPORT").cents, 57);
  assert.equal(sui(r), 5_65);
  // The employer FAMLI share is switched off, so it needs no year-to-date tax and is not named.
  assert.ok(!r.warnings.some((w) => /Year-to-date tax was not given/.test(w)));
});

test("running total: a result below zero is refused and the check is figured on its own", () => {
  // 10.00 gross, no Medicare wages on file but 0.50 of Medicare tax: 0.15 - 0.50 is below zero.
  // The check alone: 10.00 x 1.45% = 0.145 -> 0.15, with a warning.
  const p = pay(10_00);
  p.yearToDate.taxCents = { MED_EE: 50 };
  const r = calculatePay(p);
  assert.equal(tax(r, "MED_EE").cents, 15);
  assert.ok(hasWarning(r, /Medicare \(employee\) withheld so far this year does not match/));
});

test("running total: wages over a cap bring no tax, even when the tax on file is short", () => {
  // Already over the Social Security wage base: no Social Security wages on this check, so no tax.
  const p = pay(1000_00);
  p.yearToDate.socialSecurityWagesCents = 200_000_00;
  p.yearToDate.taxCents = { SS_EE: 11_922_55, SS_ER: 11_922_60 };
  const r = calculatePay(p);
  assert.deepEqual(tax(r, "SS_EE"), { code: "SS_EE", taxableWagesCents: 0, cents: 0 });
});

const ALL_CODES: TaxCode[] = ["SS_EE", "SS_ER", "MED_EE", "MED_ER", "FUTA", "CO_FAMLI_EE", "CO_FAMLI_ER", "CO_SUI_BASE", "CO_SUI_SUPPORT", "CO_SUI_SOLVENCY"];

test("a full year, 26 paychecks of 7,777.77: every total lands exactly on the yearly figure", () => {
  // Year's gross: 26 x 7,777.77 = 202,222.02.
  // Social Security: wage base 192,300.00 x 6.2% = 11,922.60 for each half, exactly.
  //   (Rounding each check alone would give 24 x 482.22 + 349.28 = 11,922.56: 4 cents under.)
  // Medicare: 202,222.02 x 1.45% = 2,932.21929 -> 2,932.22.
  //   (Rounding each check alone: 26 x 112.78 = 2,932.28: 6 cents over.)
  // FUTA: 7,000.00 x 0.6% = 42.00.
  // FAMLI: cap 192,300.00 x 0.43% = 826.89 for each share.
  // Colorado unemployment: base 32,100.00 x 1.525% = 489.525 -> 489.53; x 0.17% = 54.57; solvency 0.
  // Additional Medicare: 202,222.02 - 200,000 = 2,222.02 over, all on the last check: x 0.9% = 19.99818 -> 20.00.
  const totals: Partial<Record<TaxCode, number>> = {};
  const ytd = pay(0).yearToDate;
  ytd.supplementalWagesCents = 0;
  ytd.taxCents = Object.fromEntries(ALL_CODES.map((c) => [c, 0]));
  let last: PayResult | null = null;
  for (let i = 0; i < 26; i++) {
    const p = pay(7777_77);
    p.employer.famliEmployerSharePaid = true;
    p.employer.coSuiRates = {
      base: { ratePerMillion: 15250, effectiveFrom: "2027-01-01" },
      support: { ratePerMillion: 1700, effectiveFrom: "2027-01-01" },
      solvency: { ratePerMillion: 0, effectiveFrom: "2027-01-01" },
    };
    p.yearToDate = { ...ytd, taxCents: { ...ytd.taxCents } };
    const r = calculatePay(p);
    assert.ok(!hasWarning(r, /does not match|was not given/), `paycheck ${i + 1}`);
    // Carry the year forward the way the database does: from the lines themselves.
    ytd.grossCents += r.grossCents;
    ytd.socialSecurityWagesCents += tax(r, "SS_EE").taxableWagesCents;
    ytd.medicareWagesCents += tax(r, "MED_EE").taxableWagesCents;
    ytd.futaWagesCents += tax(r, "FUTA").taxableWagesCents;
    ytd.coSuiWagesCents += tax(r, "CO_SUI_BASE").taxableWagesCents;
    ytd.coFamliWagesCents += tax(r, "CO_FAMLI_EE").taxableWagesCents;
    for (const l of [...r.employeeTaxes, ...r.employerTaxes]) {
      totals[l.code] = (totals[l.code] ?? 0) + l.cents;
      if (ALL_CODES.includes(l.code)) ytd.taxCents[l.code] = (ytd.taxCents[l.code] ?? 0) + l.cents;
    }
    last = r;
  }
  assert.equal(ytd.grossCents, 202_222_02);
  assert.equal(ytd.socialSecurityWagesCents, 192_300_00);
  assert.equal(totals.SS_EE, 11_922_60);
  assert.equal(totals.SS_ER, 11_922_60);
  assert.equal(totals.MED_EE, 2_932_22);
  assert.equal(totals.MED_ER, 2_932_22);
  assert.equal(totals.FUTA, 42_00);
  assert.equal(totals.CO_FAMLI_EE, 826_89);
  assert.equal(totals.CO_FAMLI_ER, 826_89);
  assert.equal(totals.CO_SUI_BASE, 489_53);
  assert.equal(totals.CO_SUI_SUPPORT, 54_57);
  assert.equal(totals.CO_SUI_SOLVENCY, 0);
  assert.equal(totals.ADDL_MED, 20_00);
  assert.equal(tax(last as PayResult, "ADDL_MED").cents, 20_00);
});
