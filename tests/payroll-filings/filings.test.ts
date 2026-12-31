// Synthetic data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCdorEfw2, buildCoUiWageFile, buildEfw2, buildFamliCsv, cleanStateAccount, coUnemploymentReport, coWithholdingAnnual,
  efw2LayoutFor, famliReport, FAMLI_CSV_COLUMNS, form940, form941, form941RulesFor, irisNecRows, nec1099List,
  necRulesFor, reconcileYear, w2Figures,
} from "../../supabase/functions/_shared/payroll/filings/index.ts";
import type { Paystub } from "../../supabase/functions/_shared/payroll/contract.ts";
import {
  contractorPayment, makeStub, paydays2027, SYNTHETIC_ADDRESS, SYNTHETIC_EMPLOYER, SYNTHETIC_PEOPLE, SYNTHETIC_STAFF,
  SYNTHETIC_SUBMITTER, syntheticYear,
} from "./fixtures.ts";

const stubs = syntheticYear();
// Synthetic rates in millionths: base 1.53%, support surcharge 0.17%, no solvency surcharge.
const rate = (ratePerMillion: number) => ({ ratePerMillion, effectiveFrom: "2027-01-01" });
const RATES = { base: rate(15300), support: rate(1700), solvency: rate(0) };
const failed = (checks: { ok: boolean; message: string }[]) => checks.filter((c) => !c.ok).map((c) => c.message);
const sum = (list: Paystub[], pick: (s: Paystub) => number) => list.reduce((t, s) => t + pick(s), 0);
const tax = (s: Paystub, code: string) => [...s.employeeTaxes, ...s.employerTaxes].filter((l) => l.code === code).reduce((t, l) => t + l.cents, 0);
const quarterOf = (s: Paystub) => Math.floor((Number(s.payday.slice(5, 7)) - 1) / 3) + 1;
const fedLiability = (s: Paystub) => ["FIT", "SS_EE", "SS_ER", "MED_EE", "MED_ER"].reduce((t, c) => t + tax(s, c), 0);

function q941(quarter: 1 | 2 | 3 | 4, list = stubs) {
  const deposits = sum(list.filter((s) => quarterOf(s) === quarter), fedLiability);
  return form941({ stubs: list, year: 2027, quarter, depositsCents: deposits, schedule: "MONTHLY" });
}

test("Form 941: second quarter 2027 lines for a May start", () => {
  const f = q941(2);
  const q2 = stubs.filter((s) => quarterOf(s) === 2); // paydays May 14, May 28, Jun 11, Jun 25
  assert.equal(q2.length, 16);
  const gross = 4 * (338_000 + 240_000 + 180_000 + 410_000);
  assert.equal(f.line1EmployeeCount, 4); // pay period May 31 to Jun 13 includes June 12
  assert.equal(f.line2WagesCents, gross - 4 * 10_000); // retirement lowers income-tax wages
  assert.equal(f.line3FederalIncomeTaxCents, sum(q2, (s) => tax(s, "FIT")));
  assert.equal(f.line5aSocialSecurityWagesCents, gross);
  assert.equal(f.line5aTaxCents, Math.round(gross * 0.124));
  assert.equal(f.line5cMedicareWagesCents, gross);
  assert.equal(f.line5cTaxCents, Math.round(gross * 0.029));
  assert.equal(f.line5dAdditionalMedicareWagesCents, 0);
  assert.equal(f.line5eTotalSocialSecurityAndMedicareCents, f.line5aTaxCents + f.line5cTaxCents);
  assert.equal(f.line6TotalBeforeAdjustmentsCents, f.line3FederalIncomeTaxCents + f.line5eTotalSocialSecurityAndMedicareCents);
  assert.equal(f.line10TotalAfterAdjustmentsCents, f.line6TotalBeforeAdjustmentsCents + f.line7FractionsOfCentsCents);
  assert.equal(f.line12TotalTaxCents, sum(q2, fedLiability));
  assert.equal(f.line16Box, "MONTHLY");
  assert.equal(f.line16Month1Cents, 0); // April: no payroll yet
  assert.equal(f.line16Month2Cents, sum(q2.filter((s) => s.payday.startsWith("2027-05")), fedLiability));
  assert.equal(f.line16TotalCents, f.line12TotalTaxCents);
  assert.equal(f.line14BalanceDueCents, 0);
  assert.equal(f.scheduleB, null);
  assert.deepEqual(failed(f.checks), []);
  assert.match(f.notes.join(" "), /Rev\. March 2026/);
});

test("Form 941: deposits that do not equal the liability fail the check", () => {
  const good = q941(3);
  const short = form941({ stubs, year: 2027, quarter: 3, depositsCents: good.line12TotalTaxCents - 12_345, schedule: "MONTHLY" });
  assert.equal(short.line14BalanceDueCents, 12_345);
  assert.match(failed(short.checks).join(" "), /\$123\.45 less than the tax/);
  const over = form941({ stubs, year: 2027, quarter: 3, depositsCents: good.line12TotalTaxCents + 500, schedule: "MONTHLY" });
  assert.equal(over.line15OverpaymentCents, 500);
  assert.match(failed(over.checks).join(" "), /more than the tax/);
});

test("Form 941: tax that does not match wages fails the fractions-of-cents check", () => {
  const broken = stubs.map((s) =>
    s.payday === "2027-08-06" && s.staffId === "synthetic-a"
      ? { ...s, employeeTaxes: s.employeeTaxes.map((l) => (l.code === "SS_EE" ? { ...l, cents: l.cents - 5_000 } : l)) }
      : s);
  const f = q941(3, broken);
  assert.equal(f.line7FractionsOfCentsCents <= -4_900, true);
  const messages = failed(f.checks).join(" | ");
  assert.match(messages, /more than rounding can explain/);
  assert.match(messages, /Employer and employee amounts differ/);
  assert.equal(f.line16TotalCents, f.line12TotalTaxCents); // still foots: line 7 carries the difference
});

test("Form 941: small quarter box, semiweekly Schedule B, and years with no table", () => {
  const one = [makeStub({ staffId: "synthetic-a", payday: "2027-05-14", regularCents: 100_000 })];
  const small = form941({ stubs: one, year: 2027, quarter: 2, depositsCents: 0, schedule: "MONTHLY" });
  assert.equal(small.line16Box, "UNDER_2500");
  assert.deepEqual(failed(small.checks), []); // may be paid with the return
  const semi = form941({ stubs, year: 2027, quarter: 2, depositsCents: 0, schedule: "SEMIWEEKLY" });
  assert.equal(semi.line16Box, "SEMIWEEKLY");
  assert.deepEqual(semi.scheduleB?.map((d) => d.payday), ["2027-05-14", "2027-05-28", "2027-06-11", "2027-06-25"]);
  assert.equal(semi.scheduleB?.reduce((s, d) => s + d.cents, 0), semi.line12TotalTaxCents);
  assert.throws(() => form941RulesFor(2028), /Form 941 figures for 2028 are not in the app yet/);
  assert.throws(() => form941({ stubs, year: 2026, quarter: 2, depositsCents: 0, schedule: "MONTHLY" }), /Form 941 figures for 2026 are not in the app yet/);
});

test("Form 941: the $100,000 rule counts a deposit period, not one day", () => {
  // The synthetic tax is 25.3% of pay up to the wage base, so $250,000 of pay across people is over $60,000 a day.
  const day = (payday: string, ids: string[]) => ids.map((id) => makeStub({ staffId: `synthetic-${id}`, payday, regularCents: 12_500_000 }));
  const year = [...day("2027-09-30", ["a", "b"]), ...day("2027-10-01", ["c", "d"])];
  const file = (quarter: 3 | 4, stubs = year, schedule: "MONTHLY" | "SEMIWEEKLY" = "SEMIWEEKLY") => form941({ stubs, year: 2027, quarter, depositsCents: 0, schedule });
  const hit = (f: ReturnType<typeof form941>) => f.notes.some((n) => /\$100,000 next-day/.test(n));
  assert.ok(file(3).line12TotalTaxCents < 10_000_000 && file(4).line12TotalTaxCents < 10_000_000, "neither day reaches it alone");
  assert.deepEqual([hit(file(3)), hit(file(4))], [false, true]); // reached on October 1
  // Two paydays in one month: a monthly depositor becomes semiweekly and needs Schedule B.
  const month = [...day("2027-05-07", ["a", "b"]), ...day("2027-05-21", ["c", "d"])];
  const monthly = form941({ stubs: month, year: 2027, quarter: 2, depositsCents: 0, schedule: "MONTHLY" });
  assert.deepEqual([hit(monthly), monthly.line16Box, monthly.scheduleB?.length], [true, "SEMIWEEKLY", 2]);
  // Different semiweekly periods do not add up.
  assert.equal(hit(form941({ stubs: month, year: 2027, quarter: 2, depositsCents: 0, schedule: "SEMIWEEKLY" })), false);
});

test("Form 941: the quarter is chosen by payday", () => {
  const edge = [
    makeStub({ staffId: "synthetic-a", payday: "2027-06-30", regularCents: 300_000 }),
    makeStub({ staffId: "synthetic-a", payday: "2027-07-01", periodStart: "2027-06-14", periodEnd: "2027-06-27", regularCents: 300_000, ytdCents: 300_000 }),
  ];
  assert.equal(form941({ stubs: edge, year: 2027, quarter: 2, depositsCents: 0, schedule: "MONTHLY" }).line2WagesCents, 300_000);
  assert.equal(form941({ stubs: edge, year: 2027, quarter: 3, depositsCents: 0, schedule: "MONTHLY" }).line2WagesCents, 300_000);
});

test("Form 940: wage base, tax, and the credit reduction must be confirmed", () => {
  const args = { stubs, year: 2027, depositsCents: 0, stateUnemploymentCoverage: "ALL", stateUnemploymentPaidOnTime: true } as const;
  const f = form940({ ...args, creditReductionBasisPoints: 0 });
  const gross = sum(stubs, (s) => s.grossCents);
  assert.equal(f.line1aState, "CO");
  assert.equal(f.line3TotalPaymentsCents, gross);
  assert.equal(f.line4ExemptPaymentsCents, 0);
  assert.equal(f.line7TaxableFutaWagesCents, 4 * 700_000);
  assert.equal(f.line5OverWageBaseCents, gross - 4 * 700_000);
  assert.equal(f.line6SubtotalCents, f.line4ExemptPaymentsCents + f.line5OverWageBaseCents);
  assert.equal(f.line3TotalPaymentsCents - f.line6SubtotalCents, f.line7TaxableFutaWagesCents);
  assert.equal(f.line8FutaTaxBeforeAdjustmentsCents, 16_800);
  assert.equal(f.line12TotalFutaTaxCents, 16_800);
  assert.equal(f.line14BalanceDueCents, 16_800);
  assert.equal(f.line16aQuarter1Cents, null); // $500 or less: Part 5 blank
  assert.deepEqual(failed(f.checks), []);

  const unconfirmed = form940(args);
  assert.equal(unconfirmed.line11CreditReductionCents, null);
  assert.match(failed(unconfirmed.checks).join(" "), /Credit reduction for CO is not confirmed/);

  const reduced = form940({ ...args, creditReductionBasisPoints: 30 });
  assert.equal(reduced.line11CreditReductionCents, 8_400);
  assert.equal(reduced.line12TotalFutaTaxCents, 25_200);

  const late = form940({ ...args, creditReductionBasisPoints: 0, stateUnemploymentPaidOnTime: false });
  assert.equal(late.line10SomeWagesExcludedOrLateCents, null);
  assert.match(failed(late.checks).join(" "), /worksheet/);
});

test("Form 940: Part 5 quarters when the tax is over $500, and an over-cap employee is caught", () => {
  const many: Paystub[] = [];
  for (let i = 0; i < 13; i++) {
    many.push(makeStub({ staffId: `synthetic-${i}`, payday: "2027-05-14", regularCents: 400_000 }));
    many.push(makeStub({ staffId: `synthetic-${i}`, payday: "2027-08-06", regularCents: 400_000, ytdCents: 400_000 }));
  }
  const f = form940({ stubs: many, year: 2027, depositsCents: 54_600, stateUnemploymentCoverage: "ALL", stateUnemploymentPaidOnTime: true, creditReductionBasisPoints: 0 });
  assert.equal(f.line12TotalFutaTaxCents, 54_600); // 13 x $42
  assert.deepEqual([f.line16aQuarter1Cents, f.line16bQuarter2Cents, f.line16cQuarter3Cents, f.line16dQuarter4Cents], [0, 31_200, 23_400, 0]);
  assert.equal(f.line17TotalCents, f.line12TotalFutaTaxCents);
  assert.deepEqual(failed(f.checks), []);

  const overCap = [makeStub({ staffId: "synthetic-a", payday: "2027-05-14", regularCents: 400_000 }), makeStub({ staffId: "synthetic-a", payday: "2027-05-28", regularCents: 400_000 })];
  const bad = form940({ stubs: overCap, year: 2027, depositsCents: 0, stateUnemploymentCoverage: "ALL", stateUnemploymentPaidOnTime: true, creditReductionBasisPoints: 0 });
  assert.match(failed(bad.checks).join(" "), /FUTA wages are over \$7,000\.00 for: synthetic-a/);
});

test("Colorado unemployment report: wages, month counts and itemised premium", () => {
  const r = coUnemploymentReport({ stubs, year: 2027, quarter: 2, rates: RATES });
  const gross = 4 * (338_000 + 240_000 + 180_000 + 410_000);
  assert.equal(r.employees.length, 4);
  assert.equal(r.totalWagesCents, gross);
  assert.equal(r.chargeableWagesCents, gross); // nobody is near $32,100 yet
  assert.equal(r.excessWagesCents, 0);
  assert.deepEqual([r.employeesMonth1, r.employeesMonth2, r.employeesMonth3], [0, 4, 4]); // first period starts April 26
  assert.equal(r.combinedRatePerMillion, 17000);
  assert.equal(r.premiumTotalCents, Math.round(gross * 0.017));
  assert.equal(r.premiumSupportSurchargeCents, Math.round(gross * 0.0017));
  assert.equal(r.premiumSolvencySurchargeCents, 0);
  assert.equal(r.premiumBaseCents + r.premiumSupportSurchargeCents + r.premiumSolvencySurchargeCents, r.premiumTotalCents);
  assert.deepEqual(failed(r.checks), []);

  const q4 = coUnemploymentReport({ stubs, year: 2027, quarter: 4, rates: RATES });
  const d = q4.employees.find((e) => e.staffId === "synthetic-d")!;
  assert.ok(d.excessWagesCents > 0); // over the $32,100 limit by the fourth quarter
  assert.equal(d.totalWagesCents, d.chargeableWagesCents + d.excessWagesCents);
  assert.deepEqual(failed(q4.checks), []);

  const wrongRate = coUnemploymentReport({ stubs, year: 2027, quarter: 2, rates: { ...RATES, base: rate(20000) } });
  assert.match(failed(wrongRate.checks).join(" "), /Check the rate in settings/);
  const solvency = coUnemploymentReport({ stubs, year: 2027, quarter: 2, rates: { ...RATES, base: rate(14300), solvency: rate(1000) } });
  assert.match(failed(solvency.checks).join(" "), /no solvency surcharge in 2027/);
});

test("Colorado FAMLI report: employee share only for a small employer", () => {
  const r = famliReport({ stubs, year: 2027, quarter: 3, employerSharePaid: false });
  const q3 = stubs.filter((s) => quarterOf(s) === 3);
  assert.equal(r.periodStart, "2027-07-01");
  assert.equal(r.periodEnd, "2027-09-30");
  assert.equal(r.totalGrossWagesCents, sum(q3, (s) => s.grossCents));
  assert.equal(r.totalSubjectWagesCents, r.totalGrossWagesCents);
  assert.equal(r.employeePremiumCents, sum(q3, (s) => tax(s, "CO_FAMLI_EE")));
  assert.equal(r.employerPremiumCents, 0);
  assert.equal(r.totalPremiumDueCents, r.employeePremiumCents);
  const a = r.employees.find((e) => e.staffId === "synthetic-a")!;
  assert.equal(a.yearToDateWagesCents, 338_000 * stubs.filter((s) => s.staffId === "synthetic-a" && s.payday <= "2027-09-30").length);
  assert.deepEqual(failed(r.checks), []);
  const expectsEmployer = famliReport({ stubs, year: 2027, quarter: 3, employerSharePaid: true });
  assert.match(failed(expectsEmployer.checks).join(" "), /Employer premium on the paychecks/);
});

test("Colorado yearly withholding reconciliation", () => {
  const withheld = sum(stubs, (s) => tax(s, "CO_SIT"));
  const ok = coWithholdingAnnual({ stubs, year: 2027, paidCents: withheld });
  assert.equal(ok.w2Count, 4);
  assert.equal(ok.coloradoTaxWithheldCents, withheld);
  assert.equal(ok.balanceDueCents, 0);
  assert.deepEqual(failed(ok.checks), []);
  const short = coWithholdingAnnual({ stubs, year: 2027, paidCents: withheld - 10_000 });
  assert.equal(short.balanceDueCents, 10_000);
  assert.match(failed(short.checks).join(" "), /\$100\.00 less than the amount withheld/);
});

test("W-2 and W-3: boxes, the overtime premium on its own, and totals", () => {
  const w = w2Figures({ stubs, year: 2027, retirementBox12Code: "D" });
  const n = paydays2027().length;
  assert.equal(n, 17);
  assert.equal(w.employees.length, 4);
  const a = w.employees.find((e) => e.staffId === "synthetic-a")!;
  assert.equal(a.box1WagesCents, 338_000 * n);
  assert.equal(a.qualifiedOvertimeCents, 6_000 * n); // only the premium half, not the base overtime pay
  assert.deepEqual(a.box12, [{ code: "TT", cents: 6_000 * n }]);
  const b = w.employees.find((e) => e.staffId === "synthetic-b")!;
  assert.equal(b.box1WagesCents, 230_000 * n);
  assert.equal(b.box3SocialSecurityWagesCents, 240_000 * n);
  assert.equal(b.box5MedicareWagesCents, 240_000 * n);
  assert.deepEqual(b.box12, [{ code: "D", cents: 10_000 * n }]);
  assert.equal(b.box13RetirementPlan, true);
  assert.equal(b.box16StateWagesCents, 230_000 * n);
  assert.equal(b.box17StateIncomeTaxCents, 9_200 * n);
  assert.equal(b.box14[0].label, "CO FAMLI");
  assert.equal(w.w3.w2Count, 4);
  assert.equal(w.w3.box1WagesCents, w.employees.reduce((s, e) => s + e.box1WagesCents, 0));
  assert.deepEqual(w.w3.box12Totals, [{ code: "D", cents: 10_000 * n }, { code: "TT", cents: 6_000 * n }]);
  assert.deepEqual(failed(w.checks), []);
  assert.match(w.notes.join(" "), /Fair Labor Standards Act/);

  const noCode = w2Figures({ stubs, year: 2027 });
  assert.match(failed(noCode.checks).join(" "), /no box 12 code was given/);
  assert.throws(() => w2Figures({ stubs, year: 2028 }), /Form W-2 figures for 2028 are not in the app yet/);
});

test("W-2: year boundaries go by payday", () => {
  const edge = [
    makeStub({ staffId: "synthetic-a", payday: "2027-12-31", regularCents: 300_000 }),
    makeStub({ staffId: "synthetic-a", payday: "2028-01-07", periodStart: "2027-12-20", periodEnd: "2027-12-31", regularCents: 300_000 }),
    makeStub({ staffId: "synthetic-a", payday: "2027-01-08", periodStart: "2026-12-21", periodEnd: "2027-01-03", regularCents: 300_000 }),
  ];
  const w = w2Figures({ stubs: edge, year: 2027 });
  assert.equal(w.employees[0].box1WagesCents, 600_000); // the January 2027 and December 31, 2027 paydays
});

test("year reconciliation: 941s, 940, W-3 and the Colorado reports agree", () => {
  const w = w2Figures({ stubs, year: 2027, retirementBox12Code: "D" });
  const input = {
    year: 2027,
    form941s: [q941(2), q941(3), q941(4)],
    w3: w.w3,
    form940: form940({ stubs, year: 2027, depositsCents: 0, stateUnemploymentCoverage: "ALL" as const, stateUnemploymentPaidOnTime: true, creditReductionBasisPoints: 0 }),
    coUnemploymentReports: ([2, 3, 4] as const).map((quarter) => coUnemploymentReport({ stubs, year: 2027, quarter, rates: RATES })),
    famliReports: ([2, 3, 4] as const).map((quarter) => famliReport({ stubs, year: 2027, quarter, employerSharePaid: false })),
    coWithholdingAnnual: coWithholdingAnnual({ stubs, year: 2027, paidCents: 0 }),
  };
  const ok = reconcileYear(input);
  assert.deepEqual(failed(ok.checks), []);
  assert.equal(ok.ok, true);
  assert.equal(ok.checks.length, 12);
});

test("year reconciliation: a figure that was filed differently is caught", () => {
  const w = w2Figures({ stubs, year: 2027, retirementBox12Code: "D" });
  const q3 = q941(3);
  const filedWrong = { ...q3, line2WagesCents: q3.line2WagesCents - 50_000 };
  const bad = reconcileYear({ year: 2027, form941s: [q941(2), filedWrong, q941(4)], w3: w.w3 });
  assert.equal(bad.ok, false);
  assert.deepEqual(failed(bad.checks).length, 1);
  assert.match(failed(bad.checks)[0], /Federal wages: Forms 941 line 2 is .* but W-3 box 1 is .* They are \$500\.00 apart\./);

  const missingQuarter = reconcileYear({ year: 2027, form941s: [q941(2), q941(3)], w3: w.w3 });
  assert.equal(missingQuarter.ok, false);
  const famliMissing = reconcileYear({
    year: 2027, form941s: [q941(2), q941(3), q941(4)], w3: w.w3,
    famliReports: [famliReport({ stubs, year: 2027, quarter: 2, employerSharePaid: false })],
  });
  assert.match(failed(famliMissing.checks).join(" "), /FAMLI reports cover quarters 2 but Forms 941 cover 2,3,4/);
  assert.throws(() => reconcileYear({ year: 2026, form941s: [q941(2)], w3: w.w3 }), /must be for 2026/);
});

test("1099-NEC: the 2027 amount is $2,100, the 2026 amount is $2,000", () => {
  const contractors = ["synthetic-v1", "synthetic-v2", "synthetic-v3", "synthetic-v4"].map((contractorId) => ({ contractorId, reportable: true }));
  contractors[3] = { contractorId: "synthetic-v4", reportable: false, reasonNotReportable: "Corporation." } as never;
  const payments = [
    contractorPayment("synthetic-v1", "2027-06-01", 100_000),
    contractorPayment("synthetic-v1", "2027-09-01", 110_000), // exactly $2,100
    contractorPayment("synthetic-v2", "2027-06-01", 209_999), // one cent under
    contractorPayment("synthetic-v2", "2028-01-04", 500_000), // next year, by payment date
    contractorPayment("synthetic-v3", "2027-06-01", 50_000, { backupWithholdingCents: 12_000 }),
    contractorPayment("synthetic-v4", "2027-06-01", 900_000),
    contractorPayment("synthetic-v5", "2027-06-01", 300_000, { method: "CARD_OR_PAYMENT_APP", account: null }),
  ];
  const list = nec1099List({ payments, contractors, year: 2027 });
  assert.equal(list.thresholdCents, 210_000);
  assert.deepEqual(list.rows.map((r) => [r.contractorId, r.formRequired]), [
    ["synthetic-v1", true], ["synthetic-v2", false], ["synthetic-v3", true], ["synthetic-v4", false], ["synthetic-v5", false],
  ]);
  assert.equal(list.formsRequired, 2);
  assert.equal(list.totalBox1Cents, 260_000);
  assert.equal(list.totalBox4Cents, 12_000);
  assert.match(failed(list.checks).join(" "), /No status on file for: synthetic-v5/);

  assert.equal(necRulesFor(2026).reportAtLeastCents, 200_000);
  const y2026 = nec1099List({ payments: [contractorPayment("synthetic-v1", "2026-03-01", 200_000)], contractors, year: 2026 });
  assert.equal(y2026.formsRequired, 1);
  assert.throws(() => nec1099List({ payments, contractors, year: 2025 }), /Form 1099-NEC figures for 2025 are not in the app yet/);

  const iris = irisNecRows(list, [
    { contractorId: "synthetic-v1", name: "Synthetic Vendor One", tin: "123456789", tinType: "EIN", address1: "1 Synthetic Way", city: "Sampletown", state: "CO", zip: "80000" },
    { contractorId: "synthetic-v3", name: "Synthetic Vendor Three", tin: "234567891", tinType: "SSN", address1: "3 Synthetic Way", city: "Sampletown", state: "CO", zip: "80000" },
  ]);
  assert.equal(iris.confirmed, false);
  assert.equal(iris.rows.length, 2);
  assert.equal(iris.rows[0][iris.headers.indexOf("Box 1 Nonemployee compensation")], "2100.00");
  assert.match(iris.notes.join(" "), /not confirmed/);
  assert.throws(() => irisNecRows(list, []), /No name and tax ID/);
});

// ---------- Upload files ----------

const field = (record: string, start: number, end: number) => record.slice(start - 1, end);

function efw2(extra: object = {}) {
  const w = w2Figures({ stubs, year: 2027, retirementBox12Code: "D" });
  return {
    w,
    file: buildEfw2({
      taxYear: 2027,
      draftLayoutFromYear: 2026,
      submitter: SYNTHETIC_SUBMITTER,
      employer: SYNTHETIC_EMPLOYER,
      employees: w.employees.map((figures) => {
        const p = SYNTHETIC_PEOPLE.find((x) => x.staffId === figures.staffId)!;
        return { figures, ...p, ...SYNTHETIC_ADDRESS };
      }),
      ...extra,
    }),
  };
}

test("EFW2: the layout for a year that is not loaded throws; a draft must be asked for", () => {
  assert.throws(() => efw2LayoutFor(2027), /wage file layout for 2027 is not in the app yet/);
  assert.throws(() => efw2({ draftLayoutFromYear: undefined }), /wage file layout for 2027 is not in the app yet/);
  const { file } = efw2();
  assert.equal(file.draft, true);
  assert.equal(file.layoutYear, 2026);
  assert.match(failed(file.checks).join(" "), /Draft only/);
  assert.match(file.notes.join(" "), /Do not send this file/);
});

test("EFW2: record order, lengths and line endings", () => {
  const { file } = efw2();
  assert.deepEqual(file.records.map((r) => r.slice(0, 2)), ["RA", "RE", "RW", "RO", "RW", "RW", "RW", "RT", "RU", "RF"]);
  for (const r of file.records) {
    assert.equal(r.length, 512);
    assert.match(r, /^[\x20-\x7E]{512}$/);
  }
  assert.equal(file.text.length, file.records.length * 514);
  assert.ok(file.text.endsWith("\r\n"));
  assert.equal(file.text.split("\r\n").length, file.records.length + 1);
});

test("EFW2: submitter and employer field positions", () => {
  const { file } = efw2();
  const [ra, re] = file.records;
  assert.equal(field(ra, 3, 11), "123456789");
  assert.equal(field(ra, 12, 19), "SYNTH001");
  assert.equal(field(ra, 20, 28), " ".repeat(9));
  assert.equal(field(ra, 29, 29), "0");
  assert.equal(field(ra, 36, 37), "98");
  assert.equal(field(ra, 38, 94), "SYNTHETIC CLINIC LLC".padEnd(57));
  assert.equal(field(ra, 117, 138), "100 SYNTHETIC STREET".padEnd(22));
  assert.equal(field(ra, 139, 160), "SAMPLETOWN".padEnd(22));
  assert.equal(field(ra, 161, 162), "CO");
  assert.equal(field(ra, 163, 167), "80000");
  assert.equal(field(ra, 217, 273), "SYNTHETIC CLINIC LLC".padEnd(57));
  assert.equal(field(ra, 340, 341), "CO");
  assert.equal(field(ra, 396, 422), "SYNTHETIC CONTACT".padEnd(27));
  assert.equal(field(ra, 423, 437), "3035550100".padEnd(15));
  assert.equal(field(ra, 446, 485), "payroll@example.com".padEnd(40)); // e-mail keeps its case
  assert.equal(field(ra, 500, 500), "L");
  assert.equal(field(ra, 501, 512), " ".repeat(12));

  assert.equal(field(re, 3, 6), "2027");
  assert.equal(field(re, 7, 7), " ");
  assert.equal(field(re, 8, 16), "123456789");
  assert.equal(field(re, 26, 26), "0");
  assert.equal(field(re, 40, 96), "SYNTHETIC CLINIC LLC".padEnd(57));
  assert.equal(field(re, 163, 164), "CO");
  assert.equal(field(re, 165, 169), "80000");
  assert.equal(field(re, 174, 174), "N");
  assert.equal(field(re, 219, 219), "R");
  assert.equal(field(re, 220, 220), " ");
  assert.equal(field(re, 221, 221), "0");
  assert.equal(field(re, 222, 248), "SYNTHETIC CONTACT".padEnd(27));
  assert.equal(field(re, 329, 512), " ".repeat(184));
});

test("EFW2: employee, optional, total and final record field positions", () => {
  const { file, w } = efw2();
  const cents = (n: number, width: number) => String(n).padStart(width, "0");
  const a = w.employees.find((e) => e.staffId === "synthetic-a")!;
  const b = w.employees.find((e) => e.staffId === "synthetic-b")!;
  const rwA = file.records[2], roA = file.records[3], rwB = file.records[4];

  assert.equal(field(rwA, 3, 11), "123456789");
  assert.equal(field(rwA, 12, 26), "SYNTHETIC".padEnd(15));
  assert.equal(field(rwA, 27, 41), "A".padEnd(15));
  assert.equal(field(rwA, 42, 61), "ALPHA".padEnd(20));
  assert.equal(field(rwA, 88, 109), "100 SYNTHETIC STREET".padEnd(22));
  assert.equal(field(rwA, 132, 133), "CO");
  assert.equal(field(rwA, 134, 138), "80000");
  assert.equal(field(rwA, 188, 198), cents(a.box1WagesCents, 11));
  assert.equal(field(rwA, 199, 209), cents(a.box2FederalIncomeTaxCents, 11));
  assert.equal(field(rwA, 210, 220), cents(a.box3SocialSecurityWagesCents, 11));
  assert.equal(field(rwA, 221, 231), cents(a.box4SocialSecurityTaxCents, 11));
  assert.equal(field(rwA, 232, 242), cents(a.box5MedicareWagesCents, 11));
  assert.equal(field(rwA, 243, 253), cents(a.box6MedicareTaxCents, 11));
  assert.equal(field(rwA, 254, 264), "0".repeat(11)); // tips: zeros, not blanks
  assert.equal(field(rwA, 265, 275), " ".repeat(11)); // reserved: blanks, not zeros
  assert.equal(field(rwA, 287, 297), "0".repeat(11));
  assert.equal(field(rwA, 485, 489), " 0 00");
  assert.equal(field(rwA, 490, 512), " ".repeat(23));

  assert.equal(field(rwB, 287, 297), cents(b.box12[0].cents, 11)); // box 12 code D
  assert.equal(field(rwB, 488, 488), "1"); // retirement plan

  // Optional record: only the overtime premium (code TT) is filled.
  assert.equal(field(roA, 3, 11), " ".repeat(9));
  assert.equal(field(roA, 12, 22), "0".repeat(11));
  assert.equal(field(roA, 243, 253), cents(a.qualifiedOvertimeCents, 11));
  assert.equal(field(roA, 254, 274), " ".repeat(21));
  assert.equal(field(roA, 385, 512), " ".repeat(128));
  assert.equal(roA.replace(/[ 0]/g, "").replace("RO", ""), String(a.qualifiedOvertimeCents).replace(/0/g, ""));

  const rt = file.records[7], ru = file.records[8], rf = file.records[9];
  assert.equal(field(rt, 3, 9), "0000004");
  assert.equal(field(rt, 10, 24), cents(w.w3.box1WagesCents, 15));
  assert.equal(field(rt, 25, 39), cents(w.w3.box2FederalIncomeTaxCents, 15));
  assert.equal(field(rt, 40, 54), cents(w.w3.box3SocialSecurityWagesCents, 15));
  assert.equal(field(rt, 55, 69), cents(w.w3.box4SocialSecurityTaxCents, 15));
  assert.equal(field(rt, 70, 84), cents(w.w3.box5MedicareWagesCents, 15));
  assert.equal(field(rt, 85, 99), cents(w.w3.box6MedicareTaxCents, 15));
  assert.equal(field(rt, 115, 129), " ".repeat(15));
  assert.equal(field(rt, 145, 159), cents(b.box12[0].cents, 15));
  assert.equal(field(rt, 415, 512), " ".repeat(98));
  assert.equal(field(ru, 3, 9), "0000001");
  assert.equal(field(ru, 325, 339), cents(a.qualifiedOvertimeCents, 15));
  assert.equal(field(ru, 490, 512), " ".repeat(23));
  assert.equal(field(rf, 3, 7), " ".repeat(5));
  assert.equal(field(rf, 8, 16), "000000004");
  assert.equal(field(rf, 17, 512), " ".repeat(496));
});

test("EFW2: bad identity data is refused with a plain message", () => {
  const people = (change: object) => ({ employees: efw2().w.employees.map((figures, i) => ({ figures, ...SYNTHETIC_PEOPLE[i], ...SYNTHETIC_ADDRESS, ...(i === 0 ? change : {}) })) });
  assert.throws(() => efw2(people({ ssn: "123-45-6789" })), /must be 9 digits with no dashes/);
  assert.throws(() => efw2(people({ ssn: "912345678" })), /cannot start with 666 or 9/);
  assert.throws(() => efw2(people({ lastName: " " })), /First and last name are required/);
  assert.throws(() => efw2(people({ zip: "8000" })), /ZIP code must be 5 digits/);
  assert.throws(() => efw2({ submitter: { ...SYNTHETIC_SUBMITTER, ein: "071234567" } }), /does not accept/);
  assert.throws(() => efw2({ submitter: { ...SYNTHETIC_SUBMITTER, userId: "short" } }), /user ID must be 8/);
  assert.throws(() => efw2({ employer: { ...SYNTHETIC_EMPLOYER, signaturePin: "S-12345-6" } }), /S-123456-7/);
  const twice = efw2(people({ ssn: SYNTHETIC_PEOPLE[1].ssn }));
  assert.match(failed(twice.file.checks).join(" "), /same Social Security number/);
});

test("Colorado unemployment wage file: 14 comma-separated fields, no header", () => {
  const report = coUnemploymentReport({ stubs, year: 2027, quarter: 2, rates: RATES });
  const file = buildCoUiWageFile({ report, employerAccountNumber: "01234569", people: SYNTHETIC_PEOPLE, ownerOfficerStaffIds: ["synthetic-d"] });
  const lines = file.text.trimEnd().split("\r\n");
  assert.equal(lines.length, 4);
  assert.equal(lines[0], "01234569,00000,202702,0,1,1,123456789,Alpha,Synthetic,A,13520.00,1,N,0");
  assert.equal(lines[3], "01234569,00000,202702,0,1,1,456789123,O'Delta-Echo,Synthetic,,16400.00,1,Y,0");
  assert.equal(file.confirmed, true);
  assert.deepEqual(failed(file.checks), []);
  assert.throws(() => buildCoUiWageFile({ report, employerAccountNumber: "1234", people: SYNTHETIC_PEOPLE }), /8 digits/);
  assert.throws(() => buildCoUiWageFile({ report, employerAccountNumber: "01234569", people: SYNTHETIC_PEOPLE.slice(1) }), /No name and Social Security number/);
  const comma = SYNTHETIC_PEOPLE.map((p, i) => (i === 0 ? { ...p, lastName: "Alpha, Jr" } : p));
  assert.throws(() => buildCoUiWageFile({ report, employerAccountNumber: "01234569", people: comma }), /may only use letters/);
});

test("state account numbers: what a letter prints is accepted, and the file gets digits only", () => {
  const good: [Parameters<typeof cleanStateAccount>[0], string, string][] = [
    ["CO_UI", "01234569", "01234569"], ["CO_UI", " 0123-4569 ", "01234569"], ["CO_UI", "0123 4569", "01234569"],
    ["CO_UI", "123456.12-1", "01234561"], // the labor department's own example of an old number and its new form
    ["CO_WITHHOLDING", "12345678", "12345678"], ["CO_WITHHOLDING", "1234\u20135678", "12345678"],
    ["CO_WITHHOLDING", "12345678-0001", "12345678"], ["CO_WITHHOLDING", "12345678 001", "12345678"],
    ["CO_FAMLI", "1234567890", "1234567890"], ["CO_FAMLI", "123-456-7890", "1234567890"],
  ];
  for (const [agency, typed, value] of good) {
    assert.deepEqual(cleanStateAccount(agency, typed), { ok: true, value }, typed);
    assert.deepEqual(cleanStateAccount(agency, value), { ok: true, value }, "a clean number stays the same");
  }
  const bad: [Parameters<typeof cleanStateAccount>[0], string, RegExp][] = [
    ["CO_UI", "7654321", /8 digits/], ["CO_UI", "123456121", /8 digits/], ["CO_UI", "", /8 digits/], ["CO_UI", "0123456A", /8 digits/],
    ["CO_WITHHOLDING", "123456780001", /8 digits/], ["CO_WITHHOLDING", "12345678-1", /8 digits/], ["CO_WITHHOLDING", "12-3456789", /8 digits/],
    ["CO_FAMLI", "987654321", /10 digits/], ["CO_FAMLI", "12345678901", /10 digits/],
  ];
  for (const [agency, typed, words] of bad) {
    const answer = cleanStateAccount(agency, typed);
    assert.ok(!answer.ok, typed);
    assert.match(answer.message, words);
    if (typed) assert.ok(!answer.message.includes(typed), "the message does not repeat what was typed");
  }
  const ui = coUnemploymentReport({ stubs, year: 2027, quarter: 2, rates: RATES });
  assert.match(buildCoUiWageFile({ report: ui, employerAccountNumber: "0123-4569", people: SYNTHETIC_PEOPLE }).text, /^01234569,/);
  const famli = famliReport({ stubs, year: 2027, quarter: 2, employerSharePaid: false });
  const base = { report: famli, employerFein: "123456789", employerLegalName: "Synthetic", address: { street1: "1", city: "S", state: "CO", zip: "80000" }, submissionDate: "2027-07-20", people: SYNTHETIC_PEOPLE };
  assert.equal(buildFamliCsv({ ...base, employerFamliId: "123-456-7890" }).text.split("\r\n")[1].split(",")[9], "1234567890");
  assert.throws(() => buildFamliCsv({ ...base, employerFamliId: "123" }), /10 digits/);
});

test("Colorado FAMLI wage file: header row with the 35 columns", () => {
  const report = famliReport({ stubs, year: 2027, quarter: 2, employerSharePaid: false });
  const file = buildFamliCsv({
    report, employerFein: "123456789", employerLegalName: "Synthetic Clinic, LLC",
    address: { street1: "100 Synthetic Street", city: "Sampletown", state: "co", zip: "80000" },
    submissionDate: "2027-07-20", people: SYNTHETIC_PEOPLE,
  });
  const lines = file.text.trimEnd().split("\r\n");
  assert.equal(lines.length, 5);
  assert.equal(lines[0].split(",").length, 35);
  assert.equal(lines[0], FAMLI_CSV_COLUMNS.join(","));
  assert.equal(
    lines[1],
    `4,false,2027-04-01,2027-06-30,,,2027-07-20T00:00:00,${(report.totalPremiumDueCents / 100).toFixed(2)},123456789,,"Synthetic Clinic, LLC",,,,,,100 Synthetic Street,,,Sampletown,CO,80000,US,46720.00,${(report.totalPremiumDueCents / 100).toFixed(2)},${(report.totalPremiumDueCents / 100).toFixed(2)},false,123456789,Synthetic,A,Alpha,13520.00,13520.00,13520.00,58.12`,
  );
  assert.deepEqual(failed(file.checks), []);
  const empty = famliReport({ stubs, year: 2027, quarter: 1, employerSharePaid: false });
  assert.throws(() => buildFamliCsv({ report: empty, employerFein: "123456789", employerLegalName: "Synthetic", address: { street1: "1", city: "S", state: "CO", zip: "80000" }, submissionDate: "2027-04-20", people: [] }), /file a \$0 report by hand/);
});

test("Colorado state W-2 file: marked not confirmed; state record positions", () => {
  const w = w2Figures({ stubs, year: 2027, retirementBox12Code: "D" });
  const file = buildCdorEfw2({
    taxYear: 2027, draftLayoutFromYear: 2026, submitter: SYNTHETIC_SUBMITTER, employer: SYNTHETIC_EMPLOYER,
    coloradoAccountNumber: "12345678-0001",
    employees: w.employees.map((figures, i) => ({ figures, ...SYNTHETIC_PEOPLE[i], ...SYNTHETIC_ADDRESS })),
  });
  assert.equal(file.confirmed, false);
  assert.match(file.notes[0], /^NOT CONFIRMED/);
  const records = file.text.trimEnd().split("\r\n").map((r) => r.padEnd(512));
  assert.deepEqual(records.map((r) => r.slice(0, 2)), ["RA", "RE", "RS", "RS", "RS", "RS", "RF"]);
  const rs = records[3]; // synthetic-b
  const b = w.employees[1];
  assert.equal(field(rs, 3, 4), "08");
  assert.equal(field(rs, 10, 18), "234567891");
  assert.equal(field(rs, 49, 68), "BRAVO".padEnd(20));
  assert.equal(field(rs, 248, 267), "12345678".padEnd(20));
  assert.equal(field(rs, 274, 275), "08");
  assert.equal(field(rs, 276, 286), String(b.box16StateWagesCents).padStart(11, "0"));
  assert.equal(field(rs, 287, 297), String(b.box17StateIncomeTaxCents).padStart(11, "0"));
  assert.equal(b.box17StateIncomeTaxCents % 100, 0);
});

test("synthetic staff list is the one the fixtures use", () => {
  assert.deepEqual(SYNTHETIC_STAFF.map((s) => s.staffId), SYNTHETIC_PEOPLE.map((p) => p.staffId));
});

test("W-2 box 12 code TT counts only the federal overtime premium, not the Colorado-only one", () => {
  // Two paychecks. Each: regular 3,000.00, overtime base 120.00, federal premium 60.00, Colorado-only premium 25.00.
  const list = ["2027-05-14", "2027-05-28"].map((payday) =>
    makeStub({ staffId: "synthetic-a", payday, regularCents: 300_000, overtimeBaseCents: 12_000, overtimePremiumCents: 6_000, overtimePremiumCoCents: 2_500 }));
  const w = w2Figures({ stubs: list, year: 2027 });
  const a = w.employees[0];
  assert.equal(a.grossCents, 2 * 320_500); // the Colorado-only premium is still pay
  assert.equal(a.box1WagesCents, 2 * 320_500);
  assert.equal(a.qualifiedOvertimeCents, 2 * 6_000); // 120.00, not 170.00
  assert.deepEqual(a.box12, [{ code: "TT", cents: 12_000 }]);
  assert.deepEqual(w.w3.box12Totals, [{ code: "TT", cents: 12_000 }]);
  // Only Colorado-only overtime: no code TT at all.
  const coOnly = w2Figures({ stubs: [makeStub({ staffId: "synthetic-b", payday: "2027-05-14", regularCents: 300_000, overtimePremiumCoCents: 2_500 })], year: 2027 });
  assert.equal(coOnly.employees[0].qualifiedOvertimeCents, 0);
  assert.deepEqual(coOnly.employees[0].box12, []);
});

test("W-2 retirement box 12 code comes from the plan type on file, and can be overridden", () => {
  const list = [makeStub({ staffId: "synthetic-b", payday: "2027-05-14", regularCents: 240_000, retirementCents: 10_000 })];
  const info = (retirementPlanType: "401K" | "403B" | "SIMPLE_IRA" | null) =>
    [{ staffId: "synthetic-b", staffGroup: "SYNTHETIC", workersCompClass: null, retirementPlanType }];
  assert.deepEqual(w2Figures({ stubs: list, year: 2027, staff: info("401K") }).employees[0].box12, [{ code: "D", cents: 10_000 }]);
  assert.deepEqual(w2Figures({ stubs: list, year: 2027, staff: info("403B") }).employees[0].box12, [{ code: "E", cents: 10_000 }]);
  assert.deepEqual(w2Figures({ stubs: list, year: 2027, staff: info("SIMPLE_IRA") }).employees[0].box12, [{ code: "S", cents: 10_000 }]);
  // The configured code wins over the plan type.
  assert.deepEqual(w2Figures({ stubs: list, year: 2027, staff: info("401K"), retirementBox12Code: "AA" }).employees[0].box12, [{ code: "AA", cents: 10_000 }]);
  // No plan type and no code: flagged, never guessed.
  const none = w2Figures({ stubs: list, year: 2027, staff: info(null) });
  assert.deepEqual(none.employees[0].box12, []);
  assert.match(failed(none.checks).join(" "), /no box 12 code was given/);
});

test("Colorado unemployment report itemises base, support and solvency from the three paystub lines", () => {
  const r = coUnemploymentReport({ stubs, year: 2027, quarter: 2, rates: RATES });
  const q2 = stubs.filter((s) => quarterOf(s) === 2);
  // Chargeable wages for the quarter: 4 paydays x 11,680.00 = 46,720.00 (the base line's wages, counted once).
  assert.equal(r.chargeableWagesCents, 4_672_000);
  assert.equal(r.chargeableWagesCents, sum(q2, (s) => s.employerTaxes.find((l) => l.code === "CO_SUI_BASE")!.taxableWagesCents));
  assert.deepEqual(r.components.map((c) => [c.code, c.ratePerMillion, c.premiumCents]), [
    ["CO_SUI_BASE", 15300, 71_482], // 46,720.00 x 1.53% = 714.816 -> 714.82
    ["CO_SUI_SUPPORT", 1700, 7_942], // x 0.17% = 79.424 -> 79.42
    ["CO_SUI_SOLVENCY", 0, 0],
  ]);
  // What the paychecks accrued, line by line.
  assert.deepEqual(r.components.map((c) => c.onPaychecksCents), [
    sum(q2, (s) => tax(s, "CO_SUI_BASE")), sum(q2, (s) => tax(s, "CO_SUI_SUPPORT")), 0,
  ]);
  assert.equal(r.premiumOnPaychecksCents, r.components.reduce((t, c) => t + c.onPaychecksCents, 0));
  // Total: 46,720.00 x 1.70% = 794.24. The three stated parts add up to it exactly.
  assert.equal(r.premiumTotalCents, 79_424);
  assert.equal(r.premiumBaseCents + r.premiumSupportSurchargeCents + r.premiumSolvencySurchargeCents, 79_424);
  assert.deepEqual(failed(r.checks), []);

  // A support rate that is not what the paychecks used is caught on its own line, even when the total rate is unchanged.
  const swapped = coUnemploymentReport({ stubs, year: 2027, quarter: 2, rates: { ...RATES, base: rate(13600), support: rate(3400) } });
  assert.equal(swapped.premiumTotalCents, 79_424);
  assert.match(failed(swapped.checks).join(" "), /Base premium .* Support surcharge .*Check each rate in settings/);
  // A rate notice for another period is flagged.
  const stale = coUnemploymentReport({ stubs, year: 2027, quarter: 2, rates: { ...RATES, base: { ratePerMillion: 15300, effectiveFrom: "2026-01-01" } } });
  assert.match(failed(stale.checks).join(" "), /do not cover the whole quarter: base/);
  assert.throws(() => coUnemploymentReport({ stubs, year: 2027, quarter: 2, rates: { ...RATES, support: rate(-1) } }), /Unemployment rate "support"/);
});

test("1099-NEC from contract ContractorPayment: box 1 is the reportable pay, box 4 the backup withholding", () => {
  const contractors = ["synthetic-w1", "synthetic-w2"].map((contractorId) => ({ contractorId, reportable: true }));
  const payments = [
    // Billed 1,300.00 of which 300.00 is a reimbursement; 24% backup withholding on the 1,000.00 = 240.00; paid 1,060.00.
    contractorPayment("synthetic-w1", "2027-03-01", 130_000, { reportableCents: 100_000, backupWithholdingCents: 24_000, netCents: 106_000 }),
    contractorPayment("synthetic-w1", "2027-04-01", 50_000, { method: "CHECK", account: null }),
    // Card payments are the card company's to report, even with a bank payment beside them.
    contractorPayment("synthetic-w2", "2027-03-01", 400_000, { method: "CARD_OR_PAYMENT_APP", account: null }),
    contractorPayment("synthetic-w2", "2027-03-02", 30_000),
  ];
  const list = nec1099List({ payments, contractors, year: 2027 });
  assert.deepEqual(list.rows, [
    {
      contractorId: "synthetic-w1", box1NonemployeeCompensationCents: 150_000, box4FederalIncomeTaxWithheldCents: 24_000,
      formRequired: true, reason: "Federal tax was withheld, so a form is needed whatever the amount.",
    },
    {
      contractorId: "synthetic-w2", box1NonemployeeCompensationCents: 30_000, box4FederalIncomeTaxWithheldCents: 0,
      formRequired: false, reason: "Paid $300.00, which is under $2,100.00.",
    },
  ]);
  assert.equal(list.totalBox1Cents, 150_000);
  assert.equal(list.totalBox4Cents, 24_000);
  assert.deepEqual(failed(list.checks), []);
  assert.throws(
    () => nec1099List({ payments: [contractorPayment("synthetic-w1", "2027-03-01", 100, { backupWithholdingCents: -1 })], contractors, year: 2027 }),
    /whole cents, zero or more/,
  );
});

test("1099-NEC: a payment that was never sent is not counted", () => {
  const contractors = [{ contractorId: "synthetic-w1", reportable: true }];
  const payments = [
    { ...contractorPayment("synthetic-w1", "2027-03-01", 200_000), sentOn: "2027-03-01" },
    { ...contractorPayment("synthetic-w1", "2027-04-01", 50_000), sentOn: null },
  ];
  const list = nec1099List({ payments, contractors, year: 2027 });
  assert.equal(list.rows[0].box1NonemployeeCompensationCents, 200_000);
  assert.equal(list.formsRequired, 0);
  assert.match(failed(list.checks).join(" "), /synthetic-w1 \(payday 2027-04-01\).*not marked as sent/);
});

test("W-2: Denver occupational tax is shown with its amount as a question for the CPA, and put in no box", () => {
  const withTax = stubs.map((s, i) => (s.staffId === "synthetic-a" && i % 2 === 0 ? { ...s, employeeTaxes: s.employeeTaxes.map((t) => (t.code === "DEN_OPT_EE" ? { ...t, cents: 575 } : t)) } : s));
  const taken = withTax.flatMap((s) => s.employeeTaxes).filter((t) => t.code === "DEN_OPT_EE").reduce((t, l) => t + l.cents, 0);
  assert.ok(taken > 0);
  const w = w2Figures({ stubs: withTax, year: 2027, retirementBox12Code: "D" });
  const plain = w2Figures({ stubs, year: 2027, retirementBox12Code: "D" });
  assert.deepEqual([w.denverOccupationalTaxCents, w.employees.map((e) => e.denverOccupationalTaxCents)], [taken, w.employees.map((e) => (e.staffId === "synthetic-a" ? taken : 0))]);
  assert.deepEqual(w.w3, plain.w3, "no box or total changes");
  assert.deepEqual(w.employees.map((e) => e.box14), plain.employees.map((e) => e.box14));
  assert.ok(w.notes.some((n) => /Ask the CPA.*Denver/.test(n) && n.includes(`$${(taken / 100).toFixed(2)}`)));
  assert.ok(!plain.notes.some((n) => /Denver/.test(n)));
});
