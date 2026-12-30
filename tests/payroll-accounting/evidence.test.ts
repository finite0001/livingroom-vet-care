import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { entryForDeposit, journalForRun, suggestedMapping } from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import type { AnchorRow, AuditRow, AuditRowContent, DepositConfirmation } from "../../supabase/functions/_shared/payroll/evidence/index.ts";
import {
  assertNoSensitive,
  canonicalJson,
  CanonicalError,
  chainHash,
  chainHashInput,
  ChainFormatError,
  contentHash,
  dailyAnchor,
  findSensitive,
  GENESIS_HASH,
  nextRecord,
  payRunEvidenceIndex,
  pgJsonbText,
  quarterEvidenceIndex,
  registerWageFigures,
  SensitiveDataError,
  sha256Hex,
  utcMicrosText,
  verifyChain,
  wageTieOut,
} from "../../supabase/functions/_shared/payroll/evidence/index.ts";
import { depositFor, liabilitiesOf, RUN_ID, syntheticRun } from "./synthetic-fixtures.ts";

const mapping = suggestedMapping();

const ACTOR = "00000000-0000-4000-8000-0000000000a1"; // Synthetic
const ACTOR_2 = "00000000-0000-4000-8000-0000000000a2"; // Synthetic

/** Synthetic audit rows as the database would write them. Times are Denver local with the offset, as the database returns them. */
async function buildChain(): Promise<AuditRow[]> {
  const steps: [number, string, string, unknown][] = [
    [101, "2027-01-13T09:00:00-07:00", "run.calculated", { paychecks: 3, grossCents: 926750 }],
    [102, "2027-01-13T10:30:00.5-07:00", "run.approved", { approverId: ACTOR_2 }],
    [105, "2027-01-14T08:00:00.123456-07:00", "payment.file_made", { fileHash: "a".repeat(64), totalCents: 653188 }],
    [106, "2027-01-14T08:05:00-07:00", "journal.exported", { docNumber: "PR-270115-012345" }],
    // 23:30 in Denver on the 14th is already the 15th in UTC; the anchor goes by the Denver date.
    [110, "2027-01-14T23:30:00-07:00", "employee.bank_changed", { staffId: "syn-staff-1", bankAccount: "changed", last4: "0042" }],
  ];
  const rows: AuditRow[] = [];
  for (const [id, created_at, action, details] of steps) {
    rows.push(await nextRecord(rows[rows.length - 1] ?? null, { id, created_at, actor: ACTOR, action, subject: RUN_ID, details }));
  }
  return rows;
}

/** The Denver dates the caller supplies (the database works them out). */
const DENVER_DATES = ["2027-01-13", "2027-01-13", "2027-01-14", "2027-01-14", "2027-01-14"];

function anchorRows(rows: AuditRow[]): AnchorRow[] {
  return rows.map((row, index) => ({ seq: row.seq, row_hash: row.row_hash, denverDate: DENVER_DATES[index] }));
}

const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

test("sha256Hex matches the known test vector", async () => {
  assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("canonical JSON ignores key order and rejects non-plain data", () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null, "x"], c: { z: -0, y: 1.5 }, skip: undefined }), '{"a":[true,null,"x"],"b":1,"c":{"y":1.5,"z":0}}');
  assert.equal(canonicalJson({ a: 1, b: { c: 2, d: 3 } }), canonicalJson({ b: { d: 3, c: 2 }, a: 1 }));
  assert.throws(() => canonicalJson({ when: new Date(0) }), CanonicalError);
  assert.throws(() => canonicalJson({ n: Number.NaN }), CanonicalError);
  assert.throws(() => canonicalJson([undefined]), CanonicalError);
  assert.throws(() => canonicalJson({ f: () => 1 }), CanonicalError);
});

test("chainHash follows the database formula, step by step", async () => {
  // workforce.audit_hash: sha256 of the text of
  //   jsonb_build_array(prev, seq, id, actor, action, subject, details, utc time)
  // Row: first in the chain (prev is 64 zeros), position 1, id 41.
  // Time 09:00:00.123456 at -07:00 is 16:00:00.123456 UTC, printed with six decimals and no zone.
  // Details keys in jsonb order, shorter first: "stubs" (5), "sha256" (6), "liabilities" (11).
  const row: AuditRowContent = {
    seq: 1,
    id: 41,
    created_at: "2027-01-13T09:00:00.123456-07:00",
    actor: ACTOR,
    action: "inhouse:stubs_write",
    subject: RUN_ID,
    details: { liabilities: 5, sha256: "ab".repeat(32), stubs: 3 },
  };
  const text =
    '["0000000000000000000000000000000000000000000000000000000000000000", 1, 41, ' +
    '"00000000-0000-4000-8000-0000000000a1", "inhouse:stubs_write", "5f0c2a9e-1111-4222-8333-abcdef012345", ' +
    '{"stubs": 3, "sha256": "abababababababababababababababababababababababababababababababab", "liabilities": 5}, ' +
    '"2027-01-13T16:00:00.123456"]';
  assert.equal(chainHashInput(GENESIS_HASH, row), text);
  const first = await chainHash(GENESIS_HASH, row);
  assert.equal(first, sha(text));
  assert.equal(first, await sha256Hex(text));
  // The order the keys arrive in does not matter; the content does.
  assert.equal(await chainHash(GENESIS_HASH, { ...row, details: { stubs: 3, liabilities: 5, sha256: "ab".repeat(32) } }), first);
  assert.notEqual(await chainHash(GENESIS_HASH, { ...row, details: { stubs: 4, liabilities: 5, sha256: "ab".repeat(32) } }), first);
  assert.notEqual(await chainHash(GENESIS_HASH, { ...row, id: 42 }), first);
  assert.notEqual(await chainHash(first, row), first);
  // The same instant written with another offset is the same row.
  assert.equal(await chainHash(GENESIS_HASH, { ...row, created_at: "2027-01-13T16:00:00.123456+00:00" }), first);
  assert.equal(await chainHash(GENESIS_HASH, { ...row, created_at: "2027-01-13T16:00:00.123456Z" }), first);
  await assert.rejects(chainHash("not-a-hash", row), ChainFormatError);
  // The id is part of the hash: a row without it cannot be checked, and is not guessed.
  await assert.rejects(chainHash(GENESIS_HASH, { ...row, id: undefined as unknown as number }), /row id is missing/);

  // Second row: links to the first row's hash, no subject, details null.
  const second: AuditRowContent = { seq: 2, id: 44, created_at: "2027-01-13T23:59:59.9-07:00", actor: null, action: "x", subject: null, details: null };
  const secondText = `["${first}", 2, 44, null, "x", null, null, "2027-01-14T06:59:59.900000"]`;
  assert.equal(await chainHash(first, second), sha(secondText));
});

test("jsonb text: separators, key order, strings and numbers as Postgres prints them", () => {
  // Keys: shorter first, then byte order ("B" 0x42 before "a" 0x61 before "b" 0x62). Nested values the same way.
  assert.equal(
    pgJsonbText({ b: 1, a: [true, null, "x"], B: { zz: -0, y: 1.5 }, long_key: {}, e: [] }),
    '{"B": {"y": 1.5, "zz": 0}, "a": [true, null, "x"], "b": 1, "e": [], "long_key": {}}',
  );
  // Length is counted in bytes: "é" is two bytes, so it sorts after "zz" (two bytes, lower) and before "abc".
  assert.equal(pgJsonbText({ abc: 1, "é": 2, zz: 3, z: 4 }), '{"z": 4, "zz": 3, "é": 2, "abc": 1}');
  // Quote, backslash and control characters are escaped; other characters are left as they are.
  assert.equal(pgJsonbText('a"b\\c\nd\te\u0001f é/'), '"a\\"b\\\\c\\nd\\te\\u0001f é/"');
  assert.equal(pgJsonbText([-12, 0, 9007199254740991, 0.25]), "[-12, 0, 9007199254740991, 0.25]");
  // Numbers JavaScript cannot hand back the way the database holds them are refused.
  assert.throws(() => pgJsonbText(1e21), ChainFormatError);
  assert.throws(() => pgJsonbText(1e-7), ChainFormatError);
  assert.throws(() => pgJsonbText({ n: Number.NaN }), ChainFormatError);
  assert.throws(() => pgJsonbText({ when: new Date(0) }), ChainFormatError);
  assert.throws(() => pgJsonbText([undefined]), ChainFormatError);
});

test("row time: UTC, six decimals, read without a clock", () => {
  assert.equal(utcMicrosText("2027-01-13T09:00:00-07:00"), "2027-01-13T16:00:00.000000");
  assert.equal(utcMicrosText("2027-01-13T16:00:00.000001+00:00"), "2027-01-13T16:00:00.000001");
  assert.equal(utcMicrosText("2027-01-13T16:00:00.5Z"), "2027-01-13T16:00:00.500000");
  // Across midnight, a month end, a year end and a leap day, in both directions.
  assert.equal(utcMicrosText("2027-01-31T23:30:00.123456-07:00"), "2027-02-01T06:30:00.123456");
  assert.equal(utcMicrosText("2027-01-01T00:30:00+01:00"), "2026-12-31T23:30:00.000000");
  assert.equal(utcMicrosText("2028-02-28T18:00:00-06:00"), "2028-02-29T00:00:00.000000");
  assert.equal(utcMicrosText("2027-06-15 10:00:00.25+05:30"), "2027-06-15T04:30:00.250000");
  assert.equal(utcMicrosText("2027-06-15T10:00:00-0600"), "2027-06-15T16:00:00.000000");
  for (const bad of ["2027-01-13T09:00:00", "2027-02-30T09:00:00Z", "2027-01-13", "2027-01-13T09:00:00.1234567Z", "13 Jan 2027"]) {
    assert.throws(() => utcMicrosText(bad), ChainFormatError, bad);
  }
});

test("a whole chain verifies", async () => {
  const records = await buildChain();
  const check = await verifyChain(records);
  assert.deepEqual(check, { ok: true, verifiedCount: 5, lastSeq: 5, lastHash: records[4].row_hash, broken: null });
  assert.equal(records[0].prev_hash, GENESIS_HASH);
  assert.deepEqual(records.map((row) => row.seq), [1, 2, 3, 4, 5]);
  assert.deepEqual((await verifyChain([])).ok, true);
  const tail = await verifyChain(records.slice(3), { after: { seq: 3, hash: records[2].row_hash } });
  assert.ok(tail.ok);
  // Rows without prev_hash still verify: each link is recomputed from the row before.
  const bare = records.map(({ prev_hash: _dropped, ...row }) => row);
  assert.ok((await verifyChain(bare)).ok);
  // Each row hash is the formula applied to the row before it.
  assert.equal(
    records[1].row_hash,
    sha(`["${records[0].row_hash}", 2, 102, "${ACTOR}", "run.approved", "${RUN_ID}", {"approverId": "${ACTOR_2}"}, "2027-01-13T17:30:00.500000"]`),
  );
});

test("verifyChain reports the first broken link when a record is changed", async () => {
  const records = await buildChain();
  const tampered = structuredClone(records);
  (tampered[1].details as { approverId: string }).approverId = "syn-user-9";
  const check = await verifyChain(tampered);
  assert.equal(check.ok, false);
  assert.equal(check.verifiedCount, 1);
  assert.equal(check.broken?.index, 1);
  assert.equal(check.broken?.seq, 2);
  assert.equal(check.broken?.reason, "RECORD_WAS_CHANGED");
  assert.match(check.broken!.message, /Record 2 was changed/);
  // Every hashed field is covered: the id, the actor and the subject too.
  for (const change of [{ id: 999 }, { actor: ACTOR_2 }, { subject: null }, { action: "run.unapproved" }]) {
    const other = structuredClone(records);
    Object.assign(other[1], change);
    assert.equal((await verifyChain(other)).broken?.seq, 2, JSON.stringify(change));
  }
});

test("verifyChain catches a rewritten hash, a removed record and a reordered one", async () => {
  const records = await buildChain();

  const rehashed = structuredClone(records);
  rehashed[2].action = "payment.file_remade";
  rehashed[2].row_hash = await chainHash(rehashed[2].prev_hash!, rehashed[2]);
  const rehashedCheck = await verifyChain(rehashed);
  assert.equal(rehashedCheck.broken?.index, 3, "the next record no longer links");
  assert.equal(rehashedCheck.broken?.reason, "PREVIOUS_HASH_DOES_NOT_MATCH");
  // Without prev_hash on the rows the same fault is still caught at the same place.
  const rehashedBare = await verifyChain(rehashed.map(({ prev_hash: _dropped, ...row }) => row));
  assert.equal(rehashedBare.broken?.index, 3);
  assert.equal(rehashedBare.broken?.reason, "RECORD_WAS_CHANGED");
  assert.match(rehashedBare.broken!.message, /or the record before it was/);

  const removed = [...records.slice(0, 2), ...records.slice(3)];
  const removedCheck = await verifyChain(removed);
  assert.equal(removedCheck.broken?.index, 2);
  assert.equal(removedCheck.broken?.reason, "OUT_OF_ORDER");

  const swapped = [records[1], records[0], ...records.slice(2)];
  assert.equal((await verifyChain(swapped)).broken?.index, 0);

  const timeChanged = structuredClone(records);
  timeChanged[4].created_at = "2027-01-15T23:30:00-07:00";
  assert.equal((await verifyChain(timeChanged)).broken?.seq, 5);
  // One microsecond is enough.
  const microChanged = structuredClone(records);
  microChanged[2].created_at = "2027-01-14T08:00:00.123457-07:00";
  assert.equal((await verifyChain(microChanged)).broken?.seq, 3);

  const wrongStart = await verifyChain(records.slice(3), { after: { seq: 3, hash: "f".repeat(64) } });
  assert.equal(wrongStart.broken?.reason, "PREVIOUS_HASH_DOES_NOT_MATCH");
});

test("dailyAnchor gives the count, last hash and date for the email, by Denver date", async () => {
  const records = await buildChain();
  const rows = anchorRows(records);
  const latest = dailyAnchor(rows);
  // The last row is 2027-01-15 in UTC but 2027-01-14 in Denver: the caller's date decides.
  assert.equal(latest.date, "2027-01-14");
  assert.equal(latest.count, 3);
  assert.equal(latest.totalCount, 5);
  assert.equal(latest.lastSeq, 5);
  assert.equal(latest.lastHash, records[4].row_hash);
  assert.match(latest.body, new RegExp(records[4].row_hash));
  assert.match(latest.subject, /2027-01-14/);

  const earlier = dailyAnchor(rows, "2027-01-13");
  assert.deepEqual([earlier.count, earlier.firstSeq, earlier.lastSeq, earlier.lastHash], [2, 1, 2, records[1].row_hash]);
  const quiet = dailyAnchor(rows, "2027-01-17");
  assert.deepEqual([quiet.count, quiet.firstSeq, quiet.lastSeq, quiet.lastHash], [0, null, 5, records[4].row_hash]);
  assert.equal(dailyAnchor(rows, "2027-01-01").lastHash, GENESIS_HASH);
  assert.deepEqual(dailyAnchor(rows), latest);
  // A row with no Denver date, or rows out of order, are refused rather than grouped by guesswork.
  assert.throws(() => dailyAnchor([{ ...rows[0], denverDate: "" }]), /America\/Denver date/);
  assert.throws(() => dailyAnchor([rows[2], rows[0]]), /order they were written/);
});

test("the guard rejects values shaped like an SSN or bank number", async () => {
  const bad: [string, unknown, string][] = [
    ["dashed SSN", { note: "id 123-45-6789 on file" }, "SSN_SHAPED"],
    ["spaced SSN", { note: "123 45 6789" }, "SSN_SHAPED"],
    ["bare nine digits", { note: "000123456" }, "SSN_SHAPED"],
    ["nine digits as a number", { value: 123456789 }, "SSN_SHAPED"],
    ["bank account", { detail: { memo: "acct 000123456789" } }, "BANK_NUMBER_SHAPED"],
    ["bank account in a list", { items: ["ok", "4000123412341234"] }, "BANK_NUMBER_SHAPED"],
    ["sensitive field name", { ssn: "55512" }, "SENSITIVE_FIELD_NAME"],
    ["sensitive field name, other spelling", { bank_account_number: "x1" , routingNumber: "12345" }, "SENSITIVE_FIELD_NAME"],
    ["dashed SSN in a confirmation field", { confirmationNumber: "123-45-6789" }, "SSN_SHAPED"],
    ["SSN as a field name", { "123-45-6789": true }, "SSN_SHAPED"],
  ];
  for (const [label, value, kind] of bad) {
    const findings = findSensitive(value);
    assert.ok(findings.length > 0, label);
    assert.equal(findings[0].kind, kind, label);
    assert.throws(() => assertNoSensitive(value), SensitiveDataError, label);
    const row: AuditRowContent = { seq: 1, id: 1, created_at: "2027-01-13T09:00:00-07:00", actor: ACTOR, action: "x", subject: null, details: value };
    await assert.rejects(chainHash(GENESIS_HASH, row), SensitiveDataError, label);
  }
  try {
    assertNoSensitive({ detail: { note: "123-45-6789" } });
    assert.fail("should throw");
  } catch (error) {
    assert.ok(error instanceof SensitiveDataError);
    assert.match(error.message, /\$\.detail\.note/);
    assert.ok(!error.message.includes("6789"), "the message never repeats the value");
  }
});

test("the guard allows ordinary payroll records", () => {
  const fine = {
    runId: RUN_ID,
    staffId: "00000000-0000-4000-8000-000000000001",
    payday: "2027-01-15",
    at: "2027-01-15T09:00:00.000Z",
    grossCents: 123456789,
    totals: { netCents: 9876543210 },
    hours: 80.25,
    docNumber: "PR-270115-012345",
    fileHash: "1234567890".repeat(6) + "abcd",
    last4: "6789",
    ssn: "***-**-6789",
    bankAccount: null,
    confirmationNumber: "270212000000001",
    memo: "Tax deposit for 2027-01. Confirmation 270212000000001. Deposit id syn-deposit-1.",
    phoneStyle: "555-0100",
  };
  assert.deepEqual(findSensitive(fine), []);
  assert.doesNotThrow(() => assertNoSensitive(syntheticRun()));
});

test("verifyChain flags a stored record that holds an SSN-shaped value", async () => {
  const records = await buildChain();
  const dirty = structuredClone(records);
  dirty[3].details = { note: "123-45-6789" };
  const check = await verifyChain(dirty);
  assert.equal(check.broken?.index, 3);
  assert.equal(check.broken?.reason, "HOLDS_SENSITIVE_DATA");
  await assert.rejects(
    nextRecord(records[4], { id: 111, created_at: "2027-01-15T03:00:00-07:00", actor: ACTOR, action: "x", subject: RUN_ID, details: { account: "000123456789" } }),
    SensitiveDataError,
  );
});

async function runPack(withDeposits: boolean) {
  const stubs = syntheticRun();
  const liabilities = liabilitiesOf(stubs);
  const confirmations: DepositConfirmation[] = withDeposits
    ? liabilities.map((liability, index) => {
        const deposit = depositFor(liability, index);
        return {
          depositId: deposit.depositId, agency: deposit.agency, period: deposit.period, settlementDate: deposit.settlementDate,
          cents: deposit.cents, confirmationNumber: deposit.confirmationNumber!, receiptHash: null,
        };
      })
    : [];
  return payRunEvidenceIndex({
    stubs,
    liabilities,
    approvals: [
      { step: "prepared", actorId: "syn-user-1", actorRole: "payroll_admin", at: "2027-01-13T16:00:00.000Z" },
      { step: "approved", actorId: "syn-user-2", actorRole: "owner", at: "2027-01-13T17:30:00.000Z" },
    ],
    paymentBatch: { batchId: "syn-batch-1", fileHash: "b".repeat(64), count: 3, totalCents: 653188 },
    journal: journalForRun(stubs, mapping),
    depositConfirmations: confirmations,
  });
}

test("pay run evidence index lists every item with a hash and names what is missing", async () => {
  const waiting = await runPack(false);
  assert.equal(waiting.kind, "PAY_RUN");
  assert.deepEqual(waiting.items.map((item) => item.key), ["register", "tax_liability", "approvals", "payment_batch", "journal", "deposit_confirmations"]);
  assert.equal(waiting.complete, false);
  assert.deepEqual(waiting.missing, ["Tax deposit confirmations"]);
  assert.match(String(waiting.items[5].facts.waitingOn), /IRS_941/);

  const done = await runPack(true);
  assert.equal(done.complete, true);
  assert.ok(done.items.every((item) => item.present && /^[0-9a-f]{64}$/.test(item.contentHash!)));
  const fact = (key: string) => done.items.find((item) => item.key === key)!.facts;
  assert.equal(fact("payment_batch").matchesNetPay, true);
  assert.equal(fact("journal").docNumber, "PR-270115-012345");
  assert.equal(fact("journal").tiesToRegister, true);
  assert.equal(fact("approvals").approvedBy, "syn-user-2");
  assert.equal(fact("approvals").approvedAt, "2027-01-13T17:30:00.000Z");
  assert.equal(done.items.find((item) => item.key === "payment_batch")!.contentHash, "b".repeat(64));
  assert.notEqual(done.manifestHash, waiting.manifestHash);
  assert.equal((await runPack(true)).manifestHash, done.manifestHash, "same input, same hash");
  assert.equal(done.items[0].contentHash, waiting.items[0].contentHash);
});

test("pay run evidence is incomplete without an approval, and the register hash tracks the paychecks", async () => {
  const stubs = syntheticRun();
  const base = { stubs, liabilities: [], paymentBatch: null, paymentBatchRequired: false, journal: null, depositConfirmations: [] };
  const pack = await payRunEvidenceIndex({ ...base, approvals: [{ step: "prepared", actorId: "syn-user-1", actorRole: "payroll_admin", at: "2027-01-13T16:00:00.000Z" }] });
  assert.deepEqual(pack.missing, ["Approvals: who and when", "Journal entry"]);
  const changed = structuredClone(stubs);
  changed[0].earnings[0].cents += 1;
  changed[0].grossCents += 1;
  changed[0].netCents += 1;
  const other = await payRunEvidenceIndex({ ...base, stubs: changed, approvals: [] });
  assert.notEqual(other.items[0].contentHash, pack.items[0].contentHash);
  await assert.rejects(
    payRunEvidenceIndex({ ...base, approvals: [{ step: "approved", actorId: "123-45-6789", actorRole: "owner", at: "2027-01-13T17:30:00.000Z" }] }),
    SensitiveDataError,
  );
  await assert.rejects(payRunEvidenceIndex({ ...base, approvals: [], paymentBatch: { batchId: "b", fileHash: "nope", count: 1, totalCents: 1 } }));
});

test("wage tie-out compares the register with federal, state and year-end forms", () => {
  const stubs = syntheticRun();
  const figures = registerWageFigures(stubs);
  assert.equal(figures.GROSS_WAGES, 926750);
  assert.equal(figures.FEDERAL_INCOME_TAX_WITHHELD, 122345);
  assert.equal(figures.STATE_INCOME_TAX_WITHHELD, 37001);
  const filed = [
    { form: "Federal quarterly return", figures: { FEDERAL_TAXABLE_WAGES: figures.FEDERAL_TAXABLE_WAGES, SOCIAL_SECURITY_WAGES: figures.SOCIAL_SECURITY_WAGES, FEDERAL_INCOME_TAX_WITHHELD: 122345 } },
    { form: "State withholding return", figures: { STATE_INCOME_TAX_WITHHELD: 37001, STATE_TAXABLE_WAGES: figures.STATE_TAXABLE_WAGES } },
    { form: "Year-end wage statements", figures: { FEDERAL_INCOME_TAX_WITHHELD: 122345, SOCIAL_SECURITY_WAGES: figures.SOCIAL_SECURITY_WAGES } },
  ];
  const good = wageTieOut(stubs, filed);
  assert.ok(good.ok);
  assert.equal(good.rows.find((row) => row.measure === "FEDERAL_INCOME_TAX_WITHHELD")!.forms.length, 2);
  assert.ok(!good.rows.some((row) => row.measure === "FUTA_TAXABLE_WAGES"), "figures no form reports are left out");

  filed[2].figures.FEDERAL_INCOME_TAX_WITHHELD = 122300;
  const off = wageTieOut(stubs, filed);
  assert.equal(off.ok, false);
  const row = off.rows.find((item) => item.measure === "FEDERAL_INCOME_TAX_WITHHELD")!;
  assert.deepEqual(row.forms.map((item) => item.differenceCents), [0, -45]);
  assert.ok(wageTieOut(stubs, filed, { FEDERAL_INCOME_TAX_WITHHELD: "Synthetic: corrected on an amended form." }).ok);
});

test("quarter evidence index rolls up runs, returns and the wage tie-out", async () => {
  const stubs = syntheticRun();
  const liabilities = liabilitiesOf(stubs);
  const deposits = liabilities.map((liability, index) => depositFor(liability, index));
  const figures = registerWageFigures(stubs);
  const input = {
    quarter: "2027-Q1",
    runManifests: [await runPack(true)],
    stubs,
    liabilities,
    deposits,
    journals: [journalForRun(stubs, mapping), ...deposits.map((deposit) => entryForDeposit(deposit, mapping))],
    requiredForms: ["Federal quarterly return", "State unemployment report"],
    filedReturns: [
      { form: "Federal quarterly return", period: "2027-Q1", filedAt: "2027-04-20T18:00:00.000Z", fileHash: "c".repeat(64), confirmationNumber: "270420000000001", acknowledgmentHash: null },
    ],
    filedFigures: [{ form: "Federal quarterly return", figures: { FEDERAL_INCOME_TAX_WITHHELD: figures.FEDERAL_INCOME_TAX_WITHHELD } }],
  };
  const pack = await quarterEvidenceIndex(input);
  assert.equal(pack.kind, "QUARTER");
  assert.equal(pack.complete, false);
  assert.deepEqual(pack.missing, ["Filed return: State unemployment report"]);
  const item = (key: string) => pack.items.find((entry) => entry.key === key)!;
  assert.equal(item("tax_liability").facts.outstandingCents, 0);
  assert.equal(item("tax_liability").facts.agenciesNotSettled, 0);
  assert.equal(item("runs").facts.incompleteRuns, 0);
  assert.equal(item("journals").facts.entries, 6);
  assert.equal(item("wage_tie_out").facts.allAgree, true);
  assert.equal(item("return:Federal quarterly return").contentHash, "c".repeat(64));

  const complete = await quarterEvidenceIndex({
    ...input,
    filedReturns: [...input.filedReturns, { form: "State unemployment report", period: "2027-Q1", filedAt: "2027-04-21T18:00:00.000Z", fileHash: "d".repeat(64), confirmationNumber: null, acknowledgmentHash: "e".repeat(64) }],
  });
  assert.ok(complete.complete);
  assert.notEqual(complete.manifestHash, pack.manifestHash);

  const openRun = await quarterEvidenceIndex({ ...input, runManifests: [await runPack(false)] });
  assert.ok(openRun.missing.includes("Pay run evidence"));
  assert.equal(await contentHash({ a: 1 }), await sha256Hex('{"a":1}'));
});
