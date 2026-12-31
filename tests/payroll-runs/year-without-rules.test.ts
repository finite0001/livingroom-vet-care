// On January 5, 2028 the app has no 2028 rules yet. Nothing a screen calls may throw. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { planExternalPay } from "../../supabase/functions/_shared/payroll/runs/external.ts";
import { planExtraPayRun } from "../../supabase/functions/_shared/payroll/runs/extra.ts";
import { planFinalPay } from "../../supabase/functions/_shared/payroll/runs/final.ts";
import { planFirstPay } from "../../supabase/functions/_shared/payroll/runs/firstpay.ts";
import { planNonUsContractorPay, planUsContractorPay } from "../../supabase/functions/_shared/payroll/runs/contractors.ts";
import { planOffCycleRun } from "../../supabase/functions/_shared/payroll/runs/offcycle.ts";
import { planRegularRun, planSkipRun } from "../../supabase/functions/_shared/payroll/runs/regular.ts";
import { availableRunKinds, mistakeOptions, planReissue, planUnderpaidFix } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import type { RunPlan } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { bankCalendar } from "../../supabase/functions/_shared/payroll/server/calendar.ts";

const calendar = bankCalendar();
const person = { staffId: "synthetic-1", label: "Synthetic Person", profile: null as never, yearToDate: null as never, regularDeductions: [] };
const employer = null as never;
const work = { periodStart: "2027-12-13", periodEnd: "2027-12-26", regular: false };
const run = { runId: "run-1", payday: "2027-12-30", journalPosted: true, taxDepositsPaid: false, paymentStatuses: ["SUBMITTED" as const] };
const contractor = { contractorId: "c-1", label: "Synthetic Contractor", w9OnFile: true, tinStatus: "OK" as const, isCorporation: false, gaveSocialSecurityNumber: false, paidYearToDateCents: 0, firstWorkDate: null, newHireReported: false };

for (const [today, year] of [["2028-01-05", "2028"], ["2026-12-15", "2026"]]) {
  const pay = { today, payday: null, paymentSpeed: { method: "CHECK" as const }, bankCalendar: calendar };
  const planners: Record<string, () => RunPlan> = {
    usContractor: () => planUsContractorPay({ ...pay, contractor, lines: [], paymentId: "x", destination: { method: "CHECK", account: null } }),
    nonUsContractor: () => planNonUsContractorPay({ contractor: { contractorId: "c-1", label: "Synthetic Contractor", w8OnFile: null } as never, allWorkDoneOutsideUs: "YES", amountMinorUnits: 100, currency: "USD", feePayer: "CLINIC", transferService: null, paymentId: "x", today } as never),
    offCycle: () => planOffCycleRun({ ...pay, reason: "OTHER", otherType: "MISSED_WAGES", people: [], workPeriod: { ...work, periodStart: "2026-12-01", periodEnd: "2026-12-14" }, employer }),
    extra: () => planExtraPayRun({ ...pay, payType: "BONUS", discretionary: true, workPeriod: { ...work, periodStart: "2026-12-01", periodEnd: "2026-12-14" }, people: [], employer }),
    final: () => planFinalPay({ ...pay, person, separation: "EMPLOYER_ENDED", lastDayWorked: today, nextRegularPayday: today, periodStart: today, periodEnd: today, unpaidEarnings: [], vacation: null, reimbursementCents: 0, employer } as never),
    first: () => planFirstPay({ person, startDate: today, periodStart: today, periodEnd: today, payday: today, pay: { kind: "HOURLY", earnings: [] }, employer } as never),
    regular: () => planRegularRun({ periodStart: today, periodEnd: today, payday: today, staff: [], employer } as never),
  };
  for (const [name, make] of Object.entries(planners)) {
    test(`${name}: a payday in ${year} is a plain block, not an error`, () => {
      const plan = make();
      assert.equal(plan.ok, false);
      const block = plan.blocks.find((b) => b.code === "TAX_YEAR_NOT_READY");
      assert.ok(block, JSON.stringify(plan.blocks));
      assert.match(block.message, new RegExp(`${year} tax tables and pay rules have not been added yet`));
      assert.ok(block.fix);
      assert.equal(plan.payday, today, "the screen still gets a day to show");
    });
  }
}

test("skipping, recording outside pay and sending pay again do not throw either", () => {
  const today = "2028-01-05";
  planSkipRun({ periodStart: today, periodEnd: today, reason: "", work: [] } as never);
  const outside = planExternalPay({ person, payday: today, periodStart: today, periodEnd: today, reason: "HAND_WRITTEN_CHECK", reference: "1", recordId: "r", runId: "x", earnings: [], deductions: [], employeeTaxesWithheld: [], netPaidCents: 0, reimbursementCents: 0, taxesAlreadyDeposited: false, employer } as never);
  assert.equal(outside.ok, false);
  // No tax is worked out for a payment sent again, so the old year's rules are enough.
  const again = planReissue({ run, requests: [], today, payday: null, paymentSpeed: { method: "CHECK" }, bankCalendar: calendar });
  assert.ok(!again.blocks.some((b) => b.code === "TAX_YEAR_NOT_READY"));
  const under = planUnderpaidFix({ run, fixes: [], correctionRunId: "f", filed: { quarters: [], years: [] }, today, payday: null, paymentSpeed: { method: "CHECK" }, bankCalendar: calendar });
  assert.ok(under.blocks.some((b) => b.code === "TAX_YEAR_NOT_READY"), "the difference would be paid in 2028");
});

test("menu in January 2028: old paydays stay open, new ones say why not", () => {
  const context = {
    today: "2028-01-05", payday: "2028-01-07", setupComplete: false, setupMissing: ["Colorado unemployment rate"], activeStaffCount: 2, scheduledRunOpen: true, openPeriodHasUnpaidWork: false,
    unsentApprovedRunCount: 0, sentRunCount: 1, usContractorCount: 1, nonUsContractorCount: 1, internationalTransferServiceSetUp: true,
  };
  const open = (c: typeof context) => availableRunKinds(c).filter((o) => o.available).map((o) => o.kind);
  assert.deepEqual(open(context), ["FIX_MISTAKE"], "setup for a year without rules cannot hold up a fix to an old payday");
  assert.deepEqual(open({ ...context, setupComplete: true }), ["FIX_MISTAKE", "EXTERNAL_PAY", "SKIP"]);
  assert.ok(availableRunKinds(context).every((o) => o.available || (o.blockedReason && o.fix)));
  const fixes = mistakeOptions({ unsentApprovedRunCount: 0, sentRunCount: 1, waitingPaymentCount: 1, today: "2028-01-05" });
  assert.deepEqual(fixes.filter((o) => o.available).map((o) => o.mistake), ["OVERPAID", "WRONG_PAYMENT_DETAILS", "REVERSE_SENT", "REVERSE_UNPAID"]);
  assert.match(fixes[0].blockedReason!, /2028 tax tables/);
});
