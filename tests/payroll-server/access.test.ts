// The front door, the same for every function: switch, origin, sign-in, two-step sign-in, role.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAccountingHandler } from "../../supabase/functions/_shared/payroll/server/accounting.ts";
import { createAuditAnchorHandler } from "../../supabase/functions/_shared/payroll/server/audit-anchor.ts";
import { createApprovalsHandler } from "../../supabase/functions/_shared/payroll/server/approvals.ts";
import { createDueHandler } from "../../supabase/functions/_shared/payroll/server/due-handler.ts";
import { createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";
import { createFilesHandler } from "../../supabase/functions/_shared/payroll/server/files.ts";
import { createLawHandler } from "../../supabase/functions/_shared/payroll/server/law.ts";
import { safeText } from "../../supabase/functions/_shared/payroll/server/http.ts";
import { createSensitiveHandler } from "../../supabase/functions/_shared/payroll/server/sensitive.ts";
import { sessionLevel } from "../../supabase/functions/_shared/payroll/server/session.ts";
import { ACCOUNT_A, dbError, MANAGER, NOT_PAY_MANAGERS, post, REQUEST, ROUTING, RUN, send, SSN_A, STAFF_A, world } from "./helpers.ts";

const functions = [
  { name: "payroll-sensitive", make: createSensitiveHandler, body: { requestId: REQUEST, staffId: STAFF_A, kind: "SSN", ssn: SSN_A } },
  { name: "payroll-calculate", make: createCalculateHandler, body: { runId: RUN, mode: "CALCULATE" }, alsoAsks: "payroll_approval_read" },
  { name: "payroll-calculate (outside pay)", make: createCalculateHandler, body: { mode: "SAVE_EXTERNAL_PAY", runId: RUN } },
  { name: "payroll-files", make: createFilesHandler, body: { kind: "BANK_FILE", runId: RUN, batchHash: "a".repeat(64) } },
  { name: "payroll-files (preview)", make: createFilesHandler, body: { kind: "PAYMENTS_PREVIEW", runId: RUN }, databaseDecides: ["payroll_payment_inputs"] },
  { name: "payroll-files (mark sent)", make: createFilesHandler, body: { kind: "MARK_SENT", runId: RUN, fileId: REQUEST } },
  { name: "payroll-due", make: createDueHandler, body: { kind: "DUE" } },
  { name: "payroll-due (figures)", make: createDueHandler, body: { kind: "FILING_FIGURES", year: 2027, taskId: "FORM_941:x" } },
  { name: "payroll-approvals", make: createApprovalsHandler, body: { kind: "RUN", id: RUN }, databaseDecides: ["payroll_waiting_for_me"] },
  { name: "payroll-files (year end)", make: createFilesHandler, body: { kind: "W2_EFW2", year: 2027 } },
  { name: "payroll-accounting", make: createAccountingHandler, body: { runId: RUN } },
  { name: "payroll-audit-anchor", make: createAuditAnchorHandler, body: { date: "2027-05-11" } },
  { name: "payroll-law", make: createLawHandler, body: { kind: "SIGN", year: 2027, requestId: REQUEST }, databaseDecides: ["payroll_law_read", "payroll_law_audit_read"] },
];

for (const { name, make, body, databaseDecides, alsoAsks } of functions) {
  test(`${name}: off unless switched on, and nothing is read`, async () => {
    const w = world({ enabled: false });
    const answer = await send(make(w.deps), post(body));
    assert.equal(answer.status, 503);
    assert.equal(answer.json.code, "SWITCHED_OFF");
    assert.equal(w.db.calls.length, 0);
    const noOrigin = world();
    assert.equal((await send(make({ ...noOrigin.deps, origin: null }), post(body))).status, 503);
  });

  test(`${name}: origin, method, sign-in and body`, async () => {
    const w = world();
    const handler = make(w.deps);
    assert.equal((await send(handler, post(body, { origin: "https://other.example.test" }))).status, 403);
    assert.equal((await send(handler, post(body, { method: "OPTIONS" }))).status, 204);
    assert.equal((await send(handler, post(body, { method: "GET" }))).status, 405);
    assert.equal((await send(handler, post(body, { token: null }))).status, 401);
    assert.equal((await send(handler, post("not json"))).status, 400);
    assert.equal((await send(handler, post([1]))).status, 400);
    assert.equal((await send(handler, post({ ...body, extra: 1 }))).status, 400);
    assert.equal((await send(handler, post(`{"a":"${"x".repeat(9000)}"}`))).status, 413);
    assert.equal(w.db.calls.filter((c) => c.name !== "payroll_read").length, 0);
    const down = world();
    assert.equal((await send(make({ ...down.deps, authenticate: () => Promise.reject(new Error("down")) }), post(body))).status, 503);
  });

  test(`${name}: only a pay manager who passed two-step sign-in`, async () => {
    assert.equal((await send(make(world({ role: "ANONYMOUS" }).deps), post(body))).status, 401);
    for (const aal of ["aal1", null]) {
      const w = world({ aal });
      const answer = await send(make(w.deps), post(body));
      assert.equal(answer.status, 403);
      assert.equal(answer.json.code, "TWO_STEP_NEEDED");
      assert.equal(w.db.calls.length, 0);
    }
    for (const role of NOT_PAY_MANAGERS) {
      const w = world({ role, handlers: Object.fromEntries([...(databaseDecides ?? []), ...(alsoAsks ? [alsoAsks] : [])].map((rpc) => [rpc, () => { throw dbError("42501", "Assigned manager access required"); }])) });
      assert.equal((await send(make(w.deps), post(body))).status, 403, role);
      assert.deepEqual(w.db.calls.map((c) => c.name), databaseDecides ?? ["payroll_read", ...(alsoAsks && role !== "AUDITOR" ? [alsoAsks] : [])], role);
    }
  });

  test(`${name}: answers are never cached and carry the exact origin`, async () => {
    const w = world();
    const response = await make(w.deps)(post(body));
    assert.equal(response.headers.get("cache-control"), "no-store, private");
    assert.equal(response.headers.get("access-control-allow-origin"), w.deps.origin);
  });
}

test("a part of the database that is not there yet says so plainly", async () => {
  const answer = await send(createFilesHandler(world().deps), post({ kind: "BANK_FILE", runId: RUN, batchHash: "a".repeat(64) }));
  assert.equal(answer.status, 503);
  assert.equal(answer.json.error, "This part of payroll is not set up yet.");
});

test("built-in database errors are replaced; our own sentences are kept", async () => {
  const ask = async (error: Error) => (await send(createCalculateHandler(world({ handlers: { payroll_calc_inputs: () => { throw error; } } }).deps), post({ runId: RUN, mode: "PREVIEW" }))).json.error;
  assert.equal(await ask(dbError("23514", "Payroll run not found")), "Payroll run not found");
  assert.equal(await ask(dbError("23514", `new row violates check constraint; Failing row contains (${SSN_A})`)), "The database did not accept this. Refresh and try again.");
  assert.equal(await ask(dbError("XX000", `internal ${ACCOUNT_A}`)), "Payroll is not available right now. Try again in a few minutes.");
});

test("safeText hides long numbers and keeps ids, dates and money", () => {
  assert.equal(safeText(`a ${SSN_A} b 123-45-6789 c ${ROUTING}`), "a [hidden] b [hidden] c [hidden]");
  const fine = `${RUN} on 2027-05-14 for $1,234,567.89, account ending 0001`;
  assert.equal(safeText(fine), fine);
});

test("the two-step level is read only for the same verified person", () => {
  const token = (claims: unknown) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
  assert.equal(sessionLevel(token({ sub: MANAGER, aal: "aal2" }), MANAGER), "aal2");
  assert.equal(sessionLevel(token({ sub: STAFF_A, aal: "aal2" }), MANAGER), null);
  assert.equal(sessionLevel(token({ sub: MANAGER }), MANAGER), null);
  assert.equal(sessionLevel("nonsense", MANAGER), null);
});
