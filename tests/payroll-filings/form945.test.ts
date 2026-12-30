// Form 945, tax held back from contractors. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { form945 } from "../../supabase/functions/_shared/payroll/filings/index.ts";
import type { Form945Input } from "../../supabase/functions/_shared/payroll/filings/index.ts";
import { contractorPayment } from "./fixtures.ts";

const pay = (paidOn: string, backupWithholdingCents: number, sentOn?: string | null) => ({ ...contractorPayment("synthetic-c", paidOn, backupWithholdingCents * 5, { backupWithholdingCents }), ...(sentOn === undefined ? {} : { sentOn }) });
const figures = (over: Partial<Form945Input>) => form945({ payments: [], year: 2027, depositsCents: 0, schedule: "MONTHLY", ...over });
const failed = (f: ReturnType<typeof form945>) => f.checks.filter((c) => !c.ok).map((c) => c.message);

test("a monthly depositor all year fills in line 7", () => {
  const f = figures({ payments: [pay("2027-05-14", 200_000), pay("2027-05-28", 50_000), pay("2027-08-06", 10_000), pay("2026-12-31", 9_900)], depositsCents: 260_000 });
  assert.deepEqual([f.line1OtherWithheldCents, f.line2BackupWithholdingCents, f.line3TotalTaxCents, f.line5BalanceDueCents, f.line6OverpaymentCents], [0, 260_000, 260_000, 0, 0]);
  assert.deepEqual(f.line7MonthlyCents, [0, 0, 0, 0, 250_000, 0, 0, 10_000, 0, 0, 0, 0]);
  assert.equal(f.form945A, null);
  assert.deepEqual(failed(f), []);
});

test("Form 945-A for a semiweekly depositor, or once $100,000 built up", () => {
  const semi = figures({ payments: [pay("2027-08-06", 100_000), pay("2027-05-14", 200_000)], depositsCents: 300_000, schedule: "SEMIWEEKLY" });
  assert.deepEqual([semi.line7MonthlyCents, semi.form945A], [null, [{ paidOn: "2027-05-14", cents: 200_000 }, { paidOn: "2027-08-06", cents: 100_000 }]]);
  const tripped = figures({ payments: [pay("2027-05-14", 10_000_000)], depositsCents: 10_000_000 });
  assert.deepEqual([tripped.line7MonthlyCents, tripped.form945A?.length], [null, 1]);
});

test("under $2,500 both are blank and the balance may go with the return; at $2,500 it may not", () => {
  const small = figures({ payments: [pay("2027-05-14", 249_999)], schedule: null });
  assert.deepEqual([small.line7MonthlyCents, small.form945A, small.line5BalanceDueCents, failed(small)], [null, null, 249_999, []]);
  const full = figures({ payments: [pay("2027-05-14", 250_000)] });
  assert.match(failed(full).join(" "), /\$2,500\.00 less than the tax/);
  assert.ok(full.notes.some((n) => /Deposit it now/.test(n)));
  assert.match(failed(figures({ payments: [pay("2027-05-14", 1_000)], depositsCents: 2_000 })).join(" "), /double payment/);
});

test("an unknown schedule fails a check instead of guessing; an unsent payment fails a check", () => {
  const f = figures({ payments: [pay("2027-05-14", 300_000, "2027-05-14"), pay("2027-05-28", 5_000, null)], depositsCents: 300_000, schedule: null });
  assert.deepEqual([f.line3TotalTaxCents, f.line7MonthlyCents, f.form945A], [300_000, null, null]);
  assert.match(failed(f).join(" "), /schedule for 2027 is not known.*2025 Form 945/);
  assert.match(failed(f).join(" "), /synthetic-c \(payday 2027-05-28\).*not marked as sent/);
  assert.throws(() => figures({ year: 2028 }), /Form 945 figures for 2028 are not in the app yet/);
});
