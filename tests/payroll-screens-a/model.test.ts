import { peopleNotReady } from "../../src/hub/features/payroll/setup/model.ts";
import { missingOn, rulesDate } from "../../src/hub/features/payroll/run/requests.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  accountRows, cents, checklist, contractorData, deductionLines, dr0004From, mappingFrom, millionths, splitParts, taxSave, w4From,
  type ChecklistInput, type SplitDraft,
} from "../../src/hub/features/payroll/setup/model.ts";

const get = (values: Record<string, string>) => (name: string) => values[name] ?? "";

test("money and rates are read without floating point; blank is not zero", () => {
  assert.equal(cents("$1,234.5"), 123450);
  assert.equal(cents("0"), 0);
  assert.equal(cents("  "), null);
  assert.throws(() => cents("1.234"));
  assert.equal(millionths("1.53"), 15300);
  assert.equal(millionths("1.525%"), 15250);
  assert.equal(millionths("0"), 0);
  assert.equal(millionths(""), null);
  assert.throws(() => millionths("25"));
});

test("DR 0004 line 2: blank and a written zero are different, and one must be chosen", () => {
  const base = { formYear: "2027" };
  assert.throws(() => dr0004From(get(base)), /left blank or has a number/);
  assert.deepEqual(dr0004From(get({ ...base, line2: "BLANK", allowance: "500" })), { formYear: 2027, annualAllowanceCents: null, line2Blank: true, taxCreditAllowanceCents: 0, extraCents: 0 });
  assert.equal(dr0004From(get({ ...base, line2: "NUMBER", allowance: "0" })).annualAllowanceCents, 0);
  assert.equal(dr0004From(get({ ...base, line2: "NUMBER", allowance: "0" })).line2Blank, false);
  assert.throws(() => dr0004From(get({ ...base, line2: "NUMBER" })), /Write 0 if they wrote 0/);
  assert.equal(dr0004From(get({ formYear: "2026", line2: "BLANK", credit: "100" })).taxCreditAllowanceCents, 0);
  assert.equal(dr0004From(get({ ...base, line2: "BLANK", credit: "100" })).taxCreditAllowanceCents, 10000);
});

test("W-4 shapes match the contract, and saving chooses which forms are sent", () => {
  const current = w4From(get({ w4_signed_on: "2027-01-02", filingStatus: "SINGLE_OR_MFS", step3: "2000" }), false);
  assert.equal(Object.keys(current).length, 9);
  const older = w4From(get({ w4_signed_on: "2019-03-02", maritalStatus: "MARRIED", allowances: "0" }), true);
  assert.equal(Object.keys(older).length, 6);
  const only = taxSave(get({ effective_on: "2027-01-01", formYear: "2027", line2: "BLANK" }), "DR0004", false);
  assert.deepEqual(Object.keys(only).sort(), ["dr0004", "effective_on"]);
});

test("a before-tax deduction names its taxes; a garnishment names a payee code", () => {
  const draft = { label: "Plan", amount: "25", lowers: ["FICA"], payeeRef: "" };
  assert.deepEqual(deductionLines([{ ...draft, kind: "HEALTH_PRETAX" }])[0].lowers, ["SS_EE", "SS_ER", "MED_EE", "MED_ER", "ADDL_MED"]);
  assert.deepEqual(deductionLines([{ ...draft, kind: "OTHER_POSTTAX" }])[0].lowers, []);
  assert.throws(() => deductionLines([{ ...draft, lowers: [], kind: "HEALTH_PRETAX" }]));
  assert.throws(() => deductionLines([{ ...draft, kind: "GARNISHMENT", payeeRef: "12345678" }]));
  assert.deepEqual(deductionLines([]), []);
});

test("a split has exactly one account that takes the rest", () => {
  const a: SplitDraft = { account_id: "a", use: "REMAINDER", amount: "" };
  const b: SplitDraft = { account_id: "b", use: "PERCENT", amount: "12.5" };
  assert.deepEqual(splitParts([a, b])[1], { account_id: "b", rule: { kind: "PERCENT", basisPoints: 1250 } });
  assert.throws(() => splitParts([b]));
  assert.throws(() => splitParts([a]));
  assert.throws(() => splitParts([a, { ...b, amount: "100" }]));
});

test("contractors outside the US send no taxpayer number; US ones must say where it stands", () => {
  const values = { name: "Synthetic Vendor", entity_type: "INDIVIDUAL", active: "on" };
  assert.equal(contractorData(get({ ...values, outside_us: "YES" }), true).tin_status, "NOT_NEEDED");
  assert.equal(contractorData(get({ ...values, outside_us: "YES" }), true).gave_ssn, false);
  assert.throws(() => contractorData(get({ ...values, outside_us: "NO" }), false), /taxpayer number/);
  assert.throws(() => contractorData(get({ ...values, outside_us: "YES", tax_form: "W-8BEN" }), false), /both/);
});

test("suggested accounts are never filled in until someone asks", () => {
  const rows = accountRows(null);
  assert.ok(rows.every((r) => r.name === ""));
  assert.throws(() => mappingFrom(rows, null));
  const filled = mappingFrom(rows.map((r) => ({ ...r, name: r.suggested })), null);
  assert.equal(filled.BANK.name, "Checking");
  assert.equal(filled.BANK.id, null);
});

test("an empty clinic shows what is missing on every row", () => {
  const input: ChecklistInput = {
    clinic: { legalName: "", address: { deliveryAddress: "", city: "", state: "", zip: "" } },
    filing: { version: 0, employer: null },
    employer: { version: 0, today: "2027-01-01", needs_setup: ["EIN"], settings: null, in_force_version: null, co_sui_today: { base: null, support: null, solvency: null }, co_sui_rates: [] },
    payment: { version: 0, limits: null, originator: null, needs_setup: ["PAYMENT_LIMITS"], agencies: [] },
    safety: { version: 0, bank_hold_days: null, sensitive_retention_days: null, needs_setup: ["BANK_HOLD_DAYS"] },
    mappingVersion: 0, peopleNotReady: 2, waiting: 0,
  };
  const rows = checklist(input);
  assert.ok(rows.filter((r) => r.step !== "registrations").every((r) => r.state === "NEEDS_SETUP"));
  assert.equal(checklist({ ...input, waiting: 1 }).find((r) => r.step === "people")!.state, "WAITING");
});

test("December judges pay options by the next year's rules, and regular deductions need an answer", () => {
  assert.equal(rulesDate("2026-12-15"), "2027-01-01");
  assert.equal(rulesDate("2027-06-15"), "2027-06-15");
  const employer = {
    needs_setup: ["CO_SUI_BASE_RATE", "EIN"], settings: { effective_from: "2027-01-01", ein: "on file" },
    co_sui_rates: [{ component: "BASE", effective_from: "2027-01-01", effective_to: "2027-12-31" }],
  };
  assert.deepEqual(missingOn(employer, "2027-01-01", "2026-12-15"), []);
  assert.deepEqual(missingOn(employer, "2027-06-15", "2027-06-15"), employer.needs_setup);
  const person = { staff_id: "a", first_name: "Synthetic", last_name: "Person", address: {}, staff_group: "Staff" };
  const ready = (status: string | null, from = "2027-01-01") =>
    peopleNotReady([person], [{ staff_id: "a", profile: {} }], [{ staff_id: "a", field: "SSN" }], status ? [{ staff_id: "a", status, effective_from: from }] : [], "2027-01-15");
  assert.deepEqual([ready(null), ready("WAITING"), ready("REJECTED"), ready("IN_FORCE"), ready("UPCOMING"), ready("UPCOMING", "2027-02-01")], [1, 1, 1, 0, 0, 1]);
});
