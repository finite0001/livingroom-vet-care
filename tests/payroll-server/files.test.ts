import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { parseNachaFile } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import { parseKeyring } from "../../supabase/functions/_shared/payroll/server/crypto.ts";
import { createFilesHandler, parseFundingAccount } from "../../supabase/functions/_shared/payroll/server/files.ts";
import { fingerprintOf, ACCOUNT_A, ACCOUNT_B, ACCOUNT_ID_A, ACCOUNT_ID_B, ACCOUNT_C, ACCOUNT_ID_C, codesOf, CONTRACTOR, dbError, FUNDING, lawFacts, MANAGER, PAYDAY, post, REQUEST, ROUTING, RUN, send, SSN_A, SSN_B, STAFF_A, STAFF_B, storedBank, world } from "./helpers.ts";
import type { Answer, Rpc, Setup } from "./helpers.ts";
import { bankRows, exportApproved, filingInputs, paymentInputs, paymentsRead, recordFile, ssnRows } from "./payments-fixture.ts";

const start = (handlers: Record<string, Rpc>, setup: Setup = {}) => {
  const w = world({ ...setup, handlers: { payroll_file_record: recordFile, payroll_payments_read: () => paymentsRead(), payroll_export_approval_read: exportApproved, ...handlers } });
  const handler = createFilesHandler(w.deps);
  return { ...w, ask: (body: Record<string, unknown>) => send(handler, post(body)) };
};
const bytesOf = (answer: Answer) => Buffer.from(answer.json.file.base64, "base64");

async function bank(over: Record<string, unknown> = {}, options: { rows?: unknown[]; setup?: Setup; handlers?: Record<string, Rpc>; method?: "ACH" | "CHECK"; kind?: string; body?: Record<string, unknown> } = {}) {
  const { inputs, hash } = await paymentInputs(over, options.method);
  const rows = options.rows ?? await bankRows();
  const s = start({ payroll_payment_inputs: () => inputs, payroll_sensitive_fetch: () => rows, ...options.handlers }, options.setup);
  const answer = await s.ask({ kind: options.kind ?? "BANK_FILE", runId: RUN, batchHash: hash, ...options.body });
  return { ...s, answer, inputs, hash };
}
/** Refused, with nothing decrypted-for or recorded. */
function untouched(r: Awaited<ReturnType<typeof bank>>, code: string) {
  assert.equal(r.answer.json.code, code, r.answer.text);
  assert.equal(r.answer.status >= 400, true);
  assert.equal(r.db.count("payroll_sensitive_fetch"), 0);
  assert.equal(r.db.count("payroll_file_record"), 0);
}

test("the bank file is built, recorded by hash, and returned", async () => {
  const { answer, db, hash } = await bank();
  assert.equal(answer.status, 200, answer.text);
  const bytes = bytesOf(answer);
  assert.ok(bytes.includes(ACCOUNT_A) && bytes.includes(ACCOUNT_B));
  assert.doesNotThrow(() => parseNachaFile(new Uint8Array(bytes)));
  const sha = createHash("sha256").update(bytes).digest("hex");
  assert.equal(answer.json.sha256, sha);
  const record = db.calls.find((c) => c.name === "payroll_file_record")!.args;
  assert.equal(record.p_sha256, sha);
  assert.equal(record.p_batch_hash, hash);
  assert.equal(record.p_kind, "BANK_FILE");
  const items = record.p_items as Record<string, unknown>[];
  assert.deepEqual(items.map((i) => [i.payeeId, i.method, i.accountId]), [[STAFF_A, "ACH", ACCOUNT_ID_A], [STAFF_B, "ACH", ACCOUNT_ID_B]]);
  assert.ok(items.every((i) => !("payeeName" in i) && !("memo" in i)));
  assert.equal(record.p_aal, "aal2");
  assert.equal(record.p_draft, false);
  assert.ok(!JSON.stringify(record).includes(ACCOUNT_A));
  const fetched = db.calls.find((c) => c.name === "payroll_sensitive_fetch")!.args;
  assert.deepEqual([fetched.p_purpose, fetched.p_run, fetched.p_fields], ["BANK_FILE", RUN, ["BANK_ROUTING", "BANK_ACCOUNT"]]);
  assert.ok(!("p_approval" in fetched), "bank details need no such approval");
  assert.equal(fetched.p_aal, "aal2");
  // Outside the file itself, only last four digits.
  const rest = JSON.stringify({ ...answer.json, file: null });
  for (const secret of [ACCOUNT_A, ACCOUNT_B, ROUTING, FUNDING]) assert.ok(!rest.includes(secret));
});

test("someone with no name on their account is not paid, and the reason says what to do", async () => {
  const { inputs, hash } = await paymentInputs();
  const staff = (inputs.staff as Record<string, unknown>[]).map((p) => (p.staffId === STAFF_B ? { ...p, displayName: " " } : p));
  const s = start({ payroll_payment_inputs: () => ({ ...inputs, staff }), payroll_sensitive_fetch: () => [] });
  for (const body of [{ kind: "PAYMENTS_PREVIEW" }, { kind: "BANK_FILE", batchHash: hash }]) {
    const answer = await s.ask({ runId: RUN, ...body });
    assert.deepEqual([answer.status, answer.json.code], [409, "CANNOT_BUILD"], answer.text);
    assert.match(answer.json.problems[0].message, /no name on their staff account/);
  }
  assert.equal(s.db.count("payroll_sensitive_fetch"), 0);
  assert.equal(s.db.count("payroll_file_record"), 0);
});

test("a file already taken is not handed out again without a reason", async () => {
  const taken: Rpc = (a) => {
    if (a.p_replace_reason === null) throw dbError("PT409", "This file was already made. Say why it is needed again");
    return recordFile(a);
  };
  const second = await bank({}, { handlers: { payroll_file_record: taken } });
  assert.equal(second.answer.status, 409);
  assert.equal(second.answer.json.file, undefined);
  assert.equal((await bank({}, { handlers: { payroll_file_record: taken }, body: { replaceReason: "The download was lost" } })).answer.status, 200);
  assert.equal((await bank({}, { body: { replaceReason: `for ${ACCOUNT_A}` } })).answer.json.code, "BAD_REASON");
});

test("an account that is not confirmed, on hold, changed or missing stops the file before anything is decrypted", async () => {
  const { inputs } = await paymentInputs();
  const [a, b] = inputs.accounts;
  untouched(await bank({ accounts: [{ ...a, confirmedAt: null }, b] }), "ACCOUNTS_NOT_READY");
  const held = await bank({ accounts: [a, { ...b, holdUntil: "2027-05-13T06:00:00+00:00" }] });
  untouched(held, "ACCOUNTS_NOT_READY");
  assert.deepEqual(codesOf(held.answer), ["ACCOUNT_ON_HOLD"]);
  assert.match(held.answer.json.problems[0].message, /Synthetic Person B.*0002.*May 13, 2027/);
  assert.equal((await bank({ accounts: [a, { ...b, holdUntil: "2027-05-12T06:00:00+00:00" }] })).answer.status, 200, "payable on the hold date itself");
  untouched(await bank({ accounts: [{ ...a, fingerprint: "c".repeat(64) }, b] }), "ACCOUNTS_NOT_READY");
  untouched(await bank({ accounts: [a] }), "ACCOUNTS_NOT_READY");
  untouched(await bank({ accounts: [{ ...a, ownerId: STAFF_B }, b] }), "ACCOUNTS_NOT_READY");
});

test("only the approved payments, on an approved and calculated run", async () => {
  untouched(await bank({ approved: false }), "NOT_APPROVED");
  untouched(await bank({ written: false }), "NOT_CALCULATED");
  untouched(await bank({ approval: null }), "PAYMENTS_NOT_APPROVED");
  untouched(await bank({ limits: null }), "LIMITS_NOT_SET_UP");
  // Paystubs in a correction or from outside are never paid, so the approved payments no longer match.
  for (const kind of ["FIX_MISTAKE", "EXTERNAL_PAY"]) untouched(await bank({ kind }), "APPROVE_AGAIN");
  untouched(await bank({}, { body: { batchHash: "d".repeat(64) } }), "APPROVAL_HASH_MISMATCH");
  const { inputs } = await paymentInputs();
  const renamed = inputs.staff.map((s, i) => (i === 0 ? { ...s, displayName: "Someone Else" } : s));
  untouched(await bank({ staff: renamed }), "APPROVE_AGAIN");
});

test("a risk check stops the file", async () => {
  const { inputs } = await paymentInputs();
  const wrongTotal = await bank({ approval: { ...inputs.approval, totalCents: inputs.approval.totalCents - 1 } });
  untouched(wrongTotal, "RISK_CHECK");
  assert.deepEqual(codesOf(wrongTotal.answer), ["TOTAL_MISMATCH"]);
  untouched(await bank({ history: [] }), "RISK_CHECK");
  untouched(await bank({}, { setup: { now: new Date("2027-05-17T16:00:00Z") } }), "RISK_CHECK");
});

test("stored numbers that are not the approved ones make no file", async () => {
  const b = await storedBank(STAFF_B, ACCOUNT_B);
  const cases: [unknown[], string][] = [
    [[...await storedBank(STAFF_A, "9990009001"), ...b], "ACCOUNT_CHANGED"], // same last-four length, different account
    [[...(await storedBank(STAFF_A, ACCOUNT_A)).slice(1), ...b], "MISSING_ACCOUNT"],
    [[...await storedBank(STAFF_A, ACCOUNT_A, { accountId: RUN }), ...b], "MISSING_ACCOUNT"], // a newer account than the approved one
    [[...await storedBank(STAFF_A, ACCOUNT_A, { owner: STAFF_B }), ...b], "CANNOT_DECRYPT"], // another person's value moved here
  ];
  for (const [rows, code] of cases) {
    const r = await bank({}, { rows });
    assert.equal(r.answer.json.code, code, r.answer.text);
    assert.equal(r.db.count("payroll_file_record"), 0);
  }
});

test("bank settings, keys and funding account must be set up", async () => {
  untouched(await bank({ originator: null }), "BANK_NOT_SET_UP");
  untouched(await bank({}, { setup: { keyring: () => parseKeyring({}) } }), "KEYS_NOT_SET_UP");
  const balanced = { ...(await paymentInputs()).inputs.originator, balanced: true };
  assert.equal((await bank({ originator: balanced })).answer.status, 200);
  assert.equal(parseFundingAccount(undefined), null);
  assert.equal(parseFundingAccount(JSON.stringify({ routingNumber: "1", accountNumber: FUNDING, accountType: "CHECKING" })), null);
  assert.equal(parseFundingAccount(JSON.stringify({ routingNumber: ROUTING, accountNumber: FUNDING, accountType: "CHECKING" }))?.accountNumber, FUNDING);
});

test("agency payments are instructions with last four only; nothing is decrypted", async () => {
  const { answer, db } = await bank({}, { kind: "AGENCY_INSTRUCTIONS" });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.instructions.length, 1);
  assert.match(answer.json.instructions[0].steps[2], /account ending 0077/);
  assert.ok(!answer.text.includes(FUNDING));
  assert.equal(db.count("payroll_sensitive_fetch"), 0);
  assert.equal(db.count("payroll_file_record"), 1);
  untouched(await bank({ agencySites: {} }, { kind: "AGENCY_INSTRUCTIONS" }), "CANNOT_BUILD");
});

test("checks are print jobs; only people paid by check get one", async () => {
  const { answer, db } = await bank({}, { kind: "CHECKS", method: "CHECK" });
  assert.equal(answer.status, 200, answer.text);
  assert.deepEqual(answer.json.checks.map((c: { payeeName: string; checkNumber: string }) => [c.payeeName, c.checkNumber]), [["Synthetic Person B", "1001"]]);
  const [check] = answer.json.checks;
  const lines: { label: string; cents: number }[] = check.stubLines;
  assert.deepEqual(lines[0], { label: "Salary", cents: 350_000 });
  assert.ok(lines.some((l) => l.label === "Social Security, employee" && l.cents < 0));
  assert.equal(lines.reduce((t, l) => t + l.cents, 0), check.amountCents);
  assert.deepEqual([check.micr, check.date], ["PRE_PRINTED_STOCK", PAYDAY]);
  assert.match(check.amountWords, /^[A-Z].* and \d\d\/100 dollars$/);
  for (const secret of [ACCOUNT_A, ACCOUNT_B, ROUTING, FUNDING]) assert.ok(!answer.text.includes(secret));
  assert.equal(db.count("payroll_sensitive_fetch"), 0);
  untouched(await bank({}, { kind: "CHECKS" }), "NOTHING_TO_SEND");
});

/** A contractor run as payroll_payment_inputs returns it: nobody has approved it and nobody was paid before. */
async function contractorRun(payments: Record<string, unknown>[], over: Record<string, unknown> = {}) {
  const { inputs } = await paymentInputs();
  const print = await fingerprintOf(ACCOUNT_C);
  return {
    ...inputs, kind: "US_CONTRACTOR", stubs: [], staff: [], taxDeposits: [], approval: null, history: [],
    contractorPayments: payments, contractor_totals: [{ contractorId: CONTRACTOR, year: 2027, backupWithholding: false, paidCents: 0, pendingCents: 0 }], form1099NecThresholdCents: 210_000,
    accounts: [{ accountId: ACCOUNT_ID_C, last4: "0003", fingerprint: print, ownerId: CONTRACTOR, ownerName: "Synthetic Contractor", accountType: "CHECKING", holder: "BUSINESS", confirmedAt: "2027-01-05T00:00:00+00:00", holdUntil: "2027-01-08T07:00:00+00:00" }],
    reviews: [{ payeeId: CONTRACTOR, code: "NEW_PAYEE", reviewedBy: MANAGER }], checks: [{ payeeId: CONTRACTOR, checkNumber: "1002", addressLines: ["1 Example St"] }], ...over,
  };
}
/** The stored request: no memo when nobody wrote one. */
const pay = (over: Record<string, unknown> = {}) => ({
  paymentId: "contractor-pay-1", contractorId: CONTRACTOR, displayName: "Synthetic Contractor", paidOn: PAYDAY, grossCents: 50_000, reportableCents: 50_000, backupWithholdingCents: 0, netCents: 50_000,
  method: "CHECK", account: null, ...over,
});
const byBank = async () => pay({ method: "ACH", account: { accountId: ACCOUNT_ID_C, last4: "0003", fingerprint: await fingerprintOf(ACCOUNT_C) } });
/** Preview, approve what it showed, then make the file: the way a person does it. */
async function previewThenFile(inputs: Record<string, unknown>, kind: string, handlers: Record<string, Rpc> = {}) {
  const live = { ...inputs };
  const s = start({ payroll_payment_inputs: () => live, ...handlers });
  const preview = await s.ask({ kind: "PAYMENTS_PREVIEW", runId: RUN });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.approval, "NONE");
  live.approval = { batchHash: preview.json.batchHash, totalCents: preview.json.totalCents };
  assert.equal((await s.ask({ kind: "PAYMENTS_PREVIEW", runId: RUN })).json.approval, "CURRENT");
  return { ...s, preview, answer: await s.ask({ kind, runId: RUN, batchHash: preview.json.batchHash }) };
}

test("the bank's own lead time decides the first day a bank file can pay", async () => {
  const ask = { body: { kind: "PAYMENTS_PREVIEW", batchHash: undefined } };
  // Wednesday, May 12; payday is Friday, May 14.
  for (const [bankLeadDays, first] of [[0, "2027-05-13"], [1, "2027-05-13"], [2, "2027-05-14"]] as const) {
    const { answer } = await bank({ bankLeadDays }, ask);
    assert.deepEqual([answer.json.ready, answer.json.firstBankFileDate], [true, first], answer.text);
    assert.equal((await bank({ bankLeadDays })).answer.status, 200);
  }
  const late = await bank({ bankLeadDays: 3 }, ask);
  assert.deepEqual([late.answer.json.ready, codesOf(late.answer)], [false, ["TOO_LATE_FOR_BANK_FILE", "TOO_LATE_FOR_BANK_FILE"]]);
  assert.match(late.answer.json.problems[0].message, /cannot pay before Mon, May 17, 2027/, "weekends do not count");
  untouched(await bank({ bankLeadDays: 3 }), "BANK_DATES");
  untouched(await bank({ bankLeadDays: 0 }, { setup: { now: new Date("2027-05-14T16:00:00Z") } }), "BANK_DATES");
  const unknown = await bank({ bankLeadDays: null }, ask);
  assert.deepEqual([unknown.answer.json.firstBankFileDate, codesOf(unknown.answer)], [null, ["BANK_LEAD_DAYS_MISSING"]]);
  untouched(await bank({ bankLeadDays: null }), "BANK_DATES");
  const checks = await previewThenFile(await contractorRun([pay()], { bankLeadDays: null }), "CHECKS");
  assert.equal(checks.answer.status, 200, "a check does not wait for the bank");
});

test("an administrator who must be the second person can open the preview, and nothing else", async () => {
  const { inputs, hash } = await paymentInputs();
  const s = start({ payroll_payment_inputs: () => inputs }, { role: "ADMIN" });
  assert.equal((await s.ask({ kind: "PAYMENTS_PREVIEW", runId: RUN })).status, 200);
  assert.equal((await s.ask({ kind: "BANK_FILE", runId: RUN, batchHash: hash })).json.code, "NOT_ALLOWED");
  const no = start({ payroll_payment_inputs: () => { throw dbError("42501", "Assigned manager access required"); } }, { role: "ADMIN" });
  assert.equal((await no.ask({ kind: "PAYMENTS_PREVIEW", runId: RUN })).status, 403);
});

test("contractors paid by check get a print job without any paystub", async () => {
  const { answer } = await previewThenFile(await contractorRun([pay({ backupWithholdingCents: 12_000, netCents: 38_000, reportedOrWithheldLastYear: true })], {
    contractor_totals: [{ contractorId: CONTRACTOR, year: 2027, backupWithholding: true, paidCents: 0, pendingCents: 0 }],
  }), "CHECKS");
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.checks[0].amountCents, 38_000);
  assert.deepEqual(answer.json.checks[0].stubLines, [{ label: "Amount billed", cents: 50_000 }, { label: "Backup withholding", cents: -12_000 }]);
});

test("contractors are paid through the bank file to their stored account", async () => {
  const rows = await storedBank(CONTRACTOR, ACCOUNT_C, { accountId: ACCOUNT_ID_C });
  const { answer, db } = await previewThenFile(await contractorRun([await byBank()]), "BANK_FILE", { payroll_sensitive_fetch: () => rows });
  assert.equal(answer.status, 200, answer.text);
  assert.ok(bytesOf(answer).includes(ACCOUNT_C));
  assert.equal(answer.json.summary.totalCreditCents, 50_000);
  assert.deepEqual(db.calls.find((c) => c.name === "payroll_sensitive_fetch")!.args.p_staff, [CONTRACTOR]);
  const [item] = db.calls.find((c) => c.name === "payroll_file_record")!.args.p_items as Record<string, unknown>[];
  assert.deepEqual([item.purpose, item.payeeKind, item.payeeId, item.accountId, item.amountCents], ["CONTRACTOR", "CONTRACTOR", CONTRACTOR, ACCOUNT_ID_C, 50_000]);
});

test("a contractor's replaced account is not paid", async () => {
  const run = await contractorRun([await byBank()]);
  const newer = { ...run.accounts[0], accountId: ACCOUNT_ID_B, last4: "0002" };
  const { preview, answer } = await previewThenFile({ ...run, accounts: [newer, ...run.accounts] }, "BANK_FILE");
  assert.deepEqual(codesOf(preview), ["NEW_PAYEE", "ACCOUNT_REPLACED"]); // the first is reviewed, so it is shown but does not block
  assert.deepEqual(codesOf(answer), ["ACCOUNT_REPLACED"]);
});

test("card payments and transfers abroad are noted or listed, never put in a file", async () => {
  const transfer = { paymentId: "abroad-1", contractorId: CONTRACTOR, payeeName: "Synthetic Contractor", amountMinorUnits: 50_000, currency: "USD", feePayer: "CLINIC", service: "Synthetic Transfers", sendOn: PAYDAY };
  const cardRun = await contractorRun([pay({ method: "CARD_OR_PAYMENT_APP" })]);
  const card = await start({ payroll_payment_inputs: () => cardRun }).ask({ kind: "PAYMENTS_PREVIEW", runId: RUN });
  assert.deepEqual([card.json.payments, card.json.totalCents], [[], 0]);
  assert.match(card.json.notes[0], /nothing is sent from here/);
  const abroad = [pay({ method: "INTERNATIONAL_TRANSFER" })];
  const { preview, answer } = await previewThenFile(await contractorRun(abroad, { kind: "NON_US_CONTRACTOR", internationalTransfers: [transfer] }), "AGENCY_INSTRUCTIONS");
  assert.equal(preview.json.internationalTransfers.length, 1);
  assert.equal(answer.json.internationalTransfers[0].amountMinorUnits, 50_000);
  const { service: _service, ...unnamed } = transfer;
  const named = await contractorRun(abroad, { kind: "NON_US_CONTRACTOR", internationalTransfers: [unnamed], transferService: "Synthetic Wires" });
  assert.equal((await start({ payroll_payment_inputs: () => named }).ask({ kind: "PAYMENTS_PREVIEW", runId: RUN })).json.internationalTransfers[0].service, "Synthetic Wires");
  const run = await contractorRun(abroad);
  assert.equal((await start({ payroll_payment_inputs: () => run }).ask({ kind: "PAYMENTS_PREVIEW", runId: RUN })).json.code, "CANNOT_BUILD");
});

test("a contractor payment sent again has its own key", async () => {
  const preview = async (over: Record<string, unknown>) => {
    const run = await contractorRun([pay()], over);
    return (await start({ payroll_payment_inputs: () => run }).ask({ kind: "PAYMENTS_PREVIEW", runId: RUN })).json;
  };
  const first = await preview({});
  const again = await preview({ sending_again: true, payment_started: true });
  assert.deepEqual([again.sendingAgain, again.paymentStarted, again.totalCents], [true, true, first.totalCents]);
  assert.notEqual(again.payments[0].idempotencyKey, first.payments[0].idempotencyKey);
});

test("the preview shows the exact hash and total the files need, last four digits only, and decrypts nothing", async () => {
  const { answer, db, hash, inputs } = await bank({ approval: null }, { body: { kind: "PAYMENTS_PREVIEW", batchHash: undefined }, setup: { keyring: () => { throw new Error("no key is needed"); } } });
  assert.equal(answer.status, 200, answer.text);
  const p = answer.json;
  assert.deepEqual([p.batchHash, p.approval, p.ready, p.problems], [hash, "NONE", true, []]);
  assert.deepEqual(p.payments.filter((x: { purpose: string }) => x.purpose === "NET_PAY").map((x: { payeeId: string; accountLast4: string; amountCents: number }) => [x.payeeId, x.accountLast4, x.amountCents]),
    inputs.stubs.map((s, i) => [s.staffId, i === 0 ? "0001" : "0002", s.netCents]));
  assert.equal(p.payments.reduce((t: number, x: { amountCents: number }) => t + x.amountCents, 0), p.totalCents);
  assert.deepEqual(db.calls.map((c) => c.name), ["payroll_payment_inputs", "payroll_payments_read", "payroll_law_read"]);
  for (const secret of [ACCOUNT_A, ACCOUNT_B, ROUTING, FUNDING, inputs.accounts[0].fingerprint]) assert.ok(!answer.text.includes(secret));
});

test("pay split between two accounts goes to both, and a lowered tax payment is explained", async () => {
  const { inputs } = await paymentInputs();
  const second = { accountId: ACCOUNT_ID_C, last4: "0003", fingerprint: await fingerprintOf(ACCOUNT_C) };
  const [a, b] = inputs.staff;
  const { rule: _rule, ...first } = a.destinations[0];
  const live = {
    ...inputs, approval: null, staff: [{ ...a, destinations: [{ account: second, rule: { kind: "FIXED", cents: 10_000 } }, { ...first, rule: { kind: "REMAINDER" } }] }, b],
    accounts: [{ ...inputs.accounts[0], ...second }, ...inputs.accounts], history: inputs.history.map((h) => ({ ...h, paidAccountFingerprints: [...h.paidAccountFingerprints, second.fingerprint] })),
    taxDeposits: inputs.taxDeposits.map((d) => ({ ...d, adjustments: [{ run_id: REQUEST, cents: -1234 }] })),
  };
  const rows = [...await bankRows(), ...await storedBank(STAFF_A, ACCOUNT_C, { accountId: ACCOUNT_ID_C })];
  const { preview, answer } = await previewThenFile(live, "BANK_FILE", { payroll_sensitive_fetch: () => rows });
  assert.deepEqual(preview.json.problems, []);
  assert.match(preview.json.notes[0], /\$12\.34 less/);
  assert.equal(answer.status, 200, answer.text);
  const net = inputs.stubs.find((s) => s.staffId === STAFF_A)!.netCents;
  assert.deepEqual(preview.json.payments.filter((p: { payeeId: string }) => p.payeeId === STAFF_A).map((p: { accountLast4: string; amountCents: number }) => [p.accountLast4, p.amountCents]), [["0003", 10_000], ["0001", net - 10_000]]);
  assert.equal(answer.json.summary.totalCreditCents, inputs.stubs.reduce((t, s) => t + s.netCents, 0));
});

test("the preview lists every problem at once and says which a pay manager can clear", async () => {
  const ask = { body: { kind: "PAYMENTS_PREVIEW", batchHash: undefined } };
  const { inputs } = await paymentInputs();
  const [a, b] = inputs.accounts;
  const { answer } = await bank({ history: [], limits: null, originator: null, accounts: [{ ...a, confirmedAt: null }, b], approval: { batchHash: "e".repeat(64), totalCents: 1 } }, ask);
  assert.equal(answer.status, 200, answer.text);
  assert.deepEqual([answer.json.approval, answer.json.ready], ["OUT_OF_DATE", false]);
  const seen = answer.json.problems.map((p: { code: string; about: string | null; reviewable: boolean; file: string | null }) => [p.code, p.about, p.reviewable, p.file]);
  assert.deepEqual(seen, [
    ["LIMITS_NOT_SET_UP", null, false, null], ["NEW_PAYEE", STAFF_A, true, null], ["NEW_PAYEE", STAFF_B, true, null],
    ["ACCOUNT_NOT_CONFIRMED", STAFF_A, false, "BANK_FILE"], ["BANK_NOT_SET_UP", null, false, "BANK_FILE"],
  ]);
  const reviews = [STAFF_A, STAFF_B].map((payeeId) => ({ payeeId, code: "NEW_PAYEE", reviewedBy: MANAGER }));
  const reviewed = await bank({ history: [], reviews }, ask);
  assert.deepEqual([reviewed.answer.json.ready, reviewed.answer.json.problems.length], [true, 2]);
  assert.deepEqual(codesOf((await bank({ agencySites: {} }, ask)).answer), ["AGENCY_NOT_CONFIGURED"]);
  assert.deepEqual([...new Set(codesOf((await bank({}, { ...ask, setup: { now: new Date("2027-05-14T16:00:00Z") } })).answer))], ["TOO_LATE_FOR_BANK_FILE"]);
  assert.equal((await bank({ written: false }, ask)).answer.json.code, "NOT_CALCULATED");
});

// The payday has passed.
const LATE = new Date("2027-07-06T16:00:00Z");
const back = (staffIds: string[], since = staffIds) => ({ staffIds, paymentIds: [], afterApproval: { staffIds: since, paymentIds: [] } });
const list = (items: Record<string, unknown>[], over: Record<string, unknown> = {}) => ({ ...FILE, kind: "CHECKS", items, ...over });
const waits = (payee: string) => ({ payee_id: payee, payee_kind: "STAFF", name: "Synthetic Person", payment_id: null, amount_cents: 100, problem: "NOT_IN_A_FILE", reason: "Not in a payment file or check list yet" });
/** Both people by check, approved. */
async function bothByCheck(over: Record<string, unknown> = {}) {
  const { inputs } = await paymentInputs({}, "CHECK");
  const live = {
    ...inputs, taxDeposits: [], accounts: [], staff: inputs.staff.map((s) => ({ ...s, method: "CHECK", destinations: [] })), checks: [STAFF_A, STAFF_B].map((payeeId, i) => ({ payeeId, checkNumber: `100${i}`, addressLines: ["1 Example St"] })),
    history: inputs.history, approval: null as { batchHash: string; totalCents: number } | null,
  };
  const p = (await start({ payroll_payment_inputs: () => live }).ask({ kind: "PAYMENTS_PREVIEW", runId: RUN })).json;
  return { ...live, approval: { batchHash: p.batchHash as string, totalCents: p.totalCents as number }, keys: p.payments.map((x: { idempotencyKey: string }) => x.idempotencyKey) as string[], ...over };
}
const names = (a: Answer) => a.json.checks.map((c: { payeeName: string }) => c.payeeName);

test("a check list canceled after the payday can be made again; a bank file cannot", async () => {
  const live = await bothByCheck();
  const s = start({ payroll_payment_inputs: () => live, payroll_payments_read: () => paymentsRead({ files: [list([], { status: "VOIDED" })], outstanding: [waits(STAFF_A), waits(STAFF_B)] }) }, { now: LATE });
  const preview = await s.ask({ kind: "PAYMENTS_PREVIEW", runId: RUN });
  assert.deepEqual([preview.json.ready, preview.json.approval, preview.json.approvalNeeded], [true, "CURRENT", false], preview.text);
  assert.deepEqual(preview.json.problems.map((p: { code: string; blocking: boolean }) => [p.code, p.blocking]), [["DATE_IN_PAST", false], ["DATE_IN_PAST", false]]);
  const made = await s.ask({ kind: "CHECKS", runId: RUN, batchHash: live.approval.batchHash });
  assert.deepEqual([made.status, names(made)], [200, ["Synthetic Person A", "Synthetic Person B"]], made.text);
  const deposit = await bank({}, { setup: { now: LATE } });
  untouched(deposit, "RISK_CHECK");
  assert.ok(deposit.answer.json.problems.some((p: { code: string }) => p.code === "DATE_IN_PAST"));
});

test("after one person is reversed the approval still covers the others, and that person is never paid", async () => {
  const live = await bothByCheck({ taken_back: back([STAFF_B]) });
  const s = start({ payroll_payment_inputs: () => live, payroll_payments_read: () => paymentsRead({ outstanding: [waits(STAFF_A)] }) }, { now: LATE });
  const preview = await s.ask({ kind: "PAYMENTS_PREVIEW", runId: RUN });
  assert.deepEqual([preview.json.approval, preview.json.approvalNeeded, preview.json.batchHash], ["CURRENT", false, live.approval.batchHash]);
  assert.deepEqual(preview.json.payments.map((p: { payeeId: string }) => p.payeeId), [STAFF_A]);
  assert.equal(preview.json.totalCents, live.stubs.find((x) => x.staffId === STAFF_A)!.netCents);
  assert.ok(!preview.json.problems.some((p: { message: string }) => p.message.includes("Person B")));
  const made = await s.ask({ kind: "CHECKS", runId: RUN, batchHash: preview.json.batchHash });
  assert.deepEqual([made.status, names(made)], [200, ["Synthetic Person A"]], made.text);
  const record = s.db.calls.find((c) => c.name === "payroll_file_record")!.args;
  assert.deepEqual([record.p_batch_hash, (record.p_items as { payeeId: string }[]).map((i) => i.payeeId)], [live.approval.batchHash, [STAFF_A]]);
  // Taken back before the approval: the approval is for the rest alone, so the old one does not count.
  const older = await start({ payroll_payment_inputs: () => ({ ...live, taken_back: back([STAFF_B], []) }) }, { now: LATE }).ask({ kind: "CHECKS", runId: RUN, batchHash: live.approval.batchHash });
  assert.equal(older.json.code, "APPROVE_AGAIN");
});

test("a person reversed out of a bank payroll is not in the bank file", async () => {
  const { answer, db } = await bank({ taken_back: back([STAFF_B]) });
  assert.equal(answer.status, 200, answer.text);
  assert.ok(!bytesOf(answer).includes(ACCOUNT_B));
  assert.deepEqual((db.calls.find((c) => c.name === "payroll_file_record")!.args.p_items as { payeeId: string }[]).map((i) => i.payeeId), [STAFF_A]);
  assert.deepEqual(db.calls.find((c) => c.name === "payroll_sensitive_fetch")!.args.p_staff, [STAFF_A], "their bank details are not opened");
});

test("someone already handed a check is not checked again or given another one", async () => {
  const live = await bothByCheck({ payment_started: true });
  const paid = { idempotency_key: live.keys[0], payee_id: STAFF_A, amount_cents: live.stubs.find((x) => x.staffId === STAFF_A)!.netCents, paid_on: "2027-06-15", returned: null, void: false };
  const history = live.history.filter((h) => h.payeeId !== STAFF_A);
  const files = (item: Record<string, unknown>) => ({ payroll_payment_inputs: () => ({ ...live, history }), payroll_payments_read: () => paymentsRead({ files: [list([item], { status: "SENT" })], outstanding: [waits(STAFF_B)] }) });
  const ask = { kind: "CHECKS", runId: RUN, batchHash: live.approval.batchHash };
  const made = await start(files(paid), { now: LATE }).ask(ask);
  assert.deepEqual([made.status, names(made)], [200, ["Synthetic Person B"]], made.text);
  // One that came back, was voided or never went out is looked at in full: with no pay history, this payee needs a review.
  for (const over of [{ returned: { reason: "Synthetic" } }, { void: true }, { paid_on: null }]) {
    assert.equal((await start(files({ ...paid, ...over }), { now: LATE }).ask(ask)).json.code, "RISK_CHECK", JSON.stringify(over));
  }
});

test("changed payments ask for approval again, unless an open list already holds everyone", async () => {
  const live = await bothByCheck();
  const changed = { ...live, staff: live.staff.map((s, i) => (i === 0 ? { ...s, displayName: "Someone Else" } : s)) };
  const look = async (files: unknown[], outstanding: unknown[], over: Record<string, unknown> = {}) => {
    const p = (await start({ payroll_payment_inputs: () => ({ ...changed, ...over }), payroll_payments_read: () => paymentsRead({ files, outstanding }) }).ask({ kind: "PAYMENTS_PREVIEW", runId: RUN })).json;
    return [p.approval, p.approvalNeeded];
  };
  assert.deepEqual(await look([], []), ["OUT_OF_DATE", true]);
  assert.deepEqual(await look([list([])], [{ ...waits(STAFF_A), problem: "NOT_SENT" }]), ["CURRENT", false]);
  assert.deepEqual(await look([list([])], [waits(STAFF_A)]), ["OUT_OF_DATE", true]);
  assert.deepEqual(await look([list([])], [], { approvalNeeded: true }), ["OUT_OF_DATE", true]);
  assert.deepEqual(await look([], [], { approval: null }), ["NONE", true]);
});

test("a tax payment by check is left for a person to write", async () => {
  const { inputs } = await paymentInputs({}, "CHECK");
  const taxDeposits = [{ ...inputs.taxDeposits[0], method: "CHECK" }];
  const { preview, answer } = await previewThenFile({ ...inputs, taxDeposits, approval: null }, "CHECKS");
  assert.deepEqual(codesOf(preview), ["WRITE_THIS_CHECK"]);
  assert.equal(preview.json.ready, true);
  assert.deepEqual(answer.json.checks.map((c: { payeeName: string }) => c.payeeName), ["Synthetic Person B"]);
});

const AFTER_JUNE = new Date("2027-07-06T16:00:00Z");
async function filing(body: Record<string, unknown>, over: Record<string, unknown> = {}, rows?: unknown[], handlers: Record<string, Rpc> = {}, setup: Setup = { now: AFTER_JUNE }) {
  const inputs = await filingInputs(over);
  const stored = rows ?? await ssnRows();
  const s = start({ payroll_filing_inputs: () => inputs, payroll_sensitive_fetch: () => stored, ...handlers }, setup);
  return { ...s, answer: await s.ask(body) };
}

test("quarterly Colorado wage files", async () => {
  for (const kind of ["CO_UI_WAGES", "CO_FAMLI_WAGES"]) {
    const { answer, db } = await filing({ kind, year: 2027, quarter: 2 });
    assert.equal(answer.status, 200, answer.text);
    const bytes = bytesOf(answer);
    assert.ok(bytes.includes(SSN_A) && bytes.includes(SSN_B));
    assert.ok(!JSON.stringify({ ...answer.json, file: null }).includes(SSN_A));
    const fetched = db.calls.find((c) => c.name === "payroll_sensitive_fetch")!.args;
    assert.deepEqual([fetched.p_purpose, fetched.p_fields], [kind, ["SSN"]]);
    assert.equal(fetched.p_approval, exportApproved().id, "the approval this file is made under");
    assert.equal(db.calls.find((c) => c.name === "payroll_file_record")!.args.p_period, "2027-Q2");
  }
});

test("a saved state account number is cleaned before the file is made, and a wrong one is refused in plain words", async () => {
  const good = (await filingInputs()).employer;
  const ask = (kind: string, employer: Record<string, unknown>) =>
    filing(kind === "CO_W2" ? { kind, year: 2027, draft: true } : { kind, year: 2027, quarter: 2 }, { employer: { ...good, ...employer } });
  for (const [kind, saved, inFile] of [
    ["CO_UI_WAGES", { coUiAccount: "0123-4569" }, "01234569,"], ["CO_FAMLI_WAGES", { coFamliId: "123-456-7890" }, ",1234567890,"], ["CO_W2", { coWithholdingAccount: "87654321-0001" }, "87654321"],
  ] as const) {
    const { answer } = await ask(kind, saved);
    assert.equal(answer.status, 200, answer.text);
    assert.ok(bytesOf(answer).includes(inFile), kind);
  }
  for (const [kind, saved, words] of [
    ["CO_UI_WAGES", { coUiAccount: "123" }, /must be 8 digits.*employer setup/], ["CO_FAMLI_WAGES", { coFamliId: "123" }, /must be 10 digits.*employer setup/],
    ["CO_W2", { coWithholdingAccount: "123" }, /must be 8 digits.*employer setup/],
  ] as const) {
    const { answer, db } = await ask(kind, saved);
    assert.deepEqual([answer.status, answer.json.code], [409, "ACCOUNT_NUMBER_WRONG"], answer.text);
    assert.match(answer.json.error, words);
    assert.equal(db.count("payroll_sensitive_fetch"), 0, "no Social Security number is read for a file that cannot be made");
  }
});

test("year-end wage files: a year with no layout is refused, and a practice file is marked", async () => {
  for (const kind of ["W2_EFW2", "CO_W2"]) {
    const real = await filing({ kind, year: 2027 }, {}, undefined, {}, { now: new Date("2028-01-05T16:00:00Z") });
    assert.equal(real.answer.status, 409);
    assert.match(real.answer.json.error, /wage file layout for 2027 is not in the app yet/);
    assert.equal(real.db.count("payroll_file_record"), 0);
    const draft = await filing({ kind, year: 2027, draft: true });
    assert.equal(draft.answer.status, 200, draft.answer.text);
    assert.equal(draft.answer.json.draft, true);
    assert.equal(draft.answer.json.layoutConfirmed, false);
    assert.equal(draft.db.calls.find((c) => c.name === "payroll_file_record")!.args.p_draft, true);
    assert.match(draft.answer.json.file.name, /^DRAFT-DO-NOT-SEND-/);
    assert.ok(bytesOf(draft.answer).includes(SSN_A));
  }
});

test("filing refusals name what is missing and for whom", async () => {
  const good = await filingInputs();
  const ask = { kind: "CO_UI_WAGES", year: 2027, quarter: 2 };
  const cases: [Record<string, unknown>, Record<string, unknown>, unknown[] | undefined, string, RegExp][] = [
    [ask, { employer: null }, undefined, "EMPLOYER_MISSING", /legal name/],
    [ask, { employer: { ...good.employer, coUiAccount: null } }, undefined, "EMPLOYER_MISSING", /unemployment account/],
    [ask, { settings: null }, undefined, "SETUP_MISSING", /unemployment rates/],
    [ask, { people: [good.people[0]] }, undefined, "PEOPLE_MISSING", new RegExp(STAFF_B)],
    [ask, {}, (await ssnRows()).slice(1), "PEOPLE_MISSING", /Synthetic Alpha needs a Social Security number/],
    [ask, { stubs: [] }, undefined, "NOTHING_TO_REPORT", /zero report/],
    [{ kind: "W2_EFW2", year: 2027, draft: true }, { people: good.people.map((p) => ({ ...p, address: null })) }, undefined, "PEOPLE_MISSING", /home address/],
    [{ kind: "CO_UI_WAGES", year: 2027 }, {}, undefined, "BAD_REQUEST", /quarter/],
    [{ kind: "W2_EFW2", year: 2027, quarter: 1 }, {}, undefined, "BAD_REQUEST", /whole year/],
    [{ kind: "OTHER" }, {}, undefined, "BAD_REQUEST", /which file/],
  ];
  for (const [body, over, rows, code, words] of cases) {
    const { answer, db } = await filing(body, over, rows);
    assert.equal(answer.json.code, code, answer.text);
    assert.match(answer.text, words);
    assert.equal(db.count("payroll_file_record"), 0);
  }
  assert.ok(good.stubs.every((s) => [STAFF_A, STAFF_B].includes(s.staffId)));
});

test("nothing is shown as ready or built for a year whose signatures were taken back after the run was calculated", async () => {
  const taken = { payroll_law_read: (a: Record<string, unknown>) => lawFacts({ year: a.p_year, signed_off: false, tables_version: null, signoffs: [] }) };
  const preview = await bank({}, { body: { kind: "PAYMENTS_PREVIEW", batchHash: undefined }, handlers: taken });
  assert.equal(preview.answer.json.ready, false);
  assert.ok(preview.answer.json.problems.some((p: { code: string; blocking: boolean }) => p.code === "TAX_YEAR_NOT_READY" && p.blocking));
  for (const kind of ["BANK_FILE", "CHECKS", "AGENCY_INSTRUCTIONS"]) untouched(await bank({}, { kind, handlers: taken }), "TAX_YEAR_NOT_READY");
});

test("the preview says what is still to be paid, and which way each person is paid and why", async () => {
  const { inputs } = await paymentInputs();
  const why = "Their bank account is not confirmed yet";
  const left = { payee_id: STAFF_A, payee_kind: "STAFF", name: "Synthetic Person A", payment_id: null, amount_cents: 100, problem: "NOT_SENT", reason: "The bank file with this payment was not marked as sent" };
  const staff = inputs.staff.map((s, i) => (i === 0 ? { ...s, requestedMethod: "ACH", methodReason: why } : s));
  const { answer } = await bank({ staff }, { body: { kind: "PAYMENTS_PREVIEW", batchHash: undefined }, handlers: { payroll_payments_read: () => paymentsRead({ outstanding: [left, { ...left, payee_id: "IRS_941", payee_kind: "AGENCY", name: null }] }) } });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.paymentComplete, false);
  assert.deepEqual(answer.json.outstanding.map((o: { problem: string; amountCents: number }) => [o.problem, o.amountCents]), [["NOT_SENT", 100], ["NOT_SENT", 100]]);
  assert.match(answer.json.outstanding[1].name, /IRS/);
  assert.deepEqual([answer.json.methods[0].requested, answer.json.methods[0].reason, answer.json.methods[1].reason], ["ACH", why, null]);
});

const FILE = { id: REQUEST, kind: "BANK_FILE", file_name: "first.ach", status: "MADE", resend: false };
test("a file is marked sent; if another took its place, the refusal names the one that counts", async () => {
  const sent = start({ payroll_payments_read: () => paymentsRead({ payment_complete: true, files: [FILE] }), payroll_file_sent: (a) => ({ id: a.p_file, action: "file_sent", sent_on: "2027-05-12" }) });
  const ok = await sent.ask({ kind: "MARK_SENT", runId: RUN, fileId: REQUEST });
  assert.deepEqual([ok.status, ok.json.sentOn, ok.json.paymentComplete], [200, "2027-05-12", true], ok.text);
  assert.deepEqual(sent.db.calls.find((c) => c.name === "payroll_file_sent")!.args, { p_file: REQUEST, p_sent_on: null });

  let reads = 0;
  const raced = start({
    payroll_payments_read: () => paymentsRead({ files: reads++ === 0 ? [FILE] : [{ ...FILE, status: "REPLACED" }, { ...FILE, id: STAFF_B, file_name: "second.ach" }] }),
    payroll_file_sent: () => { throw dbError("PT409", "This file was replaced and second.ach is the current one", "FILE_NOT_CURRENT"); },
  });
  const no = await raced.ask({ kind: "MARK_SENT", runId: RUN, fileId: REQUEST });
  assert.deepEqual([no.status, no.json.code, no.json.problems[0].about], [409, "FILE_NOT_CURRENT", STAFF_B]);
  assert.match(no.json.problems[0].message, /second\.ach/);
  assert.equal((await sent.ask({ kind: "MARK_SENT", runId: RUN, fileId: STAFF_A })).json.code, "WRONG_RUN");
  assert.equal((await sent.ask({ kind: "MARK_SENT", runId: RUN, fileId: REQUEST, sentOn: "2027-02-30" })).json.code, "BAD_DATE");
});

test("checks need the day they were handed over, in the year of their payday", async () => {
  const mark = async (file: Record<string, unknown>, sentOn?: string) => {
    const s = start({ payroll_payments_read: () => paymentsRead({ files: [{ ...FILE, ...file }] }), payroll_file_sent: (a) => ({ id: a.p_file, action: "file_sent", sent_on: a.p_sent_on ?? "2028-01-05" }) });
    return { answer: await s.ask({ kind: "MARK_SENT", runId: RUN, fileId: REQUEST, ...(sentOn ? { sentOn } : {}) }), saved: s.db.count("payroll_file_sent") };
  };
  const checks = { kind: "CHECKS", payday: "2027-12-30" };
  // Marked in January, handed over in December.
  const good = await mark(checks, "2027-12-30");
  assert.deepEqual([good.answer.status, good.answer.json.sentOn, good.answer.json.payday], [200, "2027-12-30", "2027-12-30"], good.answer.text);
  const none = await mark(checks);
  assert.deepEqual([none.answer.status, none.answer.json.code, none.saved], [400, "BAD_DATE", 0]);
  assert.match(none.answer.json.error, /day these checks were handed over/);
  const late = await mark(checks, "2028-01-05");
  assert.deepEqual([late.answer.status, late.answer.json.code, late.saved], [409, "WRONG_YEAR", 0]);
  assert.match(late.answer.json.error, /take back the pay.*new payroll with a payday in 2028.*rest of this check list stays/);
  assert.equal((await mark({ kind: "CHECKS", payday: "2028-01-04" }, "2027-12-30")).answer.json.code, "WRONG_YEAR");
  // A check sent again after the first came back stays in its year. A bank file may go up in December for a January payday.
  assert.equal((await mark({ ...checks, resend: true }, "2028-01-05")).answer.status, 200);
  assert.equal((await mark({ kind: "BANK_FILE", payday: "2028-01-04" }, "2027-12-30")).answer.status, 200);
});

test("wage files list pay that is not marked as sent, and still count it by payday", async () => {
  const over = { unsentPay: [{ runId: RUN, payday: "2027-05-14", staffIds: [STAFF_A] }] };
  const { answer } = await filing({ kind: "CO_UI_WAGES", year: 2027, quarter: 2 }, over);
  assert.equal(answer.status, 200, answer.text);
  assert.match(answer.json.checks.filter((c: { ok: boolean }) => !c.ok).map((c: { message: string }) => c.message).join(" "), /Synthetic Alpha.*2027-05-14.*not marked as sent/);
  assert.ok(bytesOf(answer).includes(SSN_A));
});

test("a made file comes back with its id and when it was handed out; replacing one needs the person's check", async () => {
  const { answer, db } = await bank({}, { body: { replaceReason: "The download was lost", notSent: true } });
  const record = db.calls.find((c) => c.name === "payroll_file_record")!.args;
  assert.deepEqual([answer.json.fileId, answer.json.handedOutAt, record.p_confirm_replace], [record.p_id, "2027-05-12T16:00:00.000Z", true]);
  const out = await bank({}, { handlers: { payroll_file_record: () => { throw dbError("PT409", "Synthetic Manager took this file a moment ago", "FILE_HANDED_OUT"); } } });
  assert.equal(out.answer.json.code, "FILE_HANDED_OUT");
});

test("every file with Social Security numbers, practice or not, needs a second person's yes before any number is opened", async () => {
  const kinds = [{ kind: "W2_EFW2", year: 2027 }, { kind: "CO_UI_WAGES", year: 2027, quarter: 2 }, { kind: "CO_FAMLI_WAGES", year: 2027, quarter: 2 }, { kind: "CO_W2", year: 2027 }];
  for (const body of kinds) {
    for (const draft of [true, false]) {
      for (const [name, answer] of [["nobody", () => null], ["the same person", () => ({ id: REQUEST, approved_by: MANAGER })]] as const) {
        const r = await filing({ ...body, ...(body.kind === "W2_EFW2" ? { draft } : {}) }, {}, undefined, { payroll_export_approval_read: answer }, { now: new Date("2028-01-05T16:00:00Z") });
        assert.equal(r.answer.json.code, "EXPORT_NOT_APPROVED", `${body.kind} ${name}: ${r.answer.text}`);
        assert.equal(r.db.count("payroll_sensitive_fetch"), 0);
      }
    }
  }
  // Until the database can hold that approval, nothing is made.
  const missing = await filing(kinds[0], {}, undefined, { payroll_export_approval_read: () => { throw dbError("PGRST202", "Could not find the function"); } }, { now: new Date("2028-01-05T16:00:00Z") });
  assert.ok(missing.answer.status >= 400);
  assert.equal(missing.db.count("payroll_sensitive_fetch"), 0);
});

test("a real filing file needs the period to be over and its year signed", async () => {
  const body = { kind: "CO_UI_WAGES", year: 2027, quarter: 2 };
  assert.equal((await filing(body, {}, undefined, {}, {})).answer.json.code, "PERIOD_NOT_OVER");
  const open = await filing(body, {}, undefined, { payroll_law_read: (a) => lawFacts({ year: a.p_year, signed_off: false, tables_version: null, signoffs: [] }) });
  assert.equal(open.answer.json.code, "TAX_YEAR_NOT_READY");
  assert.equal(open.db.count("payroll_sensitive_fetch"), 0);
});
