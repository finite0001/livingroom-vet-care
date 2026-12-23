import { test } from "node:test";
import assert from "node:assert/strict";
import { adapterFor, clearedAmounts, gustoAdapter, payrollFile, plainAdapter, roundHours } from "../../src/hub/features/payroll/adapters.ts";
import {
  commandSchemas,
  sha256,
  signedCents,
  type EmployeeMatch,
  type PayrollRow,
} from "../../src/hub/features/payroll/model.ts";

const id = "22222222-2222-4222-8222-222222222222";
const HEADER =
  "last_name,first_name,gusto_employee_id,workweeks,rate,regular_hours,overtime_hours,pto_hours,sick_hours,holiday_hours,bonus,correction_payment,reimbursement\r\n";
const row = (values: Partial<PayrollRow> = {}): PayrollRow => ({
  staff_id: id,
  name: "Bea Employee",
  week_from: "2026-04-05",
  week_until: "2026-04-11",
  rate_cents: 2500,
  basis: "HOURLY",
  several_rates: false,
  regular_hours: 0,
  overtime_hours: 0,
  sick_hours: 0,
  pto_hours: 0,
  holiday_hours: 0,
  bonus_cents: 0,
  adjustment_cents: 0,
  reimbursement_cents: 0,
  ...values,
});

const person = (values: Partial<EmployeeMatch> = {}): EmployeeMatch => ({
  staff_id: id,
  external_employee_id: null,
  first_name: "Bea",
  last_name: "Employee",
  version: 1,
  ...values,
});
const gustoCsv = (content: { rows: PayrollRow[] }, match = person()) => payrollFile(gustoAdapter, content, [match]);

test("one row per workweek keeps overtime in the week it was earned", () => {
  // 45 hours then 24.1667: 5 overtime in week one only, never 69 hours split across two weeks.
  const csv = gustoCsv({
    rows: [
      row({ regular_hours: 40, overtime_hours: 5 }),
      row({ week_from: "2026-04-12", week_until: "2026-04-18", regular_hours: 24.1666666667, sick_hours: 4, holiday_hours: 8, bonus_cents: 10000, adjustment_cents: -5000, reimbursement_cents: 4210 }),
    ],
  }, person({ external_employee_id: "e-1" }));
  assert.equal(
    csv,
    HEADER +
      '"Employee","Bea","e-1","2026-04-05 to 2026-04-11",,40,5,,,,,,\r\n' +
      '"Employee","Bea","e-1","2026-04-12 to 2026-04-18",,24.17,,,4,8,100,-50,42.1\r\n',
  );
});
test("a 12-hour day with 3 missed breaks is 12 regular and 0.5 overtime, once", () => {
  const csv = gustoCsv({ rows: [row({ regular_hours: 12, overtime_hours: 0.5 })] });
  assert.equal(csv, HEADER + '"Employee","Bea",,"2026-04-05 to 2026-04-11",,12,0.5,,,,,,\r\n');
  const plain = payrollFile(plainAdapter, { rows: [row({ regular_hours: 12, overtime_hours: 0.5 })] }, [person()]);
  assert.equal(
    plain,
    "employee_id,last_name,first_name,week_start,week_end,pay_basis,pay_rate,regular_hours,overtime_hours,pto_hours,sick_hours,holiday_hours,bonus,adjustment,reimbursement\r\n" +
      ',"Employee","Bea","2026-04-05","2026-04-11","hourly",25,12,0.5,,,,,,\r\n',
  );
  for (const a of [gustoAdapter, plainAdapter]) assert.equal(a.columns.some((c) => /rest|break|premium/.test(c.header)), false);
});
test("zeros become blanks, and tiny remainders do not become zeros", () => {
  const line = gustoCsv({ rows: [row({ regular_hours: 0.001 })] }).slice(HEADER.length);
  assert.equal(line, '"Employee","Bea",,"2026-04-05 to 2026-04-11",,,,,,,,,\r\n');
  assert.equal(line.split(",").includes("0"), false);
});
test("a raise inside a week keeps two rows and names each rate", () => {
  const csv = gustoCsv({
    rows: [row({ several_rates: true, regular_hours: 16 }), row({ several_rates: true, rate_cents: 2805, regular_hours: 8 })],
  }).slice(HEADER.length);
  assert.equal(csv, '"Employee","Bea",,"2026-04-05 to 2026-04-11",25,16,,,,,,,\r\n"Employee","Bea",,"2026-04-05 to 2026-04-11",28.05,8,,,,,,,\r\n');
});
test("names cannot run as spreadsheet formulas or break columns", () => {
  const csv = gustoCsv({ rows: [row({ regular_hours: 1 })] }, person({ last_name: '=HYPERLINK("x")', first_name: "O'Neil, Jr", external_employee_id: "@1" }));
  assert.equal(csv.slice(HEADER.length), '"\'=HYPERLINK(""x"")","O\'Neil, Jr","\'@1","2026-04-05 to 2026-04-11",,1,,,,,,,\r\n');
});
test("hours round half up at the last step", () => {
  // 1.005 is the case plain floating-point rounding gets wrong.
  assert.deepEqual([1.005, 8.125, 0.1666666667, 0.004, -2.005, 0.0000001].map(roundHours).map((n) => n + 0), [1.01, 8.13, 0.17, 0, -2.01, 0]);
});
test("a correction lists amounts that a blank will not clear in Gusto", () => {
  const before = { rows: [row({ regular_hours: 40, bonus_cents: 100 }), row({ week_from: "2026-04-12", regular_hours: 8 })] };
  assert.deepEqual(clearedAmounts(gustoAdapter, before, { rows: [row({ regular_hours: 39 })] }), [
    "Bea Employee, week of Apr 5: Bonus",
    "Bea Employee, week of Apr 12: Regular hours",
  ]);
  assert.deepEqual(clearedAmounts(gustoAdapter, before, before), []);
});
test("a provider without its own adapter gets the plain file", () => {
  assert.deepEqual(["Gusto", " gusto simple", "Square Payroll", "Gustoso"].map((p) => adapterFor(p).key), ["gusto", "gusto", "plain", "plain"]);
});
test("the file fingerprint is a standard SHA-256", async () => {
  assert.equal(await sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
test("signed money keeps exact cents", () => {
  assert.deepEqual(["-50", "12.5", "0.07", "-0.01"].map(signedCents), [-5000, 1250, 7, -1]);
  for (const bad of ["1.005", "$5", "", "1e3", "--1"]) assert.throws(() => signedCents(bad));
});
test("adjustments need exactly one non-zero amount", () => {
  const base = { staff_id: id, original_period_id: id, target_period_id: id, reason: "Fix" };
  const ok = (v: object) => commandSchemas.adjustment.safeParse({ ...base, ...v }).success;
  assert.equal(ok({ kind: "PAY", amount_cents: -5000, hours: null }), true);
  assert.equal(ok({ kind: "PAY", amount_cents: 0, hours: null }), false);
  assert.equal(ok({ kind: "PAY", amount_cents: null, hours: 2 }), false);
  assert.equal(ok({ kind: "REGULAR_HOURS", amount_cents: 100, hours: 2 }), false);
  assert.equal(ok({ kind: "REGULAR_HOURS", amount_cents: null, hours: -2 }), true);
});
