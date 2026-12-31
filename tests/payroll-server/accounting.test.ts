import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { journalForRun, suggestedMapping } from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import { canonicalJson } from "../../supabase/functions/_shared/payroll/evidence/canonical.ts";
import { createAccountingHandler } from "../../supabase/functions/_shared/payroll/server/accounting.ts";
import type { AccountingDependencies } from "../../supabase/functions/_shared/payroll/server/accounting.ts";
import { FakeQboPoster } from "../../supabase/functions/_shared/payroll/server/qbo-poster.ts";
import type { AccountMapping } from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import { calcInputs, CONTRACTOR, PAYDAY, post, regularContent, RUN, send, STAFF_A, STAFF_B, world } from "./helpers.ts";
import { calculated } from "./payments-fixture.ts";

/** The stored version is the row number, as text. */
const stored = (): AccountMapping => ({ ...suggestedMapping(), version: "3" });
const DEPOSIT = "00000000-0000-4000-8000-0000000000d1";
const info = (staffId: string, staffGroup: string) => ({ staffId, staffGroup, workersCompClass: null, retirementPlanType: null });
const deposit = {
  depositId: DEPOSIT, agency: "IRS_941", period: "2027-05", periodStart: "2027-05-01", periodEnd: "2027-05-31", dueDate: "2027-06-15", settlementDate: "2027-06-14", method: "AGENCY_SITE",
  lines: [{ code: "FIT", cents: 1000 }], cents: 1000, confirmationNumber: "synthetic-1",
};
async function ask(body: Record<string, unknown>, over: Record<string, unknown> = {}, deps: Partial<AccountingDependencies> = {}, frozen: unknown = calcInputs()) {
  const { stubs } = await calculated();
  const inputs = { stubs, deposit, mapping: stored(), staffInfo: [info(STAFF_A, "TECHNICIANS"), info(STAFF_B, "VETERINARIANS")], version: 1, ...over };
  const w = world({ handlers: { payroll_accounting_inputs: () => inputs, payroll_calc_inputs: () => frozen } });
  return { ...w, stubs, answer: await send(createAccountingHandler({ ...w.deps, ...deps }), post(body)) };
}

test("a run gives a balanced journal and two files", async () => {
  const { answer } = await ask({ runId: RUN });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.debitCents, answer.json.creditCents);
  assert.deepEqual([answer.json.version, answer.json.mappingVersion], [1, 3], "what payroll_accounting_posted needs");
  assert.equal(answer.json.files.length, 2);
  assert.match(answer.json.files[0].text, /Journal No\./);
  assert.match(answer.json.files[1].text, /Document No/);
  assert.match(answer.text, /Wages - Technicians/);
  assert.ok(!answer.text.includes("Synthetic Person"));
});

test("the entry hash is SHA-256 of the canonical JournalEntry, as payroll_accounting_posted describes", async () => {
  const { answer, stubs } = await ask({ runId: RUN });
  const entry = journalForRun(stubs, stored(), { mode: "BY_STAFF_GROUP", groupOf: { [STAFF_A]: "TECHNICIANS", [STAFF_B]: "VETERINARIANS" } }, { version: 1 });
  // Written out here on its own: keys sorted, no spaces.
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v);
  const text = JSON.stringify(sorted(entry));
  assert.equal(text, canonicalJson(entry));
  assert.equal(answer.json.entrySha256, createHash("sha256").update(text, "utf8").digest("hex"));
  assert.equal((await ask({ runId: RUN })).answer.json.entrySha256, answer.json.entrySha256);
  assert.notEqual((await ask({ runId: RUN }, { version: 2 })).answer.json.entrySha256, answer.json.entrySha256);
});

test("one wages account needs no staff groups", async () => {
  const mapping = stored();
  for (const role of Object.keys(mapping.accounts)) if (role.startsWith("WAGES:") && role !== "WAGES:ALL") delete mapping.accounts[role];
  assert.equal((await ask({ runId: RUN }, { mapping, staffInfo: [] })).answer.status, 200);
});

test("a tax deposit gives its own journal", async () => {
  const { answer, db } = await ask({ depositId: DEPOSIT }, { stubs: [] });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.debitCents, 1000);
  assert.deepEqual(db.calls.at(-1)!.args.p_deposit, DEPOSIT);
});

const bill = (paymentId: string, over: Record<string, unknown> = {}) => ({
  paymentId, contractorId: CONTRACTOR, displayName: "Synthetic Contractor", paidOn: PAYDAY, grossCents: 50_000, reportableCents: 50_000, backupWithholdingCents: 0, netCents: 50_000, method: "CHECK", account: null, ...over,
});
const contractorRun = (request: Record<string, unknown>, kind = "US_CONTRACTOR") => calcInputs({ staff: [], employer: null }, regularContent({ kind, lines: [], rows: [], request, estimated_gross_cents: null }));

test("a contractor run gives one balanced entry, split the way money leaves the bank", async () => {
  const account = { accountId: RUN, last4: "0003", fingerprint: "f".repeat(64) };
  const contractors = [
    bill("a", { method: "ACH", account }), bill("b", { method: "ACH", account, grossCents: 10_000, reportableCents: 10_000, backupWithholdingCents: 2400, netCents: 7600 }),
    bill("c"), bill("d", { method: "CARD_OR_PAYMENT_APP" }),
  ];
  const { answer } = await ask({ runId: RUN }, { stubs: [], staffInfo: [] }, {}, contractorRun({ contractors }));
  assert.equal(answer.status, 200, answer.text);
  const lines = answer.json.lines.map((l: { description: string; debitCents: number; creditCents: number }) => [l.description.split(": ")[1], l.debitCents, l.creditCents]);
  assert.deepEqual(lines.map((l: unknown[]) => l.slice(1)), [[110_000, 0], [0, 2400], [0, 57_600], [0, 50_000]]);
  assert.deepEqual(lines.slice(2).map((l: unknown[]) => l[0]), ["direct deposit file", "check"]);
  assert.deepEqual([answer.json.debitCents, answer.json.creditCents, answer.json.version, answer.json.date], [110_000, 110_000, 1, PAYDAY]);
  assert.match(answer.json.docNumber, /^CR-/);
  assert.match(answer.json.notes[0], /card or payment app/);
  assert.ok(!answer.text.includes("Synthetic Contractor"));
});

test("transfers abroad are counted once, in dollars only; a run paid only by card is refused", async () => {
  const transfer = { paymentId: "t1", contractorId: CONTRACTOR, payeeName: "Synthetic Contractor", amountMinorUnits: 50_000, currency: "USD", feePayer: "CLINIC", sendOn: PAYDAY };
  const run = async (request: Record<string, unknown>) => (await ask({ runId: RUN }, { stubs: [] }, {}, contractorRun(request, "NON_US_CONTRACTOR"))).answer.json;
  assert.equal((await run({ internationalTransfers: [transfer] })).debitCents, 50_000);
  assert.equal((await run({ contractors: [bill("a", { method: "INTERNATIONAL_TRANSFER" })], internationalTransfers: [transfer] })).debitCents, 50_000);
  assert.equal((await run({ internationalTransfers: [{ ...transfer, currency: "EUR" }] })).code, "NOT_IN_DOLLARS");
  assert.equal((await run({ contractors: [bill("a", { method: "CARD_OR_PAYMENT_APP" })] })).code, "NOT_A_BANK_PAYMENT");
});

test("refusals: no accounts, no group, no paychecks, wrong deposit, unclear request", async () => {
  assert.equal((await ask({ runId: RUN }, { mapping: null })).answer.json.code, "ACCOUNTS_NOT_SET_UP");
  assert.equal((await ask({ runId: RUN }, { mapping: { version: "1", accounts: {} } })).answer.status, 409);
  assert.equal((await ask({ runId: RUN }, { staffInfo: [] })).answer.status, 409);
  assert.equal((await ask({ runId: RUN }, { stubs: [] })).answer.json.code, "NO_PAYCHECKS");
  assert.equal((await ask({ depositId: STAFF_A })).answer.json.code, "DEPOSIT_NOT_FOUND");
  assert.equal((await ask({ runId: RUN, depositId: DEPOSIT })).answer.status, 400);
  assert.equal((await ask({})).answer.status, 400);
});

test("QuickBooks posting is off unless a poster is supplied and the flag is on", async () => {
  const body = { runId: RUN, action: "POST_TO_QUICKBOOKS" };
  const poster = new FakeQboPoster();
  for (const deps of [{}, { qboPoster: poster }, { qboPostingEnabled: true }]) {
    const { answer, db } = await ask(body, {}, deps);
    assert.equal(answer.json.code, "NOT_CONNECTED");
    assert.equal(db.count("payroll_accounting_inputs"), 0);
  }
  assert.equal(poster.requests.length, 0);
  const on = { qboPoster: poster, qboPostingEnabled: true };
  assert.equal((await ask(body, {}, on)).answer.json.code, "ACCOUNT_NOT_LINKED");
  const mapping = stored();
  Object.values(mapping.accounts).forEach((a, i) => { a.id = String(i + 1); });
  assert.equal((await ask(body, { mapping }, on)).answer.json.posted.alreadyPosted, false);
  assert.equal((await ask(body, { mapping }, on)).answer.json.posted.alreadyPosted, true);
  assert.equal(poster.requests.length, 1);
});
