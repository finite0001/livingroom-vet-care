import assert from "node:assert/strict";
import test from "node:test";
import {
  csvCell,
  entryForDeposit,
  entryForNetPayDebit,
  generalLedgerCsv,
  generalLedgerDetail,
  journalForRun,
  payrollRegister,
  PostingBlockedError,
  qboJournalCsv,
  qboJournalEntryRequest,
  qboPurchaseRequest,
  reversalOf,
  suggestedMapping,
  SUGGESTED_CHART,
  taxLiabilityReport,
  workersCompReport,
  DEFAULT_WORKERS_COMP_EXCLUSIONS,
} from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import type { JournalEntry } from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import { textIsClean } from "../../supabase/functions/_shared/payroll/evidence/index.ts";
import { depositFor, GROUP_OF, liabilitiesOf, linkedMapping, PAYDAY, RUN_ID, syntheticRun } from "./synthetic-fixtures.ts";

const mapping = suggestedMapping();

/** A small CSV reader for the tests: handles quotes, doubled quotes and CRLF. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\r" && text[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; }
    else cell += ch;
  }
  assert.equal(cell, "", "file ends with a line break");
  assert.equal(row.length, 0);
  return rows;
}

function throwsBlocked(fn: () => unknown, code: string): PostingBlockedError {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  assert.ok(caught instanceof PostingBlockedError, `expected a block with code ${code}`);
  assert.equal(caught.code, code);
  return caught;
}

test("csvCell quotes text, doubles quotes and defuses formulas", () => {
  assert.equal(csvCell("plain"), '"plain"');
  assert.equal(csvCell('say "hi", ok'), '"say ""hi"", ok"');
  assert.equal(csvCell(null), '""');
  assert.equal(csvCell("line one\r\nline two"), '"line one line two"');
  for (const start of ["=", "+", "-", "@", "  =", "\t="]) {
    assert.equal(csvCell(`${start}SUM(A1)`), `"'${start}SUM(A1)"`, JSON.stringify(start));
  }
  assert.equal(csvCell("Wages - Front Desk"), '"Wages - Front Desk"');
});

test("QuickBooks journal import file has the confirmed columns and balances", () => {
  const entry = journalForRun(syntheticRun(), mapping, { mode: "BY_STAFF_GROUP", groupOf: GROUP_OF });
  const csv = qboJournalCsv([entry]);
  const rows = parseCsv(csv);
  assert.deepEqual(rows[0], ["Journal No.", "Journal Date", "Account Name", "Description", "Debits", "Credits"]);
  assert.equal(rows.length - 1, entry.lines.length);
  let debits = 0;
  let credits = 0;
  for (const row of rows.slice(1)) {
    assert.equal(row.length, 6);
    assert.equal(row[0], "PR-270115-012345");
    assert.equal(row[1], "01/15/2027");
    assert.ok((row[4] === "") !== (row[5] === ""), "one amount per row");
    for (const amount of [row[4], row[5]]) assert.match(amount, /^(\d+\.\d{2})?$/);
    debits += Math.round(Number(row[4] || 0) * 100);
    credits += Math.round(Number(row[5] || 0) * 100);
  }
  assert.equal(debits, credits);
  assert.equal(debits, 926750 + 88183 + 4321);
  assert.ok(rows.some((row) => row[2] === "Payroll Expenses:Wages - Technicians" && row[4] === "2687.50"));
  assert.ok(rows.some((row) => row[2] === "Net Pay Clearing" && row[5] === "6531.88"));
  assert.ok(textIsClean(csv), "no SSN or bank number shapes in the file");
  assert.ok(!csv.includes("syn-staff"), "no per-person detail in the journal");
  assert.equal(qboJournalCsv([entry]), csv, "same bytes every time");
});

test("the import file is formula-safe and escapes quotes in descriptions", () => {
  const entry: JournalEntry = structuredClone(journalForRun(syntheticRun(), mapping));
  entry.lines[0].description = '=cmd|"/c calc"!A1';
  entry.lines[1].description = "+1 added, with a comma";
  entry.memo = "@memo";
  const csv = qboJournalCsv([entry], { includeMemo: true, location: "-Main", classByRole: { "WAGES:ALL": "=Class" }, dateStyle: "YYYY-MM-DD" });
  const rows = parseCsv(csv);
  assert.deepEqual(rows[0].slice(6), ["Memo", "Location", "Class"]);
  assert.equal(rows[1][3], `'=cmd|"/c calc"!A1`);
  assert.equal(rows[2][3], "'+1 added, with a comma");
  assert.equal(rows[1][1], PAYDAY);
  assert.equal(rows[1][6], "'@memo");
  assert.equal(rows[1][7], "'-Main");
  assert.equal(rows[1][8], "'=Class");
  for (const line of csv.trim().split("\r\n").slice(1)) {
    for (const cell of line.split('","')) assert.ok(!/^"?[=+\-@]/.test(cell), cell);
  }
});

test("the import file refuses unbalanced, duplicate, empty or oversized input", () => {
  const entry = journalForRun(syntheticRun(), mapping);
  const broken = structuredClone(entry);
  broken.lines[0].debitCents += 1;
  throwsBlocked(() => qboJournalCsv([broken]), "NOT_BALANCED");
  throwsBlocked(() => qboJournalCsv([entry, entry]), "DUPLICATE_DOC_NUMBER");
  throwsBlocked(() => qboJournalCsv([]), "EMPTY_FILE");
  throwsBlocked(() => qboJournalCsv([entry], { maxLines: 5 }), "FILE_TOO_LONG");
});

test("QuickBooks API journal body uses linked account ids and the request id", () => {
  const error = throwsBlocked(() => qboJournalEntryRequest(journalForRun(syntheticRun(), mapping)), "ACCOUNT_NOT_LINKED");
  assert.match(error.message, /not linked yet/);

  const entry = journalForRun(syntheticRun(), linkedMapping(), { mode: "BY_STAFF_GROUP", groupOf: GROUP_OF });
  const request = qboJournalEntryRequest(entry, { classIdByRole: { "WAGES:TECHNICIANS": "9" }, locationId: "2" });
  assert.equal(request.method, "POST");
  assert.equal(request.path, "/v3/company/{realmId}/journalentry");
  assert.equal(request.requestId, entry.idempotencyKey);
  assert.ok(request.requestId.length <= 50);
  assert.equal(request.body.TxnDate, PAYDAY);
  assert.equal(request.body.DocNumber, entry.docNumber);
  assert.ok(request.body.DocNumber.length <= 21);
  assert.match(request.body.PrivateNote, new RegExp(RUN_ID));
  const cents = (type: string) =>
    request.body.Line.filter((line) => line.JournalEntryLineDetail.PostingType === type)
      .reduce((total, line) => total + Math.round(line.Amount * 100), 0);
  assert.equal(cents("Debit"), cents("Credit"));
  assert.equal(cents("Debit"), 1019254);
  for (const line of request.body.Line) {
    assert.equal(line.DetailType, "JournalEntryLineDetail");
    assert.ok(line.Amount > 0);
    assert.match(line.JournalEntryLineDetail.AccountRef.value, /^\d+$/);
    assert.deepEqual(line.JournalEntryLineDetail.DepartmentRef, { value: "2" });
  }
  const technicians = request.body.Line.find((line) => line.Description.includes("technicians"))!;
  assert.deepEqual(technicians.JournalEntryLineDetail.ClassRef, { value: "9" });
  assert.equal(technicians.Amount, 2687.5);
  assert.deepEqual(qboJournalEntryRequest(entry, { classIdByRole: { "WAGES:TECHNICIANS": "9" }, locationId: "2" }), request);
  assert.ok(textIsClean(JSON.stringify(request)));
});

test("QuickBooks API purchase body is one payment from the bank", () => {
  const linked = linkedMapping();
  const liability = liabilitiesOf(syntheticRun()).find((item) => item.agency === "IRS_941")!;
  const deposit = entryForDeposit(depositFor(liability, 1), linked);
  const request = qboPurchaseRequest(deposit, { payeeVendorId: "55" });
  assert.equal(request.path, "/v3/company/{realmId}/purchase");
  assert.equal(request.requestId, deposit.idempotencyKey);
  assert.equal(request.body.PaymentType, "Cash");
  assert.equal(request.body.AccountRef.name, "Checking");
  assert.deepEqual(request.body.EntityRef, { value: "55", type: "Vendor" });
  assert.equal(request.body.DocNumber, deposit.docNumber);
  assert.equal(request.body.Line.length, liability.lines.length);
  assert.ok(request.body.Line.every((line) => line.DetailType === "AccountBasedExpenseLineDetail"));
  assert.equal(request.body.Line.reduce((total, line) => total + Math.round(line.Amount * 100), 0), liability.cents);

  const netPay = entryForNetPayDebit({ bankDebitId: "syn-bank-debit-1", runId: RUN_ID, date: PAYDAY, cents: 653188, reference: null }, linked);
  const netRequest = qboPurchaseRequest(netPay, { paymentType: "Check" });
  assert.equal(netRequest.body.PaymentType, "Check");
  assert.equal(netRequest.body.Line[0].Amount, 6531.88);
  assert.equal(netRequest.body.EntityRef, undefined);

  throwsBlocked(() => qboPurchaseRequest(journalForRun(syntheticRun(), linked)), "NOT_A_PAYMENT");
  throwsBlocked(() => qboPurchaseRequest(reversalOf(deposit)), "NOT_A_PAYMENT");
  assert.equal(qboJournalEntryRequest(reversalOf(deposit)).body.DocNumber, `${deposit.docNumber}-V`);
});

test("generic ledger file carries the trail back to the source", () => {
  const run = journalForRun(syntheticRun(), mapping);
  const reversal = reversalOf(run);
  const rows = parseCsv(generalLedgerCsv([run, reversal]));
  assert.deepEqual(rows[0].slice(0, 8), ["Document No", "Date", "Entry Type", "Account", "Account Type", "Description", "Debit", "Credit"]);
  assert.equal(rows.length - 1, run.lines.length * 2);
  assert.equal(rows[1][1], PAYDAY);
  assert.equal(rows[1][10], RUN_ID);
  const last = rows[rows.length - 1];
  assert.equal(last[0], `${run.docNumber}-V`);
  assert.equal(last[12], run.docNumber);
  const total = (column: number) => rows.slice(1).reduce((sum, row) => sum + Math.round(Number(row[column] || 0) * 100), 0);
  assert.equal(total(6), total(7));
});

test("the suggested chart covers every role a run can use, with no ids", () => {
  const roles = SUGGESTED_CHART.map((row) => row.role);
  assert.equal(new Set(roles).size, roles.length);
  for (const role of ["NET_PAY_CLEARING", "BANK", "GARNISHMENTS_PAYABLE", "REIMBURSEMENTS", "TAX_LIABILITY:ADDL_MED", "EMPLOYER_TAX_EXPENSE:CO_FAMLI_ER"]) {
    assert.ok(roles.includes(role as never), role);
  }
  assert.ok(Object.values(suggestedMapping().accounts).every((account) => account.id === null));
});

test("payroll register totals match the paychecks", () => {
  const stubs = syntheticRun();
  const register = payrollRegister(stubs);
  assert.equal(register.rows.length, 3);
  assert.equal(register.totals.grossCents, 926750);
  assert.equal(register.totals.netCents, 653188);
  assert.equal(register.totals.reimbursementCents, 4321);
  assert.equal(register.totals.deductions.GARNISHMENT, 15000);
  assert.equal(register.totals.employerTaxCents, 88183);
  assert.equal(register.totals.earnings.BONUS, 50000);
  assert.equal(register.rows[0].hours, 85, "overtime hours counted once");
  for (const row of register.rows) {
    assert.equal(row.grossCents - row.employeeTaxCents - row.deductionCents + row.reimbursementCents, row.netCents);
  }
});

test("tax liability report and ledger detail roll up correctly", () => {
  const stubs = syntheticRun();
  const liabilities = liabilitiesOf(stubs);
  const deposits = liabilities.slice(0, 1).map((liability, index) => depositFor(liability, index));
  const report = taxLiabilityReport(liabilities, deposits, "QUARTER");
  assert.equal(report.accruedCents, 232883 + 88183);
  assert.equal(report.depositedCents, liabilities[0].cents);
  assert.equal(report.outstandingCents, report.accruedCents - report.depositedCents);

  const run = journalForRun(stubs, mapping);
  const detail = generalLedgerDetail([run, ...deposits.map((deposit) => entryForDeposit(deposit, mapping))]);
  const clearing = detail.filter((row) => row.account === "Net Pay Clearing");
  assert.equal(clearing[clearing.length - 1].balanceCents, -653188);
  const federal = detail.filter((row) => row.account === "Payroll Liabilities:Federal Income Tax Withholding");
  assert.equal(federal[federal.length - 1].balanceCents, liabilities[0].agency === "IRS_941" ? 0 : -122345);
});

test("workers' compensation report leaves out the overtime premium by class", () => {
  const stubs = syntheticRun();
  const config = {
    classOf: { "syn-staff-1": "SYN-100", "syn-staff-2": "SYN-100", "syn-staff-3": "SYN-200" },
    classLabels: { "SYN-100": "Synthetic clinical", "SYN-200": "Synthetic clerical" },
    excludedEarningKinds: DEFAULT_WORKERS_COMP_EXCLUSIONS,
    ruleConfirmed: false,
  };
  const report = workersCompReport(stubs, config);
  assert.deepEqual(report.rows.map((row) => [row.classCode, row.staffCount, row.grossCents, row.overtimePremiumCents, row.reportableCents]), [
    ["SYN-100", 2, 768750, 6250, 762500],
    ["SYN-200", 1, 158000, 0, 158000],
  ]);
  assert.equal(report.totals.reportableCents, 920500);
  assert.equal(report.needsConfirmation, true);
  assert.match(report.notes.join(" "), /Not confirmed yet/);
  assert.equal(workersCompReport(stubs, { ...config, ruleConfirmed: true }).notes.length, 2);
  assert.equal(workersCompReport(stubs, { ...config, excludedEarningKinds: [] }).totals.reportableCents, 926750);
  const error = throwsBlocked(() => workersCompReport(stubs, { ...config, classOf: { "syn-staff-1": "SYN-100" } }), "NO_JOB_CLASS");
  assert.match(error.message, /syn-staff-2, syn-staff-3/);
});
