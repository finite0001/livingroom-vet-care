// In every failure, the answer, the log and the console are searched for the
// synthetic Social Security, routing and account numbers and the keys.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";
import { createAccountingHandler } from "../../supabase/functions/_shared/payroll/server/accounting.ts";
import { createAuditAnchorHandler } from "../../supabase/functions/_shared/payroll/server/audit-anchor.ts";
import { fromBase64, toBase64 } from "../../supabase/functions/_shared/payroll/server/crypto.ts";
import { createFilesHandler } from "../../supabase/functions/_shared/payroll/server/files.ts";
import { createLawHandler } from "../../supabase/functions/_shared/payroll/server/law.ts";
import { createSensitiveHandler } from "../../supabase/functions/_shared/payroll/server/sensitive.ts";
import { ACCOUNT_A, calcInputs, CONTRACTOR, dbError, post, REQUEST, RING, ROUTING, RUN, SECRETS, send, SSN_A, STAFF_A, storedSsn, world } from "./helpers.ts";
import type { Rpc, Setup } from "./helpers.ts";
import { bankRows, filingInputs, paymentInputs, recordFile, ssnRows } from "./payments-fixture.ts";

const FORBIDDEN = [...SECRETS, toBase64(RING.keys.k1), toBase64(RING.fingerprintKey)];
/** A worst case: the database repeats everything it was given. */
const everything = `boom ${SECRETS.join(" ")}`;
const throws = (code: string): Rpc => () => { throw dbError(code, everything); };
type Make = (deps: ReturnType<typeof world>["deps"]) => (r: Request) => Promise<Response>;

async function quiet(name: string, make: Make, body: unknown, handlers: Record<string, Rpc>, setup: Setup = {}) {
  const printed: string[] = [];
  const methods = ["log", "error", "warn", "info", "debug"] as const;
  const real = methods.map((m) => console[m]);
  methods.forEach((m) => { console[m] = (...args: unknown[]) => { printed.push(args.map(String).join(" ")); }; });
  try {
    const w = world({ ...setup, handlers });
    const answer = await send(make(w.deps), post(body));
    assert.ok(answer.status >= 400, `${name} should have failed`);
    assert.equal(w.logs.length, 1, name);
    assert.deepEqual(Object.keys(w.logs[0]).sort(), ["code", "fn", "status"]);
    const seen = answer.text + JSON.stringify(w.logs) + printed.join("\n");
    for (const secret of FORBIDDEN) assert.ok(!seen.includes(secret), `${name} leaked a number`);
    // What is written for the file record must be clean too.
    for (const c of w.db.calls.filter((c) => c.name === "payroll_file_record")) for (const secret of FORBIDDEN) assert.ok(!JSON.stringify(c.args).includes(secret));
  } finally {
    methods.forEach((m, i) => { console[m] = real[i]; });
  }
}

const bank = { requestId: REQUEST, staffId: STAFF_A, kind: "BANK", routingNumber: ROUTING, accountNumber: ACCOUNT_A, accountNumberAgain: ACCOUNT_A, accountType: "CHECKING" };
const ssn = { requestId: REQUEST, staffId: STAFF_A, kind: "SSN", ssn: SSN_A };

test("payroll-sensitive leaks nothing when it fails", async () => {
  for (const code of ["23514", "PT409", "42501", "XX000", "PGRST202"]) {
    await quiet(`ssn ${code}`, createSensitiveHandler, ssn, { payroll_sensitive_write: throws(code) });
    await quiet(`bank ${code}`, createSensitiveHandler, bank, { payroll_bank_account_write: throws(code) });
  }
  const ein = { requestId: REQUEST, staffId: CONTRACTOR, kind: "EIN", ein: SSN_A };
  for (const code of ["23514", "PT409", "XX000"]) await quiet(`ein ${code}`, createSensitiveHandler, ein, { payroll_sensitive_write: throws(code) });
  await quiet("bad EIN", createSensitiveHandler, { ...ein, ein: `${SSN_A}0` }, {});
  await quiet("mismatch", createSensitiveHandler, { ...bank, accountNumberAgain: "1" }, {});
  await quiet("wrong kind", createSensitiveHandler, { ...ssn, kind: ACCOUNT_A }, {});
  await quiet("extra key", createSensitiveHandler, { ...ssn, [ACCOUNT_A]: ROUTING }, {});
  await quiet("bad SSN", createSensitiveHandler, { ...ssn, ssn: `${SSN_A}0` }, {});
  await quiet("bad JSON", createSensitiveHandler, `{"ssn":${SSN_A} x`, {});
  await quiet("bad keys", createSensitiveHandler, ssn, {}, { keyring: () => { throw new Error(everything); } });
  await quiet("odd answer", createSensitiveHandler, ssn, { payroll_sensitive_write: () => ({ id: everything }) });
});

test("payroll-files leaks nothing when it fails", async () => {
  const { inputs, hash } = await paymentInputs();
  const rows = await bankRows();
  const ask = { kind: "BANK_FILE", runId: RUN, batchHash: hash };
  const good: Record<string, Rpc> = { payroll_payment_inputs: () => inputs, payroll_sensitive_fetch: () => rows, payroll_file_record: recordFile };
  const tampered = rows.map((r) => {
    const bytes = fromBase64(r.ciphertext);
    bytes[bytes.length - 1] ^= 1;
    return { ...r, ciphertext: toBase64(bytes) };
  });
  const cases: [string, Record<string, Rpc>][] = [
    ["record refused", { ...good, payroll_file_record: throws("PT409") }], ["record broken", { ...good, payroll_file_record: throws("XX000") }], ["fetch refused", { ...good, payroll_sensitive_fetch: throws("23514") }],
    ["tampered", { ...good, payroll_sensitive_fetch: () => tampered }], ["wrong last four", { ...good, payroll_sensitive_fetch: () => rows.map((r) => ({ ...r, last_four: "9999" })) }],
    ["bank set up wrong", { ...good, payroll_payment_inputs: () => ({ ...inputs, originator: { ...inputs.originator, odfiRouting: ACCOUNT_A } }) }],
    ["name holds a number", { ...good, payroll_payment_inputs: () => ({ ...inputs, accounts: inputs.accounts.map((a) => ({ ...a, confirmedAt: null })), history: [] }) }],
  ];
  for (const [name, handlers] of cases) await quiet(name, createFilesHandler, ask, handlers);
  await quiet("reason", createFilesHandler, { ...ask, replaceReason: everything }, good);

  const look = { kind: "PAYMENTS_PREVIEW", runId: RUN };
  await quiet("preview refused", createFilesHandler, look, { payroll_payment_inputs: throws("PT409") });
  await quiet("preview odd", createFilesHandler, look, { payroll_payment_inputs: () => ({ ...inputs, stubs: inputs.stubs.map((s) => ({ ...s, runId: STAFF_A })), staff: inputs.staff.map((s) => ({ ...s, displayName: ACCOUNT_A })) }) });

  const filing = await filingInputs();
  const ssns = await ssnRows();
  const wages = { kind: "CO_UI_WAGES", year: 2027, quarter: 2 };
  const same = [ssns[0], { ...await storedSsn(filing.people[1].staffId, SSN_A) }];
  const filings: [string, unknown, Record<string, Rpc>][] = [
    ["same SSN twice", wages, { payroll_filing_inputs: () => filing, payroll_sensitive_fetch: () => same }],
    ["same SSN twice, year end", { kind: "W2_EFW2", year: 2027, draft: true }, { payroll_filing_inputs: () => filing, payroll_sensitive_fetch: () => same }],
    ["bad name", wages, { payroll_filing_inputs: () => ({ ...filing, people: filing.people.map((p) => ({ ...p, lastName: SSN_A })) }), payroll_sensitive_fetch: () => ssns }],
    ["record refused", wages, { payroll_filing_inputs: () => filing, payroll_sensitive_fetch: () => ssns, payroll_file_record: throws("PT409") }],
  ];
  for (const [name, body, handlers] of filings) await quiet(name, createFilesHandler, body, handlers);
});

test("the other functions leak nothing when the database misbehaves", async () => {
  for (const code of ["23514", "PT409", "XX000"]) {
    await quiet("calculate", createCalculateHandler, { runId: RUN, mode: "CALCULATE" }, { payroll_calc_inputs: throws(code) });
    await quiet("write", createCalculateHandler, { runId: RUN, mode: "CALCULATE" }, { payroll_calc_inputs: () => calcInputs(), payroll_stubs_write: throws(code) });
    await quiet("accounting", createAccountingHandler, { runId: RUN }, { payroll_accounting_inputs: throws(code) });
    await quiet("anchor", createAuditAnchorHandler, { date: "2027-05-11" }, { payroll_audit_day: throws(code) });
  }
  const plan = { mode: "PLAN_CORRECTION", mistake: "UNDERPAID", runId: RUN, correctionRunId: REQUEST, people: [{ staffId: STAFF_A }] };
  await quiet("plan", createCalculateHandler, plan, { payroll_calc_inputs: throws("XX000") });
  await quiet("plan reason", createCalculateHandler, { ...plan, reason: everything }, {});
  await quiet("plan people", createCalculateHandler, { ...plan, people: [{ staffId: SSN_A }] }, {});
  const check = { code: "X", staff_id: null, message: everything };
  await quiet("setup check", createCalculateHandler, { runId: RUN, mode: "CALCULATE" }, { payroll_calc_inputs: () => calcInputs({ employer: null, setup_checks: [{ ...check, staff_id: STAFF_A }] , staff: [] }) });
});

test("payroll-law leaks nothing when it fails", async () => {
  const sign = { kind: "SIGN", year: 2027, requestId: REQUEST };
  for (const code of ["23514", "PT409", "42501", "XX000", "PGRST202"]) {
    await quiet(`read ${code}`, createLawHandler, sign, { payroll_law_read: throws(code) });
    await quiet(`sign ${code}`, createLawHandler, sign, { payroll_law_signoff: throws(code) });
  }
  await quiet("odd facts", createLawHandler, sign, { payroll_law_read: () => ({ year: everything }) });
  await quiet("odd key", createLawHandler, { ...sign, [ACCOUNT_A]: ROUTING }, {});
});
