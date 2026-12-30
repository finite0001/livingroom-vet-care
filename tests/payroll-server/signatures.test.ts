// The database refuses a call whose argument names differ from its function. This
// compares every call the gateway makes with the function as the migrations define it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import type { FileRecord } from "../../supabase/functions/_shared/payroll/server/db.ts";
import { createGateway } from "../../supabase/functions/_shared/payroll/server/db.ts";
import { FakeDb, MANAGER, RUN, STAFF_A } from "./helpers.ts";

const dir = "supabase/migrations";
const sql = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(`${dir}/${f}`, "utf8")).join("\n");
function parameters(name: string): { name: string; required: boolean }[] | null {
  const found = [...sql.matchAll(new RegExp(`create (?:or replace )?function public\\.${name}\\s*\\(([\\s\\S]*?)\\)\\s*returns`, "gi"))].at(-1);
  if (!found) return null;
  return found[1].split(",").map((p) => p.trim()).filter(Boolean).map((p) => ({ name: p.split(/\s+/)[0], required: !/\bdefault/i.test(p) }));
}

test("every database call matches the function it calls", async () => {
  const db = new FakeDb({});
  const g = createGateway(db, db, "aal2");
  const sealed = { ciphertext: "x", nonce: "x", keyId: "k1", last4: "0000" };
  const file: FileRecord = { id: RUN, actorId: MANAGER, kind: "CHECKS", runId: RUN, period: null, batchHash: "a", fileName: "x", sha256: "a", replaceReason: null, draft: false, confirmReplace: false, items: [] };
  const calls = [
    g.access(), g.writeTaxNumber({ ...sealed, field: "SSN", id: RUN, actorId: MANAGER, staffId: STAFF_A }), g.fetchSensitive({ actorId: MANAGER, purpose: "X", fields: ["SSN"], staffIds: [STAFF_A], runId: null, approvalId: RUN }),
    g.writeBankAccount({ id: RUN, actorId: MANAGER, staffId: STAFF_A, accountType: "CHECKING", holder: "CONSUMER", fingerprint: "f", routing: sealed, account: sealed }),
    g.calcInputs(MANAGER, RUN), g.writeStubs({ actorId: MANAGER, runId: RUN, stubs: [], liabilities: [], basis: "", tables: {}, recalculatedStubIds: [] }), g.stubsForRun(RUN, 2027), g.stubsForYear(2027), g.paymentStatuses(RUN), g.ledger(2027), g.journalPosted(RUN), g.paymentInputs(MANAGER, RUN), g.filingInputs(MANAGER, 2027), g.recordFile(file),
    g.accountingInputs(MANAGER, { runId: RUN }), g.auditDay("2027-05-11"), g.lawRead(2027, {}), g.lawAuditRead(MANAGER, 2027, {}), g.lawSignoff({ id: RUN, actorId: MANAGER, year: 2027, tablesVersion: "v", keys: [] }), g.lawFindingsWrite([]),
    g.approvalRead(RUN), g.planFreeze({ id: RUN, actorId: MANAGER, kind: "FIX_MISTAKE", data: {} }), g.externalFacts(STAFF_A, "2027-05-14"), g.runPayments(RUN), g.markSent(RUN, null),
    g.liabilities(2027), g.ledgerRows(2027), g.employer(), g.contractors(), g.staffNames(), g.waitingForMe(), g.safety(), g.exportRequests(), g.paymentSetup(), g.bankAccounts(STAFF_A), g.paySplits(STAFF_A), g.deductions(STAFF_A),
    g.recordAnchor({ date: "2027-05-11", count: 0, lastHash: "0", sentTo: "x" }), g.exportApproval({ actorId: MANAGER, kind: "W2_EFW2", period: "2027", draft: true }),
    g.rotationBatch({ what: "KEYS", keyId: "k1", after: null, limit: 1 }), g.rotationSave("KEYS", []),
  ];
  await Promise.allSettled(calls);
  // externalFacts makes four calls; every other method makes one.
  assert.equal(calls.length, Object.keys(g).length, "every gateway method is covered");
  assert.equal(db.calls.length, calls.length + 3);
  for (const { name, args } of db.calls) {
    const wanted = parameters(name);
    assert.ok(wanted, `${name} is not in the migrations`);
    const sent = Object.keys(args);
    assert.deepEqual(sent.filter((a) => !wanted.some((p) => p.name === a)), [], `${name}: arguments the function does not have`);
    assert.deepEqual(wanted.filter((p) => p.required && !sent.includes(p.name)), [], `${name}: arguments that were left out`);
  }
});
