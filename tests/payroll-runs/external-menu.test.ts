// Synthetic data. Pay recorded from outside the system, and the menu.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import { availableRunKinds, deductionReadiness, mistakeOptions, planExternalPay } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import type { ExternalPayInput, MenuContext } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { codes, EMPLOYER, payInput, staff } from "./helpers.ts";

const figured = calculatePay(payInput(1800_00, { payday: "2027-05-28", periodStart: "2027-05-10", periodEnd: "2027-05-23" }));

function external(over: Partial<ExternalPayInput> = {}): ExternalPayInput {
  return {
    reason: "HAND_WRITTEN_CHECK", person: staff(), payday: "2027-05-28", periodStart: "2027-05-10", periodEnd: "2027-05-23",
    earnings: [{ kind: "REGULAR", hours: 72, cents: 1800_00 }], deductions: [], reimbursementCents: 0,
    employeeTaxesWithheld: figured.employeeTaxes.map((l) => ({ code: l.code, cents: l.cents })),
    netPaidCents: figured.netCents, employer: EMPLOYER,
    recordId: "synthetic-record-1", runId: "synthetic-external-1", taxesAlreadyDeposited: false, reference: "Synthetic check 0001",
    ...over,
  };
}

test("external pay: recorded for totals and filings, no payment created", () => {
  const plan = planExternalPay(external());
  assert.equal(plan.ok, true);
  assert.equal(plan.createsPayment, false);
  assert.equal(plan.payInputs.length, 0);
  assert.equal(plan.record!.netCents, figured.netCents);
  assert.deepEqual(plan.record!.employerTaxes, figured.employerTaxes);
  assert.equal(plan.differences.length, 0);
  assert.ok(!plan.afterwards.some((t) => t.kind === "PAY_STAFF"));
  assert.ok(plan.afterwards.some((t) => t.kind === "TAX_DEPOSIT"));
});

test("external pay: amounts that differ from the engine are kept as entered and flagged", () => {
  const taxes = figured.employeeTaxes.map((l) => ({ code: l.code, cents: l.code === "FIT" ? l.cents + 10_00 : l.cents }));
  const plan = planExternalPay(external({ employeeTaxesWithheld: taxes, netPaidCents: figured.netCents - 10_00, taxesAlreadyDeposited: true }));
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.differences.map((d) => [d.code, d.enteredCents - d.figuredCents]), [["FIT", 10_00]]);
  assert.equal(plan.record!.employeeTaxes.find((l) => l.code === "FIT")!.cents, figured.employeeTaxes.find((l) => l.code === "FIT")!.cents + 10_00);
  assert.ok(codes(plan.warnings).includes("DIFFERS_FROM_FIGURED"));
  assert.ok(!plan.afterwards.some((t) => t.kind === "TAX_DEPOSIT"));
});

test("external pay: blocks when it does not add up, with no check number, and history dated after go-live", () => {
  assert.deepEqual(codes(planExternalPay(external({ netPaidCents: figured.netCents + 1 })).blocks), ["DOES_NOT_ADD_UP"]);
  assert.deepEqual(codes(planExternalPay(external({ reference: "" })).blocks), ["NO_REFERENCE"]);
  assert.deepEqual(codes(planExternalPay(external({ reason: "BEFORE_GO_LIVE", goLiveDate: "2027-05-28" })).blocks), ["NOT_BEFORE_GO_LIVE"]);
  assert.deepEqual(codes(planExternalPay(external({ reason: "BEFORE_GO_LIVE" })).blocks), ["NO_GO_LIVE_DATE"]);
  const history = planExternalPay(external({ reason: "BEFORE_GO_LIVE", goLiveDate: "2027-06-11", taxesAlreadyDeposited: true }));
  assert.equal(history.ok, true);
  assert.ok(history.afterwards.some((t) => t.kind === "CPA_REVIEW"));
  assert.deepEqual(codes(planExternalPay(external({ employeeTaxesWithheld: [{ code: "FUTA", cents: 1 }] })).blocks), ["WRONG_TAX"]);
  // A year with no tax tables cannot be checked, so it is refused.
  assert.deepEqual(codes(planExternalPay(external({ payday: "2026-12-18", periodStart: "2026-11-30", periodEnd: "2026-12-13" })).blocks), ["CANNOT_FIGURE"]);
});

function menu(over: Partial<MenuContext> = {}): MenuContext {
  return { today: "2027-06-07", setupComplete: true, setupMissing: [], activeStaffCount: 8, scheduledRunOpen: true, openPeriodHasUnpaidWork: true, unsentApprovedRunCount: 1, sentRunCount: 3, usContractorCount: 2, nonUsContractorCount: 1, internationalTransferServiceSetUp: true, ...over };
}

test("menu: every kind once, each with a one-line description", () => {
  const options = availableRunKinds(menu());
  assert.deepEqual(options.map((o) => o.kind).sort(), ["EXTERNAL_PAY", "EXTRA_PAY", "FINAL_PAY", "FIRST_PAY", "FIX_MISTAKE", "NON_US_CONTRACTOR", "OFF_CYCLE", "REGULAR", "SKIP", "US_CONTRACTOR"]);
  for (const o of options) {
    assert.ok(o.title.length > 0 && o.description.length > 0 && !o.description.includes("\n"));
    assert.equal(o.available ? o.blockedReason : typeof o.blockedReason, o.available ? null : "string");
  }
  // Skip is blocked while someone is owed pay; everything else is open.
  assert.deepEqual(options.filter((o) => !o.available).map((o) => o.kind), ["SKIP"]);
  assert.match(options.find((o) => o.kind === "SKIP")!.fix ?? "", /regular payroll/);
});

test("menu: blocked kinds say why and how to fix it", () => {
  const by = (c: MenuContext) => Object.fromEntries(availableRunKinds(c).map((o) => [o.kind, o]));
  const fresh = by(menu({ scheduledRunOpen: false, unsentApprovedRunCount: 0, sentRunCount: 0, usContractorCount: 0, nonUsContractorCount: 1, internationalTransferServiceSetUp: false }));
  assert.equal(fresh.REGULAR.available, false);
  assert.equal(fresh.SKIP.available, false);
  assert.match(fresh.FIX_MISTAKE.blockedReason ?? "", /no approved pay runs/);
  assert.match(fresh.US_CONTRACTOR.fix ?? "", /W-9/);
  assert.match(fresh.NON_US_CONTRACTOR.blockedReason ?? "", /transfer service/);
  assert.equal(fresh.OFF_CYCLE.available, true);
  assert.equal(by(menu({ openPeriodHasUnpaidWork: false })).SKIP.available, true);

  const notSetUp = availableRunKinds(menu({ setupComplete: false, setupMissing: ["Colorado unemployment rate"] }));
  assert.ok(notSetUp.every((o) => !o.available && /Colorado unemployment rate/.test(o.blockedReason ?? "")));
  const noTables = availableRunKinds(menu({ today: "2028-01-03" }));
  assert.deepEqual(noTables.filter((o) => o.available).map((o) => o.kind).sort(), ["EXTERNAL_PAY", "FIX_MISTAKE"], "these belong to an earlier payday");
  assert.ok(noTables.filter((o) => !o.available && o.kind !== "SKIP").every((o) => /2028 tax tables/.test(o.blockedReason ?? "")));
  // The payday's year decides, not today's.
  const december = (payday?: string) => availableRunKinds(menu({ today: "2026-12-29", openPeriodHasUnpaidWork: false, payday }));
  assert.ok([...december(), ...december("2027-01-08")].every((o) => o.available));
  assert.match(december("2026-12-31")[0].blockedReason ?? "", /2026 tax tables/);
  assert.match(availableRunKinds(menu({ today: "2027-12-29", payday: "2028-01-07" }))[0].blockedReason ?? "", /2028 tax tables/);
  assert.equal(by(menu({ activeStaffCount: 0 })).EXTRA_PAY.available, false);
  assert.equal(by(menu({ activeStaffCount: 0 })).US_CONTRACTOR.available, true);
});

test("menu: the five kinds of mistake", () => {
  const all = mistakeOptions({ unsentApprovedRunCount: 1, sentRunCount: 1 });
  assert.deepEqual(all.map((o) => o.mistake), ["UNDERPAID", "OVERPAID", "WRONG_PAYMENT_DETAILS", "CANCEL_UNSENT", "REVERSE_SENT"]);
  assert.ok(all.every((o) => o.available));
  const unsentOnly = mistakeOptions({ unsentApprovedRunCount: 1, sentRunCount: 0 });
  assert.deepEqual(unsentOnly.filter((o) => o.available).map((o) => o.mistake), ["UNDERPAID", "CANCEL_UNSENT"]);
  assert.match(unsentOnly.find((o) => o.mistake === "REVERSE_SENT")!.fix ?? "", /Cancel a run not yet sent/);
});

test("deductions: ready only when the calculation would say so, in the same words", () => {
  const who = { staffId: "synthetic-staff-1", name: "Synthetic Person" };
  const set = (status: string, effective_from = "2027-01-01", staff_id = who.staffId) => ({ staff_id, status, effective_from });
  const code = (payday: string | null, ...sets: ReturnType<typeof set>[]) => deductionReadiness(who, payday, sets).code;
  assert.equal(code("2027-01-08"), "DEDUCTIONS_MISSING");
  assert.equal(code("2027-01-08", set("IN_FORCE", "2027-01-01", "synthetic-staff-2")), "DEDUCTIONS_MISSING");
  assert.equal(code("2027-01-08", set("REJECTED")), "DEDUCTIONS_MISSING");
  assert.equal(code("2027-01-08", set("UPCOMING", "2027-01-22")), "DEDUCTIONS_MISSING", "it starts after this payday");
  assert.equal(code("2027-01-08", set("UPCOMING")), null, "not in force today, but it will be on the payday");
  assert.equal(code("2027-01-08", set("IN_FORCE"), set("WAITING")), "DEDUCTIONS_PENDING");
  assert.equal(code("2027-01-08", set("IN_FORCE"), set("WAITING", "2027-01-22")), null);
  assert.deepEqual([code(null), code(null, set("UPCOMING"))], ["DEDUCTIONS_MISSING", null]);
  // The database says the same two sentences.
  const sql = readFileSync(new URL("../../supabase/migrations/20261224180800_approval_lock.sql", import.meta.url), "utf8");
  for (const sets of [[], [set("WAITING")]]) assert.ok(sql.includes(`r.full_name||'${deductionReadiness(who, null, sets).message!.replace(who.name, "")}'`));
});
