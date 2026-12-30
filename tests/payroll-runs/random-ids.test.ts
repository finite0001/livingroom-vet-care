// Synthetic data. The database refuses text that looks like a Social Security number. A random id can look like one
// by chance, so no id may reach that text. The patterns are read from the migrations, so they stay the same as the SQL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import {
  hadIncomeTaxWithheld, planCancelRun, planExternalPay, planExtraPayRun, planFinalPay, planFirstPay, planNonUsContractorPay, planOffCycleRun, planOverpaidFix,
  planRegularRun, planReissue, planReverseRun, planUnderpaidFix, planUsContractorPay, priorRegularFrom, calculatePlanned,
} from "../../supabase/functions/_shared/payroll/runs/index.ts";
import type { ContractorLine, FixPlan, PlannedPay } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import type { PayResult } from "../../supabase/functions/_shared/payroll/contract.ts";
import { CALENDAR, EMPLOYER, history, staff, TODAY } from "./helpers.ts";

const BAD_ID = "c1320097-5699-45d4-8889-b8a5921a1341";
const folder = new URL("../../supabase/migrations/", import.meta.url);
const sql = readdirSync(folder).filter((f) => /^2026122718\d{4}_/.test(f)).map((f) => readFileSync(new URL(f, folder), "utf8")).join("\n");
/** Every pattern in the payroll migrations that finds a Social Security number written 3-2-4. */
const PATTERNS = [...new Set([...sql.matchAll(/'([^'\n]*\[0-9\]\{3\}[^'\n]*\[0-9\]\{2\}[^'\n]*\[0-9\]\{4\}[^'\n]*)'/g)].map((m) => m[1]))]
  // Those that also refuse any four or five digits are only for notes a person types, where even a date is refused.
  .filter((p) => !/^\[0-9\]\{[45]\}\|/.test(p))
  .map((p) => new RegExp(p));
const refused = (text: string) => PATTERNS.some((p) => p.test(text));

function us(paymentId: string, lines: ContractorLine[] = [{ kind: "FLAT", cents: 500_00 }], tinStatus: "OK" | "IRS_SAYS_WITHHOLD" = "OK") {
  const plan = planUsContractorPay({
    contractor: {
      contractorId: randomUUID(), label: "Synthetic Contractor 1", w9OnFile: true, tinStatus, isCorporation: false, gaveSocialSecurityNumber: false,
      paidYearToDateCents: 0, reportedOrWithheldLastYear: false, firstWorkDate: "2027-05-24", newHireReported: true,
    },
    lines, paymentId, destination: { method: "CHECK", account: null }, today: TODAY, paymentSpeed: { method: "CHECK" }, bankCalendar: CALENDAR,
  });
  assert.ok(plan.payment, JSON.stringify(plan.blocks));
  return plan.payment;
}
function abroad(paymentId: string) {
  const plan = planNonUsContractorPay({
    contractor: { contractorId: randomUUID(), label: "Synthetic Contractor 2", w8OnFile: "W-8BEN" },
    allWorkDoneOutsideUs: "YES", amountMinorUnits: 1200_00, currency: "CAD", feePayer: "CLINIC", transferService: "Synthetic Transfer Service", paymentId, today: TODAY,
  });
  assert.ok(plan.transfer, JSON.stringify(plan.blocks));
  return plan.transfer;
}

test("the patterns are found in the migrations, and they match the id that failed", () => {
  assert.ok(PATTERNS.length >= 2, String(PATTERNS));
  assert.ok(refused(`Contractor payment ${BAD_ID}`));
  assert.ok(refused("123-45-6789"));
});

test("a US contractor payment whose id looks like a Social Security number can be saved", () => {
  const p = us(BAD_ID);
  assert.equal(refused(p.displayName + p.memo), false, p.memo);
  assert.doesNotMatch(p.memo, /\d/);
  assert.equal(p.paymentId, BAD_ID);
});

test("a payment abroad whose id looks like a Social Security number can be saved", () => {
  const t = abroad(BAD_ID);
  assert.equal(refused(t.payeeName + t.memo), false, t.memo);
  assert.doesNotMatch(t.memo, /\d/);
  assert.equal(t.paymentId, BAD_ID);
});

test("a note the person typed is kept, so it is still checked", () => {
  assert.equal(us(BAD_ID, [{ kind: "FLAT", cents: 500_00, memo: " Relief shifts " }, { kind: "BONUS", cents: 50_00 }]).memo, "Contractor payment: Relief shifts");
  assert.ok(refused(us(BAD_ID, [{ kind: "FLAT", cents: 500_00, memo: "for 123-45-6789" }]).memo));
  // Two notes never join into one number.
  assert.equal(refused(us(BAD_ID, [{ kind: "FLAT", cents: 500_00, memo: "123" }, { kind: "BONUS", cents: 50_00, memo: "456789" }]).memo), false);
});

test("thousands of random ids: no kind of run is refused", () => {
  const texts = (r: PayResult) => [...r.warnings, ...r.deductions.map((d) => d.label)];
  const planned = (plan: { payInputs: PlannedPay[]; blocks: unknown[] }) => {
    assert.ok(plan.payInputs.length > 0, JSON.stringify(plan.blocks));
    return plan.payInputs.flatMap((p) => texts(calculatePlanned(p)));
  };
  const fixed = (plan: FixPlan) => {
    assert.ok(plan.ok, JSON.stringify(plan.blocks));
    return [...plan.records.flatMap((r) => texts(r.stub)), ...plan.payInputs.flatMap((p) => texts(calculatePlanned(p))), ...[...plan.payToStaff, ...plan.recoverFromStaff].map((m) => `${m.label}${m.memo}`), ...plan.reissues.map((m) => m.memo)];
  };
  const pay = { periodStart: "2027-05-24", periodEnd: "2027-06-06", payday: "2027-06-11", employer: EMPLOYER };
  const work = { periodStart: pay.periodStart, periodEnd: pay.periodEnd, regular: true };
  const check = { method: "CHECK" as const };
  const runs = 400;
  let ids = 0;
  const id = () => (ids++, randomUUID());
  const kinds: Record<string, () => string[]> = {
    US_CONTRACTOR: () => { const p = us(id(), undefined, ids % 2 ? "OK" : "IRS_SAYS_WITHHOLD"); return [p.displayName + p.memo]; },
    NON_US_CONTRACTOR: () => { const t = abroad(id()); return [t.payeeName + t.memo]; },
    REGULAR: () => planned(planRegularRun({ ...pay, staff: [{ ...staff(id()), earnings: [{ kind: "REGULAR", hours: 80, cents: 2000_00 }], reimbursementCents: 0 }] })),
    OFF_CYCLE: () => planned(planOffCycleRun({
      reason: "OTHER", otherType: "MISSED_WAGES", people: [{ ...staff(id()), earnings: [{ kind: "REGULAR", hours: 40, cents: 1000_00 }], reimbursementCents: 0 }],
      workPeriod: work, today: TODAY, paymentSpeed: check, bankCalendar: CALENDAR, employer: EMPLOYER,
    })),
    EXTRA_PAY: () => {
      const last = history([2000_00])[0].stub;
      return planned(planExtraPayRun({
        payType: "BONUS", discretionary: true, workPeriod: work, today: TODAY, paymentSpeed: check, bankCalendar: CALENDAR, employer: EMPLOYER,
        people: [{ ...staff(id()), amount: { kind: "GROSS", cents: 1000_00 }, lastRegularPay: priorRegularFrom(last), incomeTaxWithheldFromRegularWagesThisOrLastYear: hadIncomeTaxWithheld([last]), earnsOvertime: false }],
      }));
    },
    FINAL_PAY: () => planned(planFinalPay({
      person: staff(id()), separation: "EMPLOYER_ENDED", lastDayWorked: TODAY, today: TODAY, nextRegularPayday: "2027-06-11", periodStart: "2027-05-24", periodEnd: TODAY,
      unpaidEarnings: [{ kind: "REGULAR", hours: 44, cents: 880_00 }], vacation: { hours: 12.5, hourlyRateCents: 2000 }, reimbursementCents: 0, employer: EMPLOYER, paymentSpeed: check, bankCalendar: CALENDAR,
    })),
    FIRST_PAY: () => planned(planFirstPay({ ...pay, person: staff(id()), startDate: "2027-06-02", newHireReported: false, pay: { kind: "SALARY", periodSalaryCents: 2500_00 } })),
    EXTERNAL_PAY: () => {
      const dates = { payday: "2027-05-28", periodStart: "2027-05-10", periodEnd: "2027-05-23" };
      const person = staff(id());
      const earnings = [{ kind: "REGULAR" as const, hours: 72, cents: 1800_00 }];
      const figured = calculatePay({ staffId: person.staffId, ...dates, earnings, deductions: [], reimbursementCents: 0, yearToDate: person.yearToDate, profile: person.profile, employer: EMPLOYER, supplemental: null, denverOpt: null });
      const plan = planExternalPay({
        ...dates, reason: "HAND_WRITTEN_CHECK", person, earnings, deductions: [], reimbursementCents: 0, employeeTaxesWithheld: figured.employeeTaxes.map((l) => ({ code: l.code, cents: l.cents })),
        netPaidCents: figured.netCents, employer: EMPLOYER, recordId: id(), runId: id(), taxesAlreadyDeposited: false, reference: "Synthetic check 0001",
      });
      assert.ok(plan.record, JSON.stringify(plan.blocks));
      return texts(plan.record);
    },
    FIX_MISTAKE: () => {
      const [p] = history([2000_00]);
      const original = { ...p, stub: { ...p.stub, stubId: id(), runId: id() } };
      const run = { runId: original.stub.runId, payday: original.stub.payday, journalPosted: true, taxDepositsPaid: false, paymentStatuses: ["SETTLED" as const] };
      const base = { run, correctionRunId: id(), filed: { quarters: [], years: [] }, today: TODAY };
      const now = (cents: number) => ({ ...p.input, earnings: [{ kind: "REGULAR" as const, hours: null, cents }] });
      const whole = { ...base, paychecks: [original], laterByStaff: {}, reason: "Synthetic" };
      const again = { stub: original.stub, label: "Synthetic Person 1", originalStatus: "RETURNED" as const, moneyReachedPerson: "NO" as const, newMethod: "CHECK" as const, newAccount: null, reissueNumber: 1 };
      return [
        ...fixed(planUnderpaidFix({ ...base, fixes: [{ original, corrected: now(2300_00), later: [] }], paymentSpeed: check, bankCalendar: CALENDAR })),
        ...fixed(planOverpaidFix({ ...base, fix: { original, corrected: now(1700_00), later: [] }, method: "REPAYMENT", repaymentDate: "2027-06-15" })),
        ...fixed(planReissue({ run: { ...run, paymentStatuses: ["RETURNED"] }, requests: [again], today: TODAY, paymentSpeed: check, bankCalendar: CALENDAR })),
        ...fixed(planCancelRun({ ...whole, run: { ...run, paymentStatuses: ["APPROVED"] } })),
        ...fixed(planReverseRun(whole)),
      ];
    },
  };
  for (const [kind, build] of Object.entries(kinds)) {
    for (let i = 0; i < runs; i++) for (const text of build()) assert.equal(refused(text), false, `${kind}: ${text}`);
  }
  assert.ok(ids >= 4000, String(ids));
});
