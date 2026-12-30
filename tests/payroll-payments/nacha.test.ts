import assert from "node:assert/strict";
import { test } from "node:test";
import {
  achText,
  buildNachaFile,
  buildNachaPrenoteFile,
  parseNachaFile,
  sha256Hex,
} from "../../supabase/functions/_shared/payroll/payments/index.ts";
import type { NachaFileResult } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import {
  accounts,
  agencyAch,
  calendar,
  confirmed,
  contractorPayment,
  liability,
  liability941,
  mustBuild,
  nachaInput,
  originator,
  payrollInput,
  stub,
  SYNTHETIC_EIN,
  SYNTHETIC_ROUTING_AGENCY,
  SYNTHETIC_ROUTING_BANK,
  text,
  TODAY,
} from "./fixtures.ts";

// Golden files. A middle dot stands for one space so column widths are visible.
const golden = (lines: string[]) => lines.map((l) => l.replaceAll("·", " ") + "\n").join("");
const NINES = "9".repeat(94);

const GOLDEN_PPD = golden([
  "101·99999999210000000012701130930A094101SYNTHETIC·BANK·········SYNTHETIC·CLINIC···············",
  "5220SYNTHETIC·CLINIC····················1000000001PPDPAYROLL·········270115···1999999990000001",
  "6229000000039990000001·······0000123456EAD6FAA7D3F5E15SYNTHETIC·PERSON·A······0999999990000001",
  "6329123456759990000002·······00000200008CA42FD08F3B8D5SYNTHETIC·PERSON·B······0999999990000002",
  "6229000000039990000003·······000007876527ECB2E7BA94A84SYNTHETIC·PERSON·B······0999999990000003",
  "822000000302712345670000000000000000002222211000000001·························999999990000001",
  "9000001000001000000030271234567000000000000000000222221·······································",
  NINES,
  NINES,
  NINES,
]);

const GOLDEN_CCD_TAX = golden([
  "101·99999999210000000012701130930A094101SYNTHETIC·BANK·········SYNTHETIC·CLINIC···············",
  "5220SYNTHETIC·CLINIC····················1000000001CCDTAXPAYMENT······270119···1999999990000001",
  "62298765432099900000·········0000303000000000001······SYNTHETIC·TAX·AGENCY····1999999990000001",
  "705TXP*000000001*99905*270301*1*124000*2*29000*3*150000\\···························00010000001",
  "822000000200987654320000000000000000003030001000000001·························999999990000001",
  "9000001000001000000020098765432000000000000000000303000·······································",
  NINES,
  NINES,
  NINES,
  NINES,
]);

const taxDeposit = { depositId: "synthetic-deposit-1", agency: "IRS_941" as const, taxPeriodEnd: "2027-03-31", dueDate: "2027-01-20", effectiveDate: "2027-01-19", method: "ACH" as const, liabilities: [liability941] };
const taxBatch = () => mustBuild(payrollInput({ stubs: [], taxDeposits: [taxDeposit] }));
const built = (r: NachaFileResult) => {
  if (!r.ok) throw new Error(`File refused: ${r.problems.map((p) => p.message).join(" | ")}`);
  return r;
};
const refused = (r: NachaFileResult) => {
  assert.ok(!r.ok, "expected the file to be refused");
  return r.problems;
};

test("golden file: a small PPD payroll batch", () => {
  const result = built(buildNachaFile(nachaInput(mustBuild(payrollInput()))));
  assert.equal(text(result.bytes), GOLDEN_PPD);
  assert.equal(result.summary.fileSha256, sha256Hex(result.bytes));
  assert.equal(result.fileName, "ach-270113-A.txt");
});

test("golden file: a CCD+ tax payment with one TXP addenda record", () => {
  const result = built(buildNachaFile(nachaInput(taxBatch(), { agencies: { IRS_941: agencyAch() } })));
  assert.equal(text(result.bytes), GOLDEN_CCD_TAX);
});

test("every record is 94 characters and the file is blocked in tens", () => {
  for (const file of [GOLDEN_PPD, GOLDEN_CCD_TAX]) {
    const lines = file.split("\n").slice(0, -1);
    assert.equal(lines.length % 10, 0);
    assert.ok(lines.every((l) => l.length === 94));
  }
});

test("field positions match the published layout", () => {
  const lines = GOLDEN_PPD.split("\n");
  const [fileHeader, batchHeader, entry] = lines;
  assert.equal(fileHeader.slice(3, 13), ` ${SYNTHETIC_ROUTING_BANK}`, "immediate destination, positions 4-13");
  assert.equal(fileHeader.slice(23, 29), "270113", "file creation date, 24-29");
  assert.equal(fileHeader.slice(34, 40), "094101", "record size, blocking factor, format code");
  assert.equal(batchHeader.slice(1, 4), "220", "service class, 2-4");
  assert.equal(batchHeader.slice(50, 53), "PPD", "standard entry class, 51-53");
  assert.equal(batchHeader.slice(53, 63), "PAYROLL   ", "company entry description, 54-63");
  assert.equal(batchHeader.slice(69, 75), "270115", "effective entry date, 70-75");
  assert.equal(batchHeader[78], "1", "originator status code, 79");
  assert.equal(batchHeader.slice(79, 87), "99999999", "originating bank, 80-87");
  assert.equal(entry.slice(1, 3), "22", "transaction code, 2-3");
  assert.equal(entry.slice(3, 12), "900000003", "receiving bank and check digit, 4-12");
  assert.equal(entry.slice(12, 29), "9990000001       ", "account, 13-29");
  assert.equal(entry.slice(29, 39), "0000123456", "amount, 30-39");
  assert.equal(entry.slice(54, 76), "SYNTHETIC PERSON A    ", "name, 55-76");
  assert.equal(entry[78], "0", "addenda indicator, 79");
  assert.equal(entry.slice(79, 94), "999999990000001", "trace number, 80-94");

  const tax = GOLDEN_CCD_TAX.split("\n");
  assert.equal(tax[2][78], "1", "a tax entry says an addenda follows");
  assert.equal(tax[2].slice(39, 54), `${SYNTHETIC_EIN}      `, "taxpayer number in the identification field");
  assert.equal(tax[3].slice(0, 3), "705");
  assert.equal(tax[3].slice(3, 83).trimEnd(), "TXP*000000001*99905*270301*1*124000*2*29000*3*150000\\");
  assert.equal(tax[3].slice(83, 87), "0001", "addenda sequence, 84-87");
  assert.equal(tax[3].slice(87, 94), tax[2].slice(87, 94), "entry detail sequence matches the trace");
});

test("control totals: counts, entry hash and dollar totals", () => {
  const parsed = parseNachaFile(GOLDEN_PPD, { requirePayrollDescription: true });
  assert.deepEqual(parsed.errors, []);
  const batch = parsed.file.batches[0];
  assert.deepEqual(batch.control, { entryAddendaCount: 3, entryHash: 90000000 + 91234567 + 90000000, debitCents: 0, creditCents: 222221 });
  assert.deepEqual(parsed.file.control, { batchCount: 1, blockCount: 1, entryAddendaCount: 3, entryHash: 271234567, debitCents: 0, creditCents: 222221 });
  assert.equal(parsed.file.paddingRecords, 3);

  const tax = parseNachaFile(GOLDEN_CCD_TAX);
  assert.deepEqual(tax.errors, []);
  assert.equal(tax.file.batches[0].control!.entryAddendaCount, 2, "the addenda record is counted");
  assert.equal(tax.file.batches[0].entries[0].addenda, "TXP*XXXXX0001*99905*270301*1*124000*2*29000*3*150000\\", "masked unless full details are asked for");
  const full = parseNachaFile(GOLDEN_CCD_TAX, { includeFullNumbers: true }).file.batches[0];
  assert.equal(full.entries[0].addenda, "TXP*000000001*99905*270301*1*124000*2*29000*3*150000\\");
  assert.equal(full.entries[0].accountNumber, "99900000");
  assert.equal(full.entries[0].routingNumber, "987654320");
  assert.equal(full.companyId, "1000000001");
});

test("savings accounts use code 32 and checking accounts code 22", () => {
  const parsed = parseNachaFile(GOLDEN_PPD);
  assert.deepEqual(parsed.file.batches[0].entries.map((e) => e.transactionCode), ["22", "32", "22"]);
});

test("a balanced file adds one offsetting debit per batch and balances", () => {
  const balanced = { ...originator, balanced: true, offsetAccount: { routingNumber: SYNTHETIC_ROUTING_BANK, accountNumber: "9990000099", accountType: "CHECKING" as const } };
  const result = built(buildNachaFile(nachaInput(mustBuild(payrollInput()), { originator: balanced })));
  const parsed = parseNachaFile(result.bytes, { includeFullNumbers: true });
  assert.deepEqual(parsed.errors, []);
  const batch = parsed.file.batches[0];
  assert.equal(batch.serviceClassCode, "200");
  assert.equal(batch.entries.at(-1)!.transactionCode, "27");
  assert.equal(batch.entries.at(-1)!.amountCents, 222221);
  assert.equal(batch.control!.debitCents, batch.control!.creditCents);
  assert.equal(batch.control!.entryHash, 271234567 + 99999999);
  assert.equal(result.summary.totalDebitCents, 222221);
  assert.ok(result.summary.balanced);

  const missing = refused(buildNachaFile(nachaInput(mustBuild(payrollInput()), { originator: { ...originator, balanced: true } })));
  assert.match(missing[0].message, /balanced file needs the clinic's own funding account/);
});

test("payroll, contractors and each tax payment get their own batches with ascending traces", () => {
  const batch = mustBuild(payrollInput({
    contractorPayments: [contractorPayment("synthetic-bill-1", 50000)],
    taxDeposits: [
      taxDeposit,
      { depositId: "synthetic-deposit-2", agency: "CO_DOR", taxPeriodEnd: "2027-01-31", dueDate: "2027-02-16", effectiveDate: "2027-01-19", method: "ACH", liabilities: [liability("CO_DOR", [{ code: "CO_SIT", cents: 41200 }])] },
    ],
  }));
  const coDor = { ...agencyAch("CO_DOR"), txpLayout: confirmed({ fields: [{ kind: "TAXPAYER_ID" as const, key: "EIN" }, { kind: "TAX_TYPE_CODE" as const }, { kind: "PERIOD_END" as const, format: "YYMMDD" as const }, { kind: "LITERAL" as const, value: "T" }, { kind: "AMOUNT_CENTS" as const }], subcategories: [], maxSubcategories: 0 }) };
  const result = built(buildNachaFile(nachaInput(batch, { agencies: { IRS_941: agencyAch(), CO_DOR: coDor } })));
  const parsed = parseNachaFile(result.bytes, { requirePayrollDescription: true });
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.file.batches.map((b) => [b.standardEntryClass, b.entryDescription, b.effectiveEntryDate, b.entries.length]), [
    ["PPD", "PAYROLL", "270115", 3],
    ["CCD", "CONTRACTOR", "270115", 1],
    ["CCD", "TAXPAYMENT", "270119", 1],
    ["CCD", "TAXPAYMENT", "270119", 1],
  ]);
  assert.equal(parsed.file.batches[3].entries[0].addenda, "TXP*XXXXX0001*99905*270131*T*41200\\");
  assert.deepEqual(parsed.file.batches.flatMap((b) => b.entries.map((e) => e.traceSequence)), ["0000001", "0000002", "0000003", "0000004", "0000005", "0000006"]);
  assert.equal(parsed.file.control!.creditCents, batch.totals.totalCents);
  assert.equal(parsed.file.recordCount, 20, "16 records padded to two blocks");
  assert.equal(parsed.file.control!.blockCount, 2);
});

test("a tax payment is refused when agency details are missing, unconfirmed, stale or dated in the future", () => {
  const batch = taxBatch();
  assert.match(refused(buildNachaFile(nachaInput(batch)))[0].message, /bank payment details have not been set up/);

  const unconfirmed = { ...agencyAch(), accountNumber: confirmed("99900000", null) };
  const p1 = refused(buildNachaFile(nachaInput(batch, { agencies: { IRS_941: unconfirmed } })));
  assert.deepEqual(p1.map((p) => p.code), ["AGENCY_NOT_CONFIRMED"]);
  assert.match(p1[0].message, /account number has not been confirmed/);

  const stale = { ...agencyAch(), taxTypeCode: confirmed("99905", "2026-06-30") };
  assert.match(refused(buildNachaFile(nachaInput(batch, { agencies: { IRS_941: stale } })))[0].message, /tax type code has not been confirmed/);

  const future = { ...agencyAch(), routingNumber: confirmed(SYNTHETIC_ROUTING_AGENCY, "2027-02-01") };
  assert.equal(refused(buildNachaFile(nachaInput(batch, { agencies: { IRS_941: future } })))[0].code, "AGENCY_NOT_CONFIRMED");

  const noSource = { ...agencyAch(), txpLayout: { ...agencyAch().txpLayout, source: "" } };
  assert.match(refused(buildNachaFile(nachaInput(batch, { agencies: { IRS_941: noSource } })))[0].message, /addenda layout has not been confirmed/);

  const empty = { ...agencyAch(), taxTypeCode: confirmed("") };
  assert.equal(refused(buildNachaFile(nachaInput(batch, { agencies: { IRS_941: empty } })))[0].code, "AGENCY_NOT_CONFIGURED");
});

test("a tax payment is refused when the addenda cannot be built without guessing", () => {
  const batch = taxBatch();
  const noEin = refused(buildNachaFile(nachaInput(batch, { agencies: { IRS_941: agencyAch() }, taxpayerIds: {} })));
  assert.ok(noEin.every((p) => p.code === "TXP_INVALID"));

  const layout = agencyAch().txpLayout.value;
  const unmapped = { ...agencyAch(), txpLayout: confirmed({ ...layout, subcategories: layout.subcategories.slice(0, 2) }) };
  const p = refused(buildNachaFile(nachaInput(batch, { agencies: { IRS_941: unmapped } })));
  assert.match(p.map((x) => x.message).join(" "), /tax line FIT has no subcategory/);

  const tooLong = { ...agencyAch(), companyEntryDescription: confirmed("TAX PAYMENT") };
  assert.match(refused(buildNachaFile(nachaInput(batch, { agencies: { IRS_941: tooLong } })))[0].message, /entry description must be 1 to 10/);
});

test("routing numbers that fail the check digit are refused", () => {
  const batch = mustBuild(payrollInput());
  const badAccounts = { ...accounts, "acct-a1": { ...accounts["acct-a1"], routingNumber: "900000004" } };
  const p = refused(buildNachaFile(nachaInput(batch, { accounts: badAccounts })));
  assert.deepEqual(p.map((x) => x.code), ["INVALID_ROUTING"]);
  assert.match(p[0].message, /Synthetic Person A: the routing number does not pass the check-digit test/);

  const badBank = refused(buildNachaFile(nachaInput(batch, { originator: { ...originator, odfiRouting: "999999999" } })));
  assert.match(badBank[0].message, /originating bank routing number is not valid/);

  const badAgency = { ...agencyAch(), routingNumber: confirmed("987654321") };
  assert.equal(refused(buildNachaFile(nachaInput(taxBatch(), { agencies: { IRS_941: badAgency } })))[0].code, "INVALID_ROUTING");
});

test("bank details that are missing or do not match the approved account are refused", () => {
  const batch = mustBuild(payrollInput());
  const { "acct-b2": _dropped, ...fewer } = accounts;
  assert.match(refused(buildNachaFile(nachaInput(batch, { accounts: fewer })))[0].message, /bank details were not supplied for the account ending 0003/);
  const swapped = { ...accounts, "acct-a1": { ...accounts["acct-a1"], accountNumber: "9990000777" } };
  assert.match(refused(buildNachaFile(nachaInput(batch, { accounts: swapped })))[0].message, /do not match the approved account ending 0001/);
});

test("no file is built while a risk problem blocks; a reviewed warning is passed along", () => {
  const batch = mustBuild(payrollInput());
  const input = nachaInput(batch);
  const noHistory = { ...input, risk: { ...input.risk, history: [] } };
  assert.deepEqual(refused(buildNachaFile(noHistory)).map((p) => p.code), ["NEW_PAYEE", "NEW_PAYEE"]);

  const wrongTotal = { ...input, risk: { ...input.risk, approvedTotalCents: 1 } };
  assert.deepEqual(refused(buildNachaFile(wrongTotal)).map((p) => p.code), ["TOTAL_MISMATCH"]);

  const wrongHash = { ...input, risk: { ...input.risk, approvedBatchHash: "0".repeat(64) } };
  assert.deepEqual(refused(buildNachaFile(wrongHash)).map((p) => p.code), ["APPROVAL_HASH_MISMATCH"]);

  const reviewed = { ...noHistory, risk: { ...noHistory.risk, reviews: [
    { payeeId: "staff-a", code: "NEW_PAYEE" as const, reviewedBy: "synthetic-manager" },
    { payeeId: "staff-b", code: "NEW_PAYEE" as const, reviewedBy: "synthetic-manager" },
  ] } };
  const ok = built(buildNachaFile(reviewed));
  assert.equal(ok.warnings.length, 2);
  assert.equal(text(ok.bytes), GOLDEN_PPD);
});

test("summaries and refusals show the last four digits only", () => {
  const batch = mustBuild(payrollInput({ taxDeposits: [taxDeposit] }));
  const balanced = { ...originator, balanced: true, offsetAccount: { routingNumber: SYNTHETIC_ROUTING_BANK, accountNumber: "9990000099", accountType: "CHECKING" as const } };
  const result = built(buildNachaFile(nachaInput(batch, { agencies: { IRS_941: agencyAch() }, originator: balanced })));
  const secrets = [
    ...Object.values(accounts).flatMap((a) => [a.accountNumber, a.routingNumber]),
    "9990000099", "99900000", SYNTHETIC_ROUTING_AGENCY, SYNTHETIC_ROUTING_BANK, SYNTHETIC_EIN,
  ];
  const visible = JSON.stringify({ summary: result.summary, warnings: result.warnings, fileName: result.fileName });
  for (const secret of secrets) assert.ok(!visible.includes(secret), `summary leaks a full number ending ${secret.slice(-4)}`);
  assert.match(visible, /\*\*\*\*0001/);
  assert.match(visible, /TXP\*XXXXX0001\*99905/);
  assert.ok(result.summary.text.some((l) => l === "  Synthetic Person A, account ****0001: $1,234.56"));

  const bad = { ...accounts, "acct-a1": { ...accounts["acct-a1"], routingNumber: "900000004", accountNumber: "99900 00001" } };
  const problems = JSON.stringify(refused(buildNachaFile(nachaInput(batch, { accounts: bad, agencies: { IRS_941: agencyAch() } }))));
  for (const secret of [...secrets, "900000004", "99900 00001"]) assert.ok(!problems.includes(secret));

  const parsed = JSON.stringify(parseNachaFile(result.bytes));
  for (const secret of secrets.filter((s) => s !== SYNTHETIC_ROUTING_BANK)) assert.ok(!parsed.includes(secret), "the default parse result is masked");
});

test("payments by check or on an agency site are left out and listed", () => {
  const batch = mustBuild(payrollInput({ taxDeposits: [{ ...taxDeposit, method: "AGENCY_SITE" }] }));
  const result = built(buildNachaFile(nachaInput(batch)));
  assert.equal(text(result.bytes), GOLDEN_PPD);
  assert.deepEqual(result.summary.leftOut.map((l) => l.reason), ["paid on the agency site"]);
  const onlyTax = refused(buildNachaFile(nachaInput(batch, { include: ["TAX"] })));
  assert.deepEqual(onlyTax.map((p) => p.code), ["NOTHING_TO_SEND"]);
});

test("same-day sending must be chosen on purpose and stays inside the supplied limit", () => {
  const todayBatch = mustBuild(payrollInput({ stubs: [stub("staff-a", 123456, { payday: TODAY })] }));
  assert.deepEqual(refused(buildNachaFile(nachaInput(todayBatch))).map((p) => p.code), ["SAME_DAY_NOT_ALLOWED"]);

  const sameDay = built(buildNachaFile(nachaInput(todayBatch, { sameDay: { perPaymentLimitCents: 100_000_000, companyDescriptiveDate: "SD1300" } })));
  const parsed = parseNachaFile(sameDay.bytes);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.file.batches[0].effectiveEntryDate, "270113");
  assert.equal(parsed.file.batches[0].descriptiveDate, "SD1300");
  assert.ok(sameDay.summary.sameDay);

  assert.match(refused(buildNachaFile(nachaInput(todayBatch, { sameDay: { perPaymentLimitCents: 100_000, companyDescriptiveDate: "" } })))[0].message, /over the same-day limit/);
  assert.match(refused(buildNachaFile(nachaInput(mustBuild(payrollInput()), { sameDay: { perPaymentLimitCents: 100_000_000, companyDescriptiveDate: "" } })))[0].message, /only hold payments dated today/);
});

test("prenote file: zero-dollar test entries with prenote codes", () => {
  const result = built(buildNachaPrenoteFile({
    runId: "synthetic-prenote-1",
    originator,
    today: TODAY,
    effectiveDate: "2027-01-14",
    calendar,
    fileCreationTime: "0930",
    fileIdModifier: "B",
    payees: [
      { reference: "SYNTHETIC-A", displayName: "Synthetic Person A", account: accounts["acct-a1"] },
      { reference: "SYNTHETIC-B", displayName: "Synthetic Person B", account: accounts["acct-b1"] },
      { reference: "SYNTHETIC-C", displayName: "Synthetic Contractor C", account: accounts["acct-c1"] },
    ],
  }));
  const parsed = parseNachaFile(result.bytes, { requirePayrollDescription: true });
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.file.batches.map((b) => [b.standardEntryClass, b.entries.map((e) => [e.transactionCode, e.amountCents, e.kind])]), [
    ["PPD", [["23", 0, "PRENOTE"], ["33", 0, "PRENOTE"]]],
    ["CCD", [["23", 0, "PRENOTE"]]],
  ]);
  assert.equal(parsed.file.control!.creditCents, 0);
  assert.ok(result.summary.text.some((l) => /test entry, \$0\.00/.test(l)));

  const weekend = buildNachaPrenoteFile({ runId: "x", originator, today: TODAY, effectiveDate: "2027-01-16", calendar, fileCreationTime: "0930", fileIdModifier: "B", payees: [{ reference: "A", displayName: "Synthetic Person A", account: accounts["acct-a1"] }] });
  assert.deepEqual(refused(weekend).map((p) => p.code), ["DATE_NOT_BUSINESS_DAY"]);
});

test("line endings follow the bank's choice; names are cleaned to plain capitals", () => {
  const crlf = built(buildNachaFile(nachaInput(mustBuild(payrollInput()), { originator: { ...originator, lineEnding: "CRLF" } })));
  assert.equal(text(crlf.bytes), GOLDEN_PPD.replaceAll("\n", "\r\n"));
  assert.deepEqual(parseNachaFile(crlf.bytes).errors, []);
  assert.equal(achText("  Zoë  Núñez-O'Brien, Jr. "), "ZOE NUNEZ-O'BRIEN, JR.");
  assert.equal(achText("Synthetic 名前 <b>"), "SYNTHETIC B");
});

test("the validator catches a file that was changed after it was made", () => {
  const lines = GOLDEN_PPD.split("\n");
  const swap = (index: number, from: string, to: string) => lines.map((l, n) => (n === index ? l.replace(from, to) : l)).join("\n");
  const cases: [string, RegExp][] = [
    [swap(2, "0000123456", "0000923456"), /credit total does not match/],
    [swap(2, "6229000000039990000001", "6229123456759990000001"), /entry hash does not match/],
    [swap(2, "622900000003", "622900000004"), /routing number fails the check-digit test/],
    [swap(5, "8220000003", "8220000004"), /batch entry count is 4, but 3 records were found/],
    [swap(6, "9000001000001", "9000001000002"), /block count does not match/],
    [swap(3, "0999999990000002", "0999999990000001"), /trace numbers must go up/],
    [swap(1, "PPDPAYROLL   ", "PPDWAGES     "), /must use the entry description PAYROLL/],
    [lines.slice(0, 9).join("\n") + "\n", /must be a multiple of 10/],
    [swap(4, "SYNTHETIC PERSON B      0", "SYNTHETIC PERSON B     0"), /is 93 characters, not 94/],
    [swap(2, "A      0999999990000001", "A      1999999990000001"), /says an addenda record follows, but none does/],
    [swap(7, "9999", "9998"), /only padding records of 9s may follow/],
  ];
  for (const [file, pattern] of cases) {
    const result = parseNachaFile(file, { requirePayrollDescription: true });
    assert.ok(!result.ok);
    assert.match(result.errors.join(" "), pattern);
    assert.ok(!result.errors.join(" ").includes("9990000001"), "errors never repeat an account number");
  }
  assert.deepEqual(parseNachaFile("").errors, ["The file is empty."]);
  assert.deepEqual(parseNachaFile(GOLDEN_PPD.replaceAll("\n", "")).errors, [], "a file with no line breaks is read in 94-character records");
});
