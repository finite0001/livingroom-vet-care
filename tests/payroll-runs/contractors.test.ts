// Synthetic data. US and non-US contractors.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPaymentBatch } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import { planNonUsContractorPay, planUsContractorPay } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import type { NonUsContractorPayInput, UsContractor, UsContractorPayInput } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { CALENDAR, codes, TODAY } from "./helpers.ts";

function contractor(over: Partial<UsContractor> = {}): UsContractor {
  return { contractorId: "synthetic-contractor-1", label: "Synthetic Contractor 1", w9OnFile: true, tinStatus: "OK", isCorporation: false, gaveSocialSecurityNumber: true, paidYearToDateCents: 0, reportedOrWithheldLastYear: true, firstWorkDate: "2027-06-01", newHireReported: false, ...over };
}

function us(over: Partial<UsContractorPayInput> = {}): UsContractorPayInput {
  return {
    contractor: contractor(),
    lines: [
      { kind: "HOURLY", hours: 7.5, rateCents: 8000 },
      { kind: "FLAT", cents: 300_00 },
      { kind: "BONUS", cents: 50_00 },
      { kind: "REIMBURSEMENT", cents: 42_10, receiptsOnFile: true },
    ],
    paymentId: "synthetic-bill-1",
    destination: { method: "ACH", account: { accountId: "synthetic-account-9", last4: "0000", fingerprint: "synthetic-fingerprint" } },
    today: TODAY, paymentSpeed: { method: "ACH", bankingDaysNeeded: 1 }, bankCalendar: CALENDAR,
    ...over,
  };
}

test("US contractor: hourly, flat, bonus and expenses; nothing withheld; ready for the payments module", () => {
  const plan = planUsContractorPay(us());
  assert.equal(plan.ok, true);
  assert.equal(plan.grossCents, 600_00 + 300_00 + 50_00 + 42_10);
  assert.equal(plan.reportableCents, 950_00); // expenses with receipts do not count toward the 1099
  assert.equal(plan.backupWithholdingCents, 0);
  assert.equal(plan.netCents, 992_10);
  assert.equal(plan.payInputs.length, 0);
  assert.equal(plan.applies.payrollTaxes, false);
  const batch = buildPaymentBatch({ runId: "synthetic-run-c1", stubs: [], staff: [], contractorPayments: [plan.payment!], taxDeposits: [] });
  assert.equal(batch.ok && batch.batch.totals.contractorCents, 992_10);
  // Colorado new-hire reporting includes contractors who give a Social Security number.
  const report = plan.afterwards.find((t) => t.kind === "NEW_HIRE_REPORT")!;
  assert.equal(report.dueBy, "2027-06-21");
  assert.ok(!planUsContractorPay(us({ contractor: contractor({ gaveSocialSecurityNumber: false }) })).afterwards.some((t) => t.kind === "NEW_HIRE_REPORT"));
});

test("US contractor: no W-9 blocks; paying anyway takes backup withholding", () => {
  const blocked = planUsContractorPay(us({ contractor: contractor({ w9OnFile: false, tinStatus: "MISSING" }) }));
  assert.deepEqual(codes(blocked.blocks), ["NO_W9"]);
  assert.equal(blocked.payment, null);
  const anyway = planUsContractorPay(us({ contractor: contractor({ w9OnFile: false, tinStatus: "MISSING" }), payWithoutW9: true }));
  assert.equal(anyway.ok, true);
  assert.equal(anyway.backupWithholdingCents, 228_00); // 24% of the 950.00 reportable part
  assert.equal(anyway.netCents, 992_10 - 228_00);
  assert.equal(anyway.payment!.netCents, 764_10);
  assert.deepEqual([anyway.payment!.grossCents, anyway.payment!.reportableCents, anyway.payment!.backupWithholdingCents], [992_10, 950_00, 228_00]);
  // The payments module sends the net and says the held-back tax is a Form 945 deposit.
  const paid = buildPaymentBatch({ runId: "synthetic-run-c2", stubs: [], staff: [], contractorPayments: [anyway.payment!], taxDeposits: [] });
  assert.equal(paid.ok && paid.batch.totals.contractorCents, 764_10);
  assert.ok(paid.ok && paid.notes.some((n) => /Form 945/.test(n)));
  assert.equal(anyway.applies.fitMethod, "BACKUP");
  assert.ok(anyway.afterwards.some((t) => t.forms.includes("Form 945")));
});

test("US contractor: an IRS notice triggers backup withholding even with a W-9", () => {
  for (const tinStatus of ["IRS_SAYS_WRONG", "IRS_SAYS_WITHHOLD", "MISSING"] as const) {
    const plan = planUsContractorPay(us({ contractor: contractor({ tinStatus }), lines: [{ kind: "FLAT", cents: 333_33 }] }));
    assert.equal(plan.ok, true);
    assert.equal(plan.backupWithholdingCents, 80_00); // 24% of 333.33 = 79.9992, rounded
    assert.ok(codes(plan.warnings).includes("BACKUP_WITHHOLDING"));
    assert.ok(plan.afterwards.some((t) => t.kind === "FILING" && t.forms.includes("Form 1099-NEC")));
  }
});

test("backup withholding starts with the payment that reaches the yearly amount, on all of that payment", () => {
  const pay = (cents: number, ytd: number, last: boolean | null | undefined) => planUsContractorPay(us({ contractor: contractor({ tinStatus: "MISSING", paidYearToDateCents: ytd, reportedOrWithheldLastYear: last }), lines: [{ kind: "FLAT", cents }] }));
  // Below $2,100 for the year and nothing reported last year: nothing is held back.
  const below = pay(1000_00, 1099_99, false);
  assert.equal(below.ok, true);
  assert.deepEqual([below.backupWithholdingCents, below.netCents], [0, 1000_00]);
  assert.ok(codes(below.warnings).includes("BACKUP_WITHHOLDING_LATER"));
  // The crossing payment: 24% of the entire payment, not of the part above, and nothing for the earlier $1,100.
  assert.equal(pay(1000_00, 1100_00, false).backupWithholdingCents, 240_00);
  assert.equal(pay(100_00, 2500_00, false).backupWithholdingCents, 24_00);
  // Reported or withheld last year: from the first dollar.
  assert.equal(pay(100_00, 0, true).backupWithholdingCents, 24_00);
  // Not known: stopped where it matters, and only there.
  for (const last of [null, undefined]) {
    const unknown = pay(100_00, 0, last);
    assert.deepEqual(codes(unknown.blocks), ["LAST_YEAR_UNKNOWN"]);
    assert.equal(unknown.payment, null);
    assert.ok(unknown.questions.some((q) => q.id === "reportedOrWithheldLastYear"));
    assert.equal(pay(1000_00, 1100_00, last).backupWithholdingCents, 240_00);
  }
});

test("US contractor: running total against the 2027 Form 1099-NEC threshold", () => {
  const flat = (cents: number, ytd: number, over: Partial<UsContractor> = {}) => planUsContractorPay(us({ contractor: contractor({ paidYearToDateCents: ytd, ...over }), lines: [{ kind: "FLAT", cents }] }));
  const under = flat(500_00, 1599_99);
  assert.deepEqual([under.yearToDate!.afterCents, under.yearToDate!.crossesThreshold, under.yearToDate!.form1099Expected], [2099_99, false, false]);
  assert.equal(under.yearToDate!.thresholdCents, 2100_00);
  const crossing = flat(500_00, 1600_00);
  assert.deepEqual([crossing.yearToDate!.crossesThreshold, crossing.yearToDate!.form1099Expected], [true, true]);
  assert.ok(codes(crossing.warnings).includes("REACHED_1099_THRESHOLD"));
  assert.ok(crossing.afterwards.some((t) => t.forms.includes("Form 1099-NEC")));
  const already = flat(500_00, 5000_00);
  assert.deepEqual([already.yearToDate!.crossesThreshold, already.yearToDate!.form1099Expected], [false, true]);
  assert.ok(!codes(already.warnings).includes("REACHED_1099_THRESHOLD"));
  // Expenses without receipts count toward the total.
  const noReceipts = planUsContractorPay(us({ contractor: contractor({ paidYearToDateCents: 2000_00 }), lines: [{ kind: "REIMBURSEMENT", cents: 100_00, receiptsOnFile: false }] }));
  assert.equal(noReceipts.yearToDate!.crossesThreshold, true);
  assert.match(flat(500_00, 1600_00, { isCorporation: true }).warnings.find((w) => w.code === "REACHED_1099_THRESHOLD")!.fix ?? "", /corporation/);
});

test("US contractor: blocks a missing bank account, a bad line and a payday the bank cannot meet", () => {
  assert.deepEqual(codes(planUsContractorPay(us({ destination: { method: "ACH", account: null } })).blocks), ["NO_ACCOUNT"]);
  assert.deepEqual(codes(planUsContractorPay(us({ lines: [{ kind: "FLAT", cents: 0 }] })).blocks), ["BAD_AMOUNT"]);
  assert.deepEqual(codes(planUsContractorPay(us({ payday: TODAY })).blocks), ["PAYDAY_TOO_SOON"]);
});

function abroad(over: Partial<NonUsContractorPayInput> = {}): NonUsContractorPayInput {
  return {
    contractor: { contractorId: "synthetic-contractor-2", label: "Synthetic Contractor 2", w8OnFile: "W-8BEN" },
    allWorkDoneOutsideUs: "YES", amountMinorUnits: 1200_00, currency: "CAD", feePayer: "CLINIC",
    transferService: "Synthetic Transfer Service", paymentId: "synthetic-bill-2", today: TODAY,
    ...over,
  };
}

test("non-US contractor: an international transfer instruction, no withholding, no 1099", () => {
  const plan = planNonUsContractorPay(abroad());
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.transfer, { paymentId: "synthetic-bill-2", contractorId: "synthetic-contractor-2", payeeName: "Synthetic Contractor 2", amountMinorUnits: 1200_00, currency: "CAD", feePayer: "CLINIC", service: "Synthetic Transfer Service", sendOn: TODAY, memo: "Contractor payment, work done outside the US" });
  assert.equal(plan.payInputs.length, 0);
  assert.ok(plan.afterwards.some((t) => t.kind === "INTERNATIONAL_TRANSFER"));
  assert.ok(plan.afterwards.some((t) => /No Form 1099/.test(t.what)));
  assert.ok(!plan.afterwards.some((t) => t.forms.includes("Form 1099-NEC")));
});

test("non-US contractor: work in the US, or not sure, is blocked and sent to the CPA", () => {
  for (const answer of ["NO", "UNSURE"] as const) {
    const plan = planNonUsContractorPay(abroad({ allWorkDoneOutsideUs: answer }));
    assert.deepEqual(codes(plan.blocks), ["US_SOURCE_PAY"]);
    assert.match(plan.blocks[0].message, /US-source income.*30%.*Form 1042 and Form 1042-S/);
    assert.match(plan.blocks[0].fix ?? "", /CPA/);
    assert.equal(plan.transfer, null);
  }
});

test("non-US contractor: blocks a missing W-8, no transfer service, and a bad currency or amount", () => {
  assert.deepEqual(codes(planNonUsContractorPay(abroad({ contractor: { contractorId: "synthetic-contractor-2", label: "Synthetic Contractor 2", w8OnFile: null } })).blocks), ["NO_W8"]);
  assert.deepEqual(codes(planNonUsContractorPay(abroad({ transferService: null })).blocks), ["NO_TRANSFER_SERVICE"]);
  assert.deepEqual(codes(planNonUsContractorPay(abroad({ currency: "dollars", amountMinorUnits: 0 })).blocks), ["BAD_AMOUNT", "BAD_CURRENCY"]);
  assert.equal(planNonUsContractorPay(abroad({ contractor: { contractorId: "synthetic-contractor-3", label: "Synthetic Company", w8OnFile: "W-8BEN-E" } })).ok, true);
});

test("US contractor: payments approved but not sent yet count toward the yearly amount", () => {
  const pay = (pending: { payday: string; reportableCents: number }[], paid = 0) => planUsContractorPay(us({
    contractor: contractor({ tinStatus: "MISSING", paidYearToDateCents: paid, pendingPayments: pending, reportedOrWithheldLastYear: false }),
    lines: [{ kind: "FLAT", cents: 1500_00 }], payday: "2027-06-18",
  }));
  assert.equal(pay([]).backupWithholdingCents, 0);
  // An earlier payday, or the same one approved first, comes before this payment.
  for (const payday of ["2027-06-11", "2027-06-18"]) {
    const plan = pay([{ payday, reportableCents: 600_00 }]);
    assert.equal(plan.backupWithholdingCents, 360_00, payday);
    assert.deepEqual([plan.yearToDate!.beforeCents, plan.yearToDate!.afterCents], [600_00, 2100_00]);
  }
  assert.equal(pay([{ payday: "2027-06-11", reportableCents: 599_99 }]).backupWithholdingCents, 0);
  assert.equal(pay([{ payday: "2027-06-11", reportableCents: 300_00 }], 300_00).backupWithholdingCents, 360_00);
  // A later payday comes after it, and another year is another total.
  assert.equal(pay([{ payday: "2027-06-25", reportableCents: 600_00 }, { payday: "2026-12-31", reportableCents: 600_00 }]).backupWithholdingCents, 0);
  assert.deepEqual(codes(pay([{ payday: "2027-06-11", reportableCents: -1 }]).blocks), ["BAD_AMOUNT"]);
});
