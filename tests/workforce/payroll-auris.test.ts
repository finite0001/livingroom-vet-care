import { test } from "node:test";
import assert from "node:assert/strict";
import { adapterFor, aurisAdapter, BY_HAND, gustoAdapter, payrollFile, plainAdapter, prepareFile } from "../../src/hub/features/payroll/adapters.ts";
import { sha256, type EmployeeMatch, type PayrollLine, type PayrollRow, type ProviderCodes } from "../../src/hub/features/payroll/model.ts";
import { xlsx } from "../../src/hub/features/payroll/xlsx.ts";

const bea = "22222222-2222-4222-8222-222222222222";
const cy = "33333333-3333-4333-8333-333333333333";
const row = (values: Partial<PayrollRow> = {}): PayrollRow => ({
  staff_id: bea, name: "Bea Employee", week_from: "2026-04-05", week_until: "2026-04-11", rate_cents: 2500, basis: "HOURLY", several_rates: false,
  regular_hours: 0, overtime_hours: 0, sick_hours: 0, pto_hours: 0, holiday_hours: 0, bonus_cents: 0, adjustment_cents: 0, reimbursement_cents: 0, ...values,
});
const line = (values: Partial<PayrollLine> = {}): PayrollLine => ({
  staff_id: bea, name: "Bea Employee", employment_type: "HOURLY", week_from: "2026-04-05", week_until: "2026-04-11", amount_cents: 2500, basis: "HOURLY",
  worked_hours: 0, regular_hours: 0, overtime_hours: 0, rest_premium_hours: 0, sick_hours: 0, pto_hours: 0, holiday_hours: 0, ...values,
});
const match = (values: Partial<EmployeeMatch> = {}): EmployeeMatch => ({ staff_id: bea, external_employee_id: "007", first_name: "Bea", last_name: "Employee", version: 1, ...values });
const codes: ProviderCodes = {
  legal: "TESTCO", pay_group: "Biweekly", decimal_hours: "YES", regular_hours: "E_Regular_Hours", overtime_hours: "E_Overtime_Hours",
  sick_hours: "E_TestSick_Hours", pto_hours: "E_TestPto_Hours", holiday_hours: "E_TestHoliday_Hours",
  bonus_cents: "E_TestBonus_Dollars", adjustment_cents: BY_HAND, reimbursement_cents: BY_HAND,
};
const prepare = (rows: PayrollRow[], lines: PayrollLine[] = [], set = codes, matches = [match()]) => prepareFile(aurisAdapter, { rows, lines }, matches, set);

/** Reads the uncompressed workbook back into cells. */
function cells(data: string | Uint8Array): (string | number | null)[][] {
  const text = typeof data === "string" ? data : new TextDecoder().decode(data);
  const shared = [...text.matchAll(/<si><t[^>]*>(.*?)<\/t><\/si>/g)].map((m) => m[1]);
  return [...text.matchAll(/<row [^>]*>(.*?)<\/row>/g)].map((r) => {
    const out: (string | number | null)[] = [];
    for (const c of r[1].matchAll(/<c r="([A-Z])\d+"( t="s")?><v>(.*?)<\/v><\/c>/g)) {
      const at = c[1].charCodeAt(0) - 65;
      while (out.length < at) out.push(null);
      out.push(c[2] ? shared[Number(c[3])] : Number(c[3]));
    }
    return out;
  });
}

test("Auris is chosen by name and other providers keep their files", () => {
  assert.deepEqual(["Auris", " auris payroll", "Aurisom", "Gusto", "Other"].map((p) => adapterFor(p).key), ["auris", "auris", "plain", "gusto", "plain"]);
  for (const adapter of [gustoAdapter, plainAdapter]) {
    const file = prepareFile(adapter, { rows: [row({ regular_hours: 8 })], lines: [] }, [match()], {});
    assert.equal(file.data, payrollFile(adapter, { rows: [row({ regular_hours: 8 })] }, [match()]));
    assert.deepEqual([file.extension, file.problems, file.hand], ["csv", [], []]);
  }
});
test("one row per person adds both weeks and uses only the copied headings", () => {
  const file = prepare([
    row({ regular_hours: 40, overtime_hours: 5 }),
    row({ week_from: "2026-04-12", week_until: "2026-04-18", regular_hours: 24.1666666667, sick_hours: 4, bonus_cents: 10050 }),
  ], [line({ worked_hours: 45, regular_hours: 40, overtime_hours: 5 })]);
  assert.deepEqual(file.problems, []);
  assert.deepEqual(file.hand, []);
  assert.equal(file.extension, "xlsx");
  assert.deepEqual(cells(file.data), [
    ["Legal", "PayGroup", "Key", "E_Regular_Hours", "E_Overtime_Hours", "E_TestSick_Hours", "E_TestBonus_Dollars"],
    ["TESTCO", "Biweekly", "007", 64.17, 5, 4, 100.5],
  ]);
});
test("nothing is assumed when setup is missing", () => {
  const file = prepare([row({ regular_hours: 8, sick_hours: 2 })], [], {});
  assert.equal(file.data, "");
  assert.deepEqual(file.problems, [
    "Needs setup: Legal code.",
    "Needs setup: pay group.",
    "Needs setup: confirm that Auris reads hours as decimals, not minutes.",
    "Needs setup: Auris column for regular hours.",
    "Needs setup: Auris column for overtime hours.",
    "Needs setup: Auris column for sick hours.",
  ]);
});
test("an unused amount does not block, but a used one does", () => {
  const { holiday_hours: _, ...partial } = codes;
  assert.deepEqual(prepare([row({ regular_hours: 8 })], [], partial).problems, []);
  assert.deepEqual(prepare([row({ holiday_hours: 8 })], [], partial).problems, ["Needs setup: Auris column for holiday hours."]);
});
test("regular and overtime hours cannot be switched to hand entry", () => {
  assert.deepEqual(prepare([], [], { ...codes, overtime_hours: BY_HAND }).problems, ["Needs setup: Auris column for overtime hours."]);
});
test("swapped or repeated headings and a missing employee number stop the file", () => {
  assert.match(prepare([], [], { ...codes, bonus_cents: "E_TestBonus_Hours" }).problems[0], /must end in _Dollars/);
  assert.match(prepare([], [], { ...codes, sick_hours: "E_TestPto_Hours" }).problems[0], /Two amounts use the Auris column E_TestPto_Hours/);
  assert.deepEqual(prepare([row({ regular_hours: 1 })], [], codes, [match({ external_employee_id: null })]).problems, ["Bea Employee needs the employee number shown in Auris."]);
});
test("hand entries and negative amounts are listed and left out of the file", () => {
  const file = prepare([row({ regular_hours: 8, adjustment_cents: -5000, reimbursement_cents: 4210 }), row({ staff_id: cy, name: "Cy Other", bonus_cents: -100 })]);
  assert.deepEqual(file.hand, [
    { name: "Bea Employee", text: "Pay correction -$50.00." },
    { name: "Bea Employee", text: "Reimbursement $42.10." },
    { name: "Cy Other", text: "Bonus -$1.00. Negative amounts are not in the file." },
  ]);
  assert.deepEqual(cells(file.data).slice(1), [["TESTCO", "Biweekly", "007", 8]]);
});
test("a person with two pay rates is entered by hand at each rate", () => {
  const file = prepare([row({ several_rates: true, regular_hours: 16 }), row({ several_rates: true, rate_cents: 2805, regular_hours: 8, pto_hours: 4 })]);
  assert.equal(cells(file.data).length, 1);
  assert.deepEqual(file.hand.map((h) => h.text), [
    "The pay rate changed in this period, so nothing for this person is in the file.",
    "Week of Apr 5 at $25.00 an hour: 16 regular hours.",
    "Week of Apr 5 at $28.05 an hour: 8 regular hours, 4 PTO hours.",
  ]);
});
test("only overtime that federal law does not require is listed for the memo code", () => {
  const memo = (values: Partial<PayrollLine>) => prepare([], [line(values)]).hand.map((h) => h.text);
  // 13-hour day in a 38-hour week: 1 Colorado hour, 0 federal hours.
  assert.deepEqual(memo({ worked_hours: 38, regular_hours: 37, overtime_hours: 1 }), ["Week of Apr 5: 1 hour under the Non FLSA OT memo code. This is a tax note, not extra pay."]);
  // 43 worked hours with 3 daily overtime hours: the same 3 hours are over 40.
  assert.deepEqual(memo({ worked_hours: 43, regular_hours: 40, overtime_hours: 3 }), []);
  // 40 worked hours plus 0.5 missed-rest hours: paid as overtime, but not worked over 40.
  assert.match(memo({ worked_hours: 40, regular_hours: 40, overtime_hours: 0.5, rest_premium_hours: 0.5 })[0], /: 0.5 hours under/);
  assert.match(memo({ week_until: "2026-04-08", worked_hours: 30, regular_hours: 29, overtime_hours: 1 })[0], /crosses pay periods/);
});
test("a raise inside a week still counts the whole week once", () => {
  const lines = [line({ worked_hours: 26, regular_hours: 25, overtime_hours: 1 }), line({ amount_cents: 2805, worked_hours: 16, regular_hours: 15, overtime_hours: 1 })];
  assert.deepEqual(prepare([], lines).hand, []);
});
test("an overtime correction from an earlier period asks for a check", () => {
  assert.match(prepare([row({ overtime_hours: 2 })]).hand[0].text, /includes a correction from an earlier period/);
});
test("missed-rest time is never listed as extra pay", () => {
  const file = prepare([row({ regular_hours: 8.1666666667 })], [line({ worked_hours: 8, regular_hours: 8.1666666667, rest_premium_hours: 0.1666666667 })]);
  assert.deepEqual(file.hand, []);
  assert.deepEqual(cells(file.data)[1], ["TESTCO", "Biweekly", "007", 8.17]);
});
test("the workbook is stable and keeps text as text", async () => {
  const data = xlsx([["=1+1", '<&">'], ["001", 2]]);
  assert.deepEqual(cells(data), [["=1+1", "&lt;&amp;&quot;&gt;"], ["001", 2]]);
  assert.equal(new TextDecoder().decode(data).includes("<f>"), false);
  assert.equal(await sha256(data), await sha256(xlsx([["=1+1", '<&">'], ["001", 2]])));
  assert.deepEqual([...data.slice(0, 4)], [0x50, 0x4b, 3, 4]);
});
