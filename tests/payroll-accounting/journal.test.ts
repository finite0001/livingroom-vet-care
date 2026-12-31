import assert from "node:assert/strict";
import test from "node:test";
import {
  accountBalance,
  clearingBalance,
  DEFAULT_WORKERS_COMP_EXCLUSIONS,
  entryForContractorPayment,
  entryForDeposit,
  entryForNetPayDebit,
  entryForRemittance,
  entryTotals,
  groupingFromStaff,
  journalForRun,
  liabilityStatus,
  PostingBlockedError,
  qboPurchaseRequest,
  reversalOf,
  suggestedMapping,
  tieOut,
  workersCompClassOf,
  workersCompReport,
} from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import type { ContractorPayment, StaffPayrollInfo, TaxDeposit } from "../../supabase/functions/_shared/payroll/contract.ts";
import { depositFor, GROUP_OF, liabilitiesOf, linkedMapping, makeStub, PAYDAY, RUN_ID, syntheticRun } from "./synthetic-fixtures.ts";

const mapping = suggestedMapping();
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

function blocked(fn: () => unknown, code: string): PostingBlockedError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof PostingBlockedError, `expected PostingBlockedError, got ${error}`);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected a block with code ${code}`);
}

test("mixed run journal balances to the cent", () => {
  const stubs = syntheticRun();
  const entry = journalForRun(stubs, mapping);
  const totals = entryTotals(entry);
  const gross = sum(stubs.map((stub) => stub.grossCents));
  const employer = sum(stubs.flatMap((stub) => stub.employerTaxes.map((line) => line.cents)));
  const reimbursements = sum(stubs.map((stub) => stub.reimbursementCents));
  assert.equal(totals.debitCents, totals.creditCents);
  assert.equal(totals.debitCents, gross + employer + reimbursements);
  assert.equal(totals.debitCents, 926750 + 88183 + 4321);
  for (const line of entry.lines) {
    assert.ok(Number.isInteger(line.debitCents) && Number.isInteger(line.creditCents));
    assert.ok((line.debitCents > 0) !== (line.creditCents > 0), "each line is one-sided");
  }
  const amount = (role: string) => {
    const line = entry.lines.find((item) => item.role === role);
    return line ? line.debitCents - line.creditCents : 0;
  };
  assert.equal(amount("WAGES:ALL"), 926750);
  assert.equal(amount("REIMBURSEMENTS"), 4321);
  assert.equal(amount("TAX_LIABILITY:FIT"), -122345);
  assert.equal(amount("TAX_LIABILITY:SS_EE"), -56219);
  assert.equal(amount("TAX_LIABILITY:SS_ER"), -56219);
  assert.equal(amount("EMPLOYER_TAX_EXPENSE:FUTA"), 2561);
  assert.equal(amount("TAX_LIABILITY:FUTA"), -2561);
  assert.equal(amount("GARNISHMENTS_PAYABLE"), -15000);
  assert.equal(amount("DEDUCTIONS_PAYABLE:RETIREMENT_PRETAX"), -10000);
  assert.equal(amount("DEDUCTIONS_PAYABLE:HEALTH_PRETAX"), -20000);
  assert.equal(amount("NET_PAY_CLEARING"), -sum(stubs.map((stub) => stub.netCents)));
  assert.equal(entry.date, PAYDAY);
  assert.equal(entry.sourceId, RUN_ID);
});

test("grouping by staff group splits wages and still balances", () => {
  const stubs = syntheticRun();
  const entry = journalForRun(stubs, mapping, { mode: "BY_STAFF_GROUP", groupOf: GROUP_OF });
  const wages = entry.lines.filter((line) => line.role.startsWith("WAGES:"));
  assert.deepEqual(wages.map((line) => [line.role, line.debitCents]), [
    ["WAGES:FRONT_DESK", 158000],
    ["WAGES:TECHNICIANS", 268750],
    ["WAGES:VETERINARIANS", 500000],
  ]);
  assert.equal(wages[2].account.name, "Payroll Expenses:Wages - Veterinarians");
  const totals = entryTotals(entry);
  assert.equal(totals.debitCents, totals.creditCents);
  assert.ok(tieOut(stubs, entry, liabilitiesOf(stubs)).ok);
});

test("a staff member with no group blocks a grouped journal", () => {
  const error = blocked(
    () => journalForRun(syntheticRun(), mapping, { mode: "BY_STAFF_GROUP", groupOf: { "syn-staff-1": "TECHNICIANS" } }),
    "NO_STAFF_GROUP",
  );
  assert.match(error.message, /syn-stub-b, syn-stub-c/);
});

test("an unmapped role blocks posting with a clear message", () => {
  const partial = suggestedMapping();
  delete partial.accounts["GARNISHMENTS_PAYABLE"];
  delete partial.accounts["NET_PAY_CLEARING"];
  const error = blocked(() => journalForRun(syntheticRun(), partial), "UNMAPPED_ROLE");
  assert.deepEqual(error.missingRoles.sort(), ["GARNISHMENTS_PAYABLE", "NET_PAY_CLEARING"]);
  assert.match(error.message, /Choose an account for: .*Garnishments \(owed\).*Net pay clearing/);

  const blank = suggestedMapping();
  blank.accounts["WAGES:ALL"] = { name: "  ", id: null, type: "Expense" };
  blocked(() => journalForRun(syntheticRun(), blank), "UNMAPPED_ROLE");

  const unusedMissing = suggestedMapping();
  delete unusedMissing.accounts["EMPLOYER_TAX_EXPENSE:CO_FAMLI_ER"];
  delete unusedMissing.accounts["WAGES:MANAGEMENT"];
  assert.ok(journalForRun(syntheticRun(), unusedMissing), "roles with no amount do not block");
});

test("an account name a spreadsheet would run is rejected", () => {
  const bad = suggestedMapping();
  bad.accounts["WAGES:ALL"] = { name: "=HYPERLINK(1)", id: null, type: "Expense" };
  blocked(() => journalForRun(syntheticRun(), bad), "BAD_ACCOUNT_NAME");
});

test("paychecks from two runs, or that do not add up, are blocked", () => {
  const stubs = syntheticRun();
  blocked(() => journalForRun([...stubs, { ...stubs[0], stubId: "syn-stub-x", runId: "syn-other-run" }], mapping), "MIXED_RUN");
  blocked(() => journalForRun([{ ...stubs[0], netCents: stubs[0].netCents + 1 }], mapping), "STUB_DOES_NOT_ADD_UP");
  blocked(() => journalForRun([{ ...stubs[0], grossCents: stubs[0].grossCents + 1 }], mapping), "STUB_DOES_NOT_ADD_UP");
  blocked(() => journalForRun([], mapping), "EMPTY_RUN");
  blocked(() => journalForRun([stubs[0], stubs[0]], mapping), "DUPLICATE_STUB");
});

test("a negative adjustment larger than pay still gives one-sided, balanced lines", () => {
  const stub = makeStub({
    stubId: "syn-stub-neg",
    staffId: "syn-staff-1",
    earnings: [{ kind: "ADJUSTMENT", hours: null, cents: -5000 }],
    employeeTaxes: [["FIT", -500], ["SS_EE", -310]],
    employerTaxes: [["SS_ER", -310]],
  });
  const entry = journalForRun([stub], mapping);
  const totals = entryTotals(entry);
  assert.equal(totals.debitCents, totals.creditCents);
  const wages = entry.lines.find((line) => line.role === "WAGES:ALL")!;
  assert.equal(wages.creditCents, 5000);
  assert.ok(tieOut([stub], entry).ok);
});

test("clearing returns to zero after one batch debit", () => {
  const stubs = syntheticRun();
  const run = journalForRun(stubs, mapping);
  assert.equal(clearingBalance([run]).balanceCents, 653188);
  const debit = entryForNetPayDebit(
    { bankDebitId: "syn-bank-debit-1", runId: RUN_ID, date: PAYDAY, cents: 653188, reference: "Synthetic batch 1" },
    mapping,
  );
  const balance = clearingBalance([run, debit]);
  assert.equal(balance.balanceCents, 0);
  assert.ok(balance.isZero);
  assert.equal(debit.lines.filter((line) => line.role === "BANK").length, 1, "one bank line per entry");
});

test("clearing returns to zero after one debit per paycheck, and not before", () => {
  const stubs = syntheticRun();
  const run = journalForRun(stubs, mapping);
  const debits = stubs.map((stub, index) =>
    entryForNetPayDebit({ bankDebitId: `syn-bank-debit-${index}`, runId: RUN_ID, date: PAYDAY, cents: stub.netCents, reference: null }, mapping));
  assert.equal(clearingBalance([run, ...debits.slice(0, 2)]).balanceCents, stubs[2].netCents);
  assert.ok(clearingBalance([run, ...debits]).isZero);
  assert.equal(new Set(debits.map((entry) => entry.docNumber)).size, 3);
});

test("deposits clear each agency's liability", () => {
  const stubs = syntheticRun();
  const run = journalForRun(stubs, mapping);
  const liabilities = liabilitiesOf(stubs);
  const deposits = liabilities.map((liability, index) => depositFor(liability, index));
  const before = liabilityStatus(liabilities, [], "MONTH");
  assert.equal(before.length, 5);
  assert.ok(before.every((row) => row.outstandingCents === row.accruedCents && row.period === "2027-01"));

  const partial = liabilityStatus(liabilities, deposits.slice(0, 2), "QUARTER");
  assert.equal(partial.filter((row) => row.outstandingCents === 0).length, 2);
  assert.ok(partial.every((row) => row.period === "2027-Q1"));

  const entries = deposits.map((deposit) => entryForDeposit(deposit, mapping));
  assert.ok(liabilityStatus(liabilities, deposits, "MONTH").every((row) => row.outstandingCents === 0));
  for (const name of new Set(run.lines.filter((line) => line.role.startsWith("TAX_LIABILITY:")).map((line) => line.account.name))) {
    assert.equal(accountBalance([run, ...entries], name), 0, `${name} is back to zero`);
  }
  for (const entry of entries) {
    assert.equal(entry.lines.filter((line) => line.role === "BANK").length, 1);
    assert.match(entry.memo, /Confirmation 27021200000000\d\./);
  }
});

test("a deposit that does not add up, or mixes agencies, is blocked", () => {
  const [first] = liabilitiesOf(syntheticRun());
  const deposit = depositFor(first, 0);
  blocked(() => entryForDeposit({ ...deposit, cents: deposit.cents + 1 }, mapping), "DEPOSIT_DOES_NOT_ADD_UP");
  blocked(
    () => entryForDeposit({ ...deposit, lines: [{ code: "FUTA", cents: deposit.cents }] }, mapping),
    "WRONG_AGENCY",
  );
  blocked(() => entryForNetPayDebit({ bankDebitId: "syn-x", runId: RUN_ID, date: PAYDAY, cents: 0, reference: null }, mapping), "BAD_AMOUNT");
});

test("a garnishment remittance clears the garnishment account", () => {
  const run = journalForRun(syntheticRun(), mapping);
  const paid = entryForRemittance(
    { remittanceId: "syn-remit-1", deductionKind: "GARNISHMENT", payeeRef: "syn-payee-1", date: "2027-01-20", cents: 15000, reference: "Synthetic order" },
    mapping,
  );
  assert.equal(accountBalance([run, paid], "Payroll Liabilities:Garnishments"), 0);
});

test("a reversal nets every account to zero and is never an edit", () => {
  const entry = journalForRun(syntheticRun(), mapping, { mode: "BY_STAFF_GROUP", groupOf: GROUP_OF });
  const frozen = JSON.stringify(entry);
  const reversal = reversalOf(entry, "2027-01-18");
  assert.equal(JSON.stringify(entry), frozen, "the original is untouched");
  assert.equal(reversal.docNumber, `${entry.docNumber}-V`);
  assert.equal(reversal.reverses, entry.docNumber);
  assert.equal(reversal.date, "2027-01-18");
  assert.notEqual(reversal.idempotencyKey, entry.idempotencyKey);
  for (const name of new Set(entry.lines.map((line) => line.account.name))) {
    assert.equal(accountBalance([entry, reversal], name), 0, name);
  }
  assert.ok(clearingBalance([entry, reversal]).isZero);
  blocked(() => reversalOf(reversal), "ALREADY_A_REVERSAL");

  const replacement = journalForRun(syntheticRun(), mapping, { mode: "NONE" }, { version: 2 });
  assert.equal(replacement.docNumber, `${entry.docNumber}-R1`);
  assert.equal(replacement.replaces, entry.docNumber);
  assert.notEqual(replacement.idempotencyKey, entry.idempotencyKey);
  const secondReversal = reversalOf(replacement);
  assert.ok(secondReversal.docNumber.length <= 21, secondReversal.docNumber);
  blocked(() => journalForRun(syntheticRun(), mapping, { mode: "NONE" }, { version: 11 }), "TOO_MANY_REPLACEMENTS");
});

test("document numbers and idempotency keys are stable across re-runs", () => {
  const first = journalForRun(syntheticRun(), mapping);
  const again = journalForRun(syntheticRun().reverse(), mapping);
  assert.equal(first.docNumber, "PR-270115-012345");
  assert.equal(first.idempotencyKey, "PR-5f0c2a9e111142228333abcdef012345-v1");
  assert.equal(again.docNumber, first.docNumber);
  assert.equal(again.idempotencyKey, first.idempotencyKey);
  assert.deepEqual(again.lines, first.lines, "paycheck order does not change the journal");
  assert.deepEqual(journalForRun(syntheticRun(), mapping), first);

  const deposit = depositFor(liabilitiesOf(syntheticRun())[0], 7);
  assert.deepEqual(entryForDeposit(deposit, mapping), entryForDeposit({ ...deposit }, mapping));
  const all = [first, reversalOf(first), entryForDeposit(deposit, mapping)];
  for (const entry of all) {
    assert.ok(entry.docNumber.length <= 21, entry.docNumber);
    assert.ok(entry.idempotencyKey.length <= 50, entry.idempotencyKey);
    assert.match(entry.idempotencyKey, /^[A-Za-z0-9-]+$/);
  }
  assert.equal(new Set(all.map((entry) => entry.idempotencyKey)).size, 3);
  blocked(() => journalForRun([makeStub({ stubId: "s", staffId: "syn-staff-1", earnings: [{ kind: "REGULAR", hours: 1, cents: 100 }], employeeTaxes: [], employerTaxes: [] }, "x".repeat(60))], mapping), "ID_TOO_LONG");
});

test("tie-out matches the paychecks and catches a changed journal", () => {
  const stubs = syntheticRun();
  const entry = journalForRun(stubs, mapping);
  const report = tieOut(stubs, entry, liabilitiesOf(stubs));
  assert.ok(report.ok);
  assert.equal(report.rows.length, 7 + 5);
  assert.ok(report.rows.every((row) => row.differenceCents === 0));

  const changed = structuredClone(entry);
  changed.lines.find((line) => line.role === "TAX_LIABILITY:FIT")!.creditCents -= 1;
  changed.lines.find((line) => line.role === "NET_PAY_CLEARING")!.creditCents += 1;
  const bad = tieOut(stubs, changed, liabilitiesOf(stubs));
  assert.equal(bad.ok, false);
  assert.deepEqual(
    bad.rows.filter((row) => row.differenceCents !== 0).map((row) => [row.label, row.differenceCents]),
    [["Taxes owed (employee and employer)", -1], ["Net pay", 1], ["Owed to IRS_941", -1]],
  );
});

test("itemised unemployment and the city tax post to their own roles and balance", () => {
  // Synthetic amounts. Each unemployment part and each side of the city tax is its own line.
  const stub = makeStub({
    stubId: "syn-stub-city",
    staffId: "syn-staff-1",
    earnings: [{ kind: "REGULAR", hours: 80, cents: 200000 }],
    employeeTaxes: [["FIT", 20000], ["SS_EE", 12400], ["MED_EE", 2900], ["CO_SIT", 8000], ["DEN_OPT_EE", 575]],
    employerTaxes: [["SS_ER", 12400], ["MED_ER", 2900], ["CO_SUI_BASE", 3400], ["CO_SUI_SUPPORT", 380], ["CO_SUI_SOLVENCY", 120], ["DEN_OPT_ER", 400]],
  });
  const entry = journalForRun([stub], mapping);
  const totals = entryTotals(entry);
  assert.equal(totals.debitCents, totals.creditCents);
  const amount = (role: string) => {
    const line = entry.lines.find((item) => item.role === role);
    return line ? line.debitCents - line.creditCents : 0;
  };
  assert.equal(amount("EMPLOYER_TAX_EXPENSE:CO_SUI_BASE"), 3400);
  assert.equal(amount("EMPLOYER_TAX_EXPENSE:CO_SUI_SUPPORT"), 380);
  assert.equal(amount("EMPLOYER_TAX_EXPENSE:CO_SUI_SOLVENCY"), 120);
  assert.equal(amount("TAX_LIABILITY:CO_SUI_BASE"), -3400);
  assert.equal(amount("TAX_LIABILITY:CO_SUI_SUPPORT"), -380);
  assert.equal(amount("TAX_LIABILITY:CO_SUI_SOLVENCY"), -120);
  assert.equal(amount("TAX_LIABILITY:DEN_OPT_EE"), -575);
  assert.equal(amount("EMPLOYER_TAX_EXPENSE:DEN_OPT_ER"), 400);
  assert.equal(amount("TAX_LIABILITY:DEN_OPT_ER"), -400);
  // Lines that are zero (family leave, federal unemployment, extra Medicare) make no journal line.
  assert.ok(!entry.lines.some((line) => /CO_FAMLI|FUTA|ADDL_MED/.test(line.role)));
  assert.ok(entry.lines.every((line) => line.debitCents + line.creditCents > 0));

  const liabilities = liabilitiesOf([stub]);
  assert.ok(tieOut([stub], entry, liabilities).ok);
  const city = liabilities.find((item) => item.agency === "DENVER_OPT")!;
  assert.deepEqual(city.lines.map((line) => [line.code, line.cents]), [["DEN_OPT_EE", 575], ["DEN_OPT_ER", 400]]);
  const unemployment = liabilities.find((item) => item.agency === "CO_UI")!;
  assert.equal(unemployment.cents, 3900);

  // One deposit to each of the two offices clears its accounts.
  const paid = [city, unemployment].map((liability, index) => entryForDeposit(depositFor(liability, index), mapping));
  assert.equal(accountBalance([entry, ...paid], "Payroll Liabilities:City Occupational Tax"), 0);
  assert.equal(accountBalance([entry, ...paid], "Payroll Liabilities:State Unemployment"), 0);
  assert.match(paid[0].memo, /City occupational privilege tax office/);
  assert.equal(paid[0].lines.filter((line) => line.role === "BANK").length, 1);
  assert.ok(liabilityStatus(liabilities, [city, unemployment].map((liability, index) => depositFor(liability, index)), "MONTH")
    .filter((row) => row.agency === "DENVER_OPT" || row.agency === "CO_UI").every((row) => row.outstandingCents === 0));

  // A zero line never needs an account: a mapping with no city or solvency accounts still posts the ordinary run.
  const lean = suggestedMapping();
  for (const role of Object.keys(lean.accounts)) if (/DEN_OPT|CO_SUI_SOLVENCY|BACKUP_WH|CONTRACTOR/.test(role)) delete lean.accounts[role];
  assert.ok(journalForRun(syntheticRun(), lean));
  blocked(() => journalForRun([stub], lean), "UNMAPPED_ROLE");
});

const contractorPayment = (over: Partial<ContractorPayment> = {}): ContractorPayment => ({
  paymentId: "syn-contractor-pay-1",
  contractorId: "syn-contractor-1",
  paidOn: "2027-02-05",
  grossCents: 100000,
  reportableCents: 100000,
  backupWithholdingCents: 24000, // Synthetic amount; the rate is not figured here.
  netCents: 76000,
  method: "ACH",
  account: null,
  memo: "Synthetic relief shift",
  ...over,
});

test("a contractor payment with backup withholding balances and is never wages", () => {
  const entry = entryForContractorPayment(contractorPayment(), mapping);
  const totals = entryTotals(entry);
  assert.equal(totals.debitCents, 100000);
  assert.equal(totals.creditCents, 100000);
  assert.deepEqual(entry.lines.map((line) => [line.role, line.debitCents, line.creditCents]), [
    ["CONTRACTOR_EXPENSE", 100000, 0],
    ["TAX_LIABILITY:BACKUP_WH", 0, 24000],
    ["BANK", 0, 76000],
  ]);
  assert.equal(entry.kind, "CONTRACTOR_PAYMENT");
  assert.equal(entry.sourceType, "contractor_payment");
  assert.equal(entry.date, "2027-02-05");
  assert.match(entry.docNumber, /^CP-270205-/);
  assert.ok(entry.docNumber.length <= 21 && entry.idempotencyKey.length <= 50);
  assert.ok(!entry.lines.some((line) => line.role.startsWith("WAGES:") || line.role === "NET_PAY_CLEARING"));
  assert.deepEqual(entryForContractorPayment(contractorPayment(), mapping), entry);

  // With nothing withheld there is no withholding line, and no account is needed for it.
  const lean = suggestedMapping();
  delete lean.accounts["TAX_LIABILITY:BACKUP_WH"];
  const plain = entryForContractorPayment(contractorPayment({ paymentId: "syn-contractor-pay-2", backupWithholdingCents: 0, netCents: 100000 }), lean);
  assert.deepEqual(plain.lines.map((line) => line.role), ["CONTRACTOR_EXPENSE", "BANK"]);
  blocked(() => entryForContractorPayment(contractorPayment(), lean), "UNMAPPED_ROLE");
  // One payment from the bank goes to QuickBooks as a purchase; one with withholding goes as a journal entry.
  const linked = linkedMapping();
  assert.equal(qboPurchaseRequest(entryForContractorPayment(contractorPayment({ backupWithholdingCents: 0, netCents: 100000 }), linked)).body.Line.length, 1);
  blocked(() => qboPurchaseRequest(entryForContractorPayment(contractorPayment(), linked)), "NOT_A_PAYMENT");

  blocked(() => entryForContractorPayment(contractorPayment({ netCents: 76001 }), mapping), "PAYMENT_DOES_NOT_ADD_UP");
  blocked(() => entryForContractorPayment(contractorPayment({ grossCents: 0, backupWithholdingCents: 0, netCents: 0 }), mapping), "BAD_AMOUNT");
  blocked(() => entryForContractorPayment(contractorPayment({ method: "CARD_OR_PAYMENT_APP" }), mapping), "NOT_A_BANK_PAYMENT");

  const reversal = reversalOf(entry);
  for (const name of new Set(entry.lines.map((line) => line.account.name))) assert.equal(accountBalance([entry, reversal], name), 0, name);
});

test("a Form 945 deposit clears the backup withholding owed", () => {
  const payment = entryForContractorPayment(contractorPayment(), mapping);
  const deposit: TaxDeposit = {
    depositId: "syn-deposit-945",
    agency: "IRS_945",
    period: "2027-02",
    periodStart: "2027-02-01",
    periodEnd: "2027-02-28",
    dueDate: "2027-03-15",
    settlementDate: "2027-03-10",
    method: "ACH",
    lines: [{ code: "BACKUP_WH", cents: 24000 }],
    cents: 24000,
    confirmationNumber: "270310000000945",
  };
  const entry = entryForDeposit(deposit, mapping);
  assert.deepEqual(entry.lines.map((line) => [line.role, line.debitCents, line.creditCents]), [
    ["TAX_LIABILITY:BACKUP_WH", 24000, 0],
    ["BANK", 0, 24000],
  ]);
  assert.match(entry.memo, /IRS \(backup withholding\)/);
  assert.equal(accountBalance([payment, entry], "Payroll Liabilities:Backup Withholding"), 0);
  assert.equal(qboPurchaseRequest(entryForDeposit(deposit, linkedMapping())).body.Line.length, 1);
  // Backup withholding is not a payroll tax: it cannot ride on the payroll tax deposit, nor the reverse.
  blocked(() => entryForDeposit({ ...deposit, agency: "IRS_941" }, mapping), "WRONG_AGENCY");
  blocked(() => entryForDeposit({ ...deposit, lines: [{ code: "FIT", cents: 24000 }] }, mapping), "WRONG_AGENCY");
});

test("staff records from the contract drive grouping and job classes; both overtime premiums are left out", () => {
  const staff: StaffPayrollInfo[] = [
    { staffId: "syn-staff-1", staffGroup: GROUP_OF["syn-staff-1"], workersCompClass: "SYN-A", retirementPlanType: null },
    { staffId: "syn-staff-2", staffGroup: GROUP_OF["syn-staff-2"], workersCompClass: "SYN-A", retirementPlanType: null },
    { staffId: "syn-staff-3", staffGroup: GROUP_OF["syn-staff-3"], workersCompClass: null, retirementPlanType: null },
  ];
  const stubs = syntheticRun();
  assert.deepEqual(journalForRun(stubs, mapping, groupingFromStaff(staff)), journalForRun(stubs, mapping, { mode: "BY_STAFF_GROUP", groupOf: GROUP_OF }));
  assert.deepEqual(workersCompClassOf(staff), { "syn-staff-1": "SYN-A", "syn-staff-2": "SYN-A" });

  const withColorado = structuredClone(stubs);
  const target = withColorado.find((stub) => stub.earnings.some((line) => line.kind === "OVERTIME_PREMIUM_FLSA"))!;
  target.earnings.push({ kind: "OVERTIME_PREMIUM_CO", hours: 2, cents: 2500 });
  target.grossCents += 2500;
  target.netCents += 2500;
  const classOf = { ...workersCompClassOf(staff), "syn-staff-3": "SYN-B" };
  const report = workersCompReport(withColorado, { classOf, classLabels: {}, excludedEarningKinds: DEFAULT_WORKERS_COMP_EXCLUSIONS, ruleConfirmed: false });
  const premium = report.rows.reduce((total, row) => total + row.overtimePremiumCents, 0);
  assert.equal(premium, 6250 + 2500);
  const gross = withColorado.reduce((total, stub) => total + stub.earnings.reduce((t, line) => t + line.cents, 0), 0);
  assert.equal(report.rows.reduce((total, row) => total + row.reportableCents, 0), gross - 8750);
});
