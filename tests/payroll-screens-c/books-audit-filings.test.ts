import assert from "node:assert/strict";
import test from "node:test";
import { clearing, owedAndPaid, runsFrom } from "../../src/hub/features/payroll/books/model.ts";
import { chainSentence, logFilters, runPack, runSchema, type YearBooks } from "../../src/hub/features/payroll/audit/model.ts";
import { deposit, liability, stub } from "./fixtures.ts";

test("clearing is net pay less what went out and did not come back", () => {
  const [run] = runsFrom([stub(8000, "s1"), stub(7000, "s2")]);
  assert.equal(run.netCents, 15000);
  const item = { purpose: "NET_PAY", payee_kind: "STAFF", amount_cents: 8000, returned: null };
  const files = [
    { replaced: false, items: [item, { ...item, amount_cents: 7000, returned: { reason: "Synthetic" } }] },
    { replaced: true, items: [item] },
  ];
  assert.equal(clearing(run, files).leftCents, 7000);
});

test("tax owed and paid by quarter", () => {
  const [row] = owedAndPaid([liability()], [deposit({ amount_cents: 4000, lines: [{ code: "FIT", cents: 4000 }] })]);
  assert.equal(row.period, "2027-Q1");
  assert.equal(row.outstandingCents, 6000);
});

test("the accountant view keeps no bank details from a stored run", () => {
  const run = runSchema.parse({
    id: "r1", kind: "US_CONTRACTOR", version: 1, approved: true, superseded: false, reason: null, frozen_at: "2027-02-01", frozen_by: null,
    content: { payday: "2027-02-05", request: { contractors: [{ account: "999999999" }] } },
  });
  assert.ok(!JSON.stringify(run).includes("999999999"));
});

test("a pay run's evidence lists what is missing", async () => {
  const s = stub();
  const books: YearBooks = {
    runs: [], filings: [], deposits: [], liabilities: [{ ...liability(), run_id: "r1", content: { ...liability().content, runId: "r1" } }],
    stubs: [{ ...s, name: "Synthetic Person", ssn_last_four: "0000", bank_last_four: null }],
  };
  const pack = await runPack(books, [], "r1", undefined);
  assert.equal(pack?.complete, false);
  assert.ok(pack!.items.some((i) => i.key === "register" && i.present));
  assert.ok(!pack!.items.some((i) => i.key === "journal" || i.key === "payment_batch"));
});

test("the change log indicator and filters", () => {
  assert.match(chainSentence({ ok: true, first_bad_seq: null, rows: 3 }), /verified/);
  assert.match(chainSentence({ ok: false, first_bad_seq: 2, rows: 3 }), /first broken link is entry 2/);
  assert.deepEqual(logFilters({ action: "", from: "", until: "" }), {});
});
