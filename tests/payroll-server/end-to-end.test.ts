// A regular run, a contractor run and a correction, from the frozen run to the books, through the real handlers.
// The pretend database keeps state and answers in the shapes written above
// payroll_calc_inputs (180900), payroll_payment_inputs (181600),
// payroll_file_record (181400) and payroll_accounting_inputs (181700).
// Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContractorPayment, Liability, Paystub } from "../../supabase/functions/_shared/payroll/contract.ts";
import { suggestedMapping } from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import { parseNachaFile } from "../../supabase/functions/_shared/payroll/payments/index.ts";
import { createAccountingHandler } from "../../supabase/functions/_shared/payroll/server/accounting.ts";
import type { AccountingFilesResponse, BankFileResponse, CalculateStoredResponse, ChecksResponse, PaymentsPreviewResponse, PlanCorrectionResponse } from "../../supabase/functions/_shared/payroll/server/api-types.ts";
import { createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";
import { createFilesHandler } from "../../supabase/functions/_shared/payroll/server/files.ts";
import { AFTER, FIX, twoRuns } from "./correction-clinic.ts";
import { ACCOUNT_A, ACCOUNT_B, ACCOUNT_C, ACCOUNT_ID_C, calcInputs, calcStaff, CONTRACTOR, dbError, EMPLOYER, fingerprintOf, line, MANAGER, PAYDAY, post, regularContent, REQUEST, rowOf, RUN, send, STAFF_A, STAFF_B, storedBank, world } from "./helpers.ts";
import { bankRows, paymentInputs, paymentsRead } from "./payments-fixture.ts";

const PLAN = "00000000-0000-4000-8000-0000000000d1";
const DEPOSIT = "00000000-0000-4000-8000-0000000000d2";
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const conflict = (message: string) => dbError("PT409", message);

/** Person A: 46 and 40 hours at $30, a promised $200 bonus, $25 back, a deduction, some work in Denver. Person B: a salary. */
function frozenRun() {
  const a = [line(STAFF_A, 1, { overtime_hours: 6 }), line(STAFF_A, 2)];
  const b = [1, 2].map((w) => line(STAFF_B, w as 1 | 2, { employment_type: "SALARIED_EXEMPT", basis: "ANNUAL_SALARY", amount_cents: 9_100_000, regular_hours: 0, salary_days: 7 }));
  return regularContent({
    lines: [...a, ...b], rows: [rowOf(a[0], { bonus_cents: 20_000 }), rowOf(a[1], { reimbursement_cents: 2500 })],
    bonuses: [{ id: REQUEST, staff_id: STAFF_A, name: "Synthetic Person A", amount_cents: 20_000, discretionary: false, reason: "Synthetic", recorded_by: "Synthetic Manager" }],
    reimbursements: [{ staff_id: STAFF_A, amount_cents: 2500 }], estimated_gross_cents: 240_000 + 27_000 + 20_000 + 350_000,
  });
}

async function clinic() {
  const rows = await bankRows();
  const { inputs: setup } = await paymentInputs(); // accounts, history, limits, bank and agency setup
  const db = {
    approved: false, stubs: [] as Paystub[], liabilities: [] as Liability[], approval: null as { batchHash: string; totalCents: number } | null,
    files: [] as { kind: unknown; items: Record<string, unknown>[] }[], deposits: new Map<string, Record<string, unknown>>(),
  };
  const denver = { denverEarningsThisPaycheckCents: 60_000, denverEarningsEarlierThisMonthCents: 0, alreadyTakenThisMonth: false, employeeCoveredByOtherEmployer: null, employerAlreadyPaidThisMonth: false };
  const deduction = { kind: "OTHER_POSTTAX", label: "Uniform", cents: 1000, lowers: [] };
  const content = frozenRun();
  const w = world({
    handlers: {
      payroll_calc_inputs: () => calcInputs({
        approved: db.approved, written: db.stubs.length > 0, employer: { ...EMPLOYER, denverOptEnabled: true }, denver_opt_frequency: "MONTHLY",
        staff: [calcStaff(STAFF_A, { reimbursementCents: 2500, regularDeductions: [deduction], denverOpt: denver }), calcStaff(STAFF_B, { denverOpt: { ...denver, denverEarningsThisPaycheckCents: 0 } })],
      }, content),
      payroll_stubs_write: (a) => {
        if (!db.approved) throw conflict("Approve this payroll before writing paystubs");
        db.stubs = a.p_stubs as Paystub[];
        db.liabilities = a.p_liabilities as Liability[];
        return { run_id: a.p_run, stubs: db.stubs.length, sha256: "b".repeat(64) };
      },
      payroll_stubs_read: () => db.stubs.map((s) => ({ run_id: s.runId, content: s })),
      payroll_payment_inputs: () => ({
        ...setup, approved: db.approved, written: db.stubs.length > 0, payment_started: db.files.length > 0, sending_again: false, stubs: db.stubs, approval: db.approval,
        taxDeposits: [{ depositId: PLAN, agency: "IRS_941", taxPeriodEnd: "2027-06-30", dueDate: "2027-06-15", effectiveDate: "2027-06-14", method: "AGENCY_SITE", liabilities: db.liabilities.filter((l) => l.agency === "IRS_941") }],
      }),
      payroll_sensitive_fetch: () => rows,
      payroll_payments_read: () => paymentsRead(),
      payroll_file_record: (a) => {
        const items = a.p_items as { payeeId: string; payeeKind: string; amountCents: number }[];
        if (!db.approval || a.p_batch_hash !== db.approval.batchHash) throw conflict("These are not the payments that were approved. Refresh, check them and approve again");
        for (const s of db.stubs) {
          const paid = [...db.files.flatMap((f) => f.items as typeof items), ...items].filter((i) => i.payeeId === s.staffId);
          if (sum(paid.map((i) => i.amountCents)) > s.netCents) throw conflict("These payments are more than this payroll owes someone. Nothing was recorded");
        }
        db.files.push({ kind: a.p_kind, items: a.p_items as Record<string, unknown>[] });
        return { id: a.p_id, sha256: a.p_sha256 };
      },
      payroll_accounting_inputs: (a) => ({
        stubs: a.p_run ? db.stubs : [], deposit: a.p_deposit ? db.deposits.get(a.p_deposit as string) : null, mapping: { version: "1", accounts: suggestedMapping().accounts }, version: 1,
        staffInfo: [[STAFF_A, "TECHNICIANS"], [STAFF_B, "VETERINARIANS"]].map(([staffId, staffGroup]) => ({ staffId, staffGroup, workersCompClass: null, retirementPlanType: null })),
      }),
    },
  });
  const ask = async (make: (deps: typeof w.deps) => (r: Request) => Promise<Response>, body: unknown) => {
    const answer = await send(make(w.deps), post(body));
    assert.equal(answer.status, 200, answer.text);
    return answer.json;
  };
  return { db, w, ask };
}

test("a regular run: calculate, preview, approve, bank file, journal", async () => {
  const { db, w, ask } = await clinic();

  // Look first: nothing is stored. Then approve and calculate.
  const looked = await ask(createCalculateHandler, { runId: RUN, mode: "PREVIEW" });
  assert.equal(db.stubs.length, 0);
  db.approved = true;
  const calculated: CalculateStoredResponse = await ask(createCalculateHandler, { runId: RUN, mode: "CALCULATE" });
  assert.deepEqual(calculated.totals, looked.totals);
  assert.equal((await ask(createCalculateHandler, { runId: RUN, mode: "CALCULATE" })).alreadyStored, true);

  // Overtime: 6 hours at $30, half of that again, and half of $100/46 an hour for the promised bonus.
  const [a] = db.stubs;
  const cents = (kind: string) => sum(a.earnings.filter((e) => e.kind === kind).map((e) => e.cents));
  assert.deepEqual([cents("OVERTIME_BASE"), cents("OVERTIME_PREMIUM_FLSA"), cents("BONUS")], [18_000, 9_000 + 652, 20_000]);
  assert.equal(a.earnings.find((e) => e.kind === "REGULAR")!.rateCents, 3000);
  assert.deepEqual(a.deductions.map((d) => d.cents), [1000]);
  assert.ok(a.employeeTaxes.find((t) => t.code === "DEN_OPT_EE")!.cents > 0);
  const nets = sum(db.stubs.map((s) => s.netCents));
  const taxes = sum(db.stubs.flatMap((s) => [...s.employeeTaxes, ...s.employerTaxes].map((t) => t.cents)));
  assert.equal(sum(db.liabilities.map((l) => l.cents)), taxes);
  assert.ok(db.liabilities.some((l) => l.agency === "DENVER_OPT"));

  // The preview gives the hash and total; approving exactly those lets the file be made.
  const preview: PaymentsPreviewResponse = await ask(createFilesHandler, { kind: "PAYMENTS_PREVIEW", runId: RUN });
  assert.deepEqual([preview.approval, preview.totals.netPayCents, preview.problems.filter((p) => p.blocking)], ["NONE", nets, []]);
  const early = await send(createFilesHandler(w.deps), post({ kind: "BANK_FILE", runId: RUN, batchHash: preview.batchHash }));
  assert.equal(early.json.code, "PAYMENTS_NOT_APPROVED");
  assert.equal(w.db.count("payroll_sensitive_fetch"), 0);
  db.approval = { batchHash: preview.batchHash, totalCents: preview.totalCents }; // payroll_payments_approve

  const bank: BankFileResponse = await ask(createFilesHandler, { kind: "BANK_FILE", runId: RUN, batchHash: preview.batchHash });
  const parsed = parseNachaFile(new Uint8Array(Buffer.from(bank.file.base64, "base64")));
  assert.deepEqual([parsed.ok, parsed.errors], [true, []]);
  const entries = parsed.file.batches.flatMap((b) => b.entries);
  assert.deepEqual(entries.map((e) => [e.accountLast4.slice(-4), e.amountCents]).sort(), [[ACCOUNT_A.slice(-4), db.stubs[0].netCents], [ACCOUNT_B.slice(-4), db.stubs[1].netCents]]);
  assert.equal(parsed.file.control!.creditCents, nets);
  assert.equal(bank.summary.totalCreditCents, nets);
  assert.equal(sum(db.files[0].items.map((i) => i.amountCents as number)), nets);
  const twice = await send(createFilesHandler(w.deps), post({ kind: "BANK_FILE", runId: RUN, batchHash: preview.batchHash }));
  assert.equal(twice.status, 409, "nobody is paid twice");
  assert.equal((await ask(createFilesHandler, { kind: "PAYMENTS_PREVIEW", runId: RUN })).paymentStarted, true);

  // The tax payment on the agency's site is what the liabilities say.
  const irs = db.liabilities.find((l) => l.agency === "IRS_941")!;
  const site = await ask(createFilesHandler, { kind: "AGENCY_INSTRUCTIONS", runId: RUN, batchHash: preview.batchHash });
  assert.deepEqual(site.instructions.map((i: { amountCents: number }) => i.amountCents), [irs.cents]);
  assert.equal(preview.totalCents, nets + irs.cents);

  // The books: balanced, and net pay is what went to the bank.
  const journal: AccountingFilesResponse = await ask(createAccountingHandler, { runId: RUN });
  assert.equal(journal.debitCents, journal.creditCents);
  assert.equal(sum(journal.lines.map((l) => l.debitCents)), sum(journal.lines.map((l) => l.creditCents)));
  assert.equal(journal.lines.find((l) => l.account === "Net Pay Clearing")!.creditCents, nets);
  assert.equal(journal.debitCents, sum(db.stubs.map((s) => s.grossCents + s.reimbursementCents)) + sum(db.stubs.flatMap((s) => s.employerTaxes.map((t) => t.cents))));
  assert.match(journal.files[0].text, new RegExp((nets / 100).toFixed(2).replace(".", "\\.")));
  db.deposits.set(DEPOSIT, {
    depositId: DEPOSIT, agency: "IRS_941", period: "2027-05", periodStart: "2027-05-01", periodEnd: "2027-05-31", dueDate: "2027-06-15", settlementDate: "2027-06-14", method: "AGENCY_SITE",
    lines: irs.lines.filter((l) => l.cents !== 0), cents: irs.cents, confirmationNumber: "synthetic-1",
  });
  const paid: AccountingFilesResponse = await ask(createAccountingHandler, { depositId: DEPOSIT });
  assert.deepEqual([paid.debitCents, paid.creditCents], [irs.cents, irs.cents]);
  assert.ok(w.db.calls.filter((c) => "p_actor" in c.args).every((c) => c.args.p_actor === MANAGER));
});

test("a contractor run: calculate, preview, approve, bank file and check, journal", async () => {
  const { inputs: setup } = await paymentInputs();
  const account = { accountId: ACCOUNT_ID_C, last4: ACCOUNT_C.slice(-4), fingerprint: await fingerprintOf(ACCOUNT_C) };
  const second = "00000000-0000-4000-8000-00000000000d";
  const bill = (paymentId: string, over: Partial<ContractorPayment> & { displayName: string }) => ({
    paymentId, contractorId: CONTRACTOR, paidOn: PAYDAY, grossCents: 80_000, reportableCents: 80_000, backupWithholdingCents: 0, netCents: 80_000, method: "ACH", account, ...over,
  });
  // One by bank deposit. One by check, with 24% held back because no taxpayer number was given.
  const contractors = [
    bill("bill-1", { displayName: "Synthetic Contractor" }),
    bill("bill-2", { displayName: "Synthetic Helper", contractorId: second, grossCents: 50_000, reportableCents: 50_000, reportedOrWithheldLastYear: true, backupWithholdingCents: 12_000, netCents: 38_000, method: "CHECK", account: null }),
  ];
  const content = regularContent({ kind: "US_CONTRACTOR", lines: [], rows: [], request: { contractors, form1099NecThresholdCents: 210_000 }, estimated_gross_cents: null });
  const contractor_totals = [CONTRACTOR, second].map((contractorId) => ({ contractorId, year: 2027, backupWithholding: contractorId === second, paidCents: 0, pendingCents: 0 }));
  const db = { approved: false, written: false, liabilities: [] as Liability[], approval: null as { batchHash: string; totalCents: number } | null };
  const rows = await storedBank(CONTRACTOR, ACCOUNT_C, { accountId: ACCOUNT_ID_C });
  const w = world({
    handlers: {
      payroll_calc_inputs: () => calcInputs({ approved: db.approved, written: db.written, staff: [], employer: null, contractor_totals }, content),
      payroll_stubs_write: (a) => {
        if (!db.approved) throw conflict("Approve this payroll before writing paystubs");
        assert.deepEqual(a.p_stubs, []);
        db.written = true;
        db.liabilities = a.p_liabilities as Liability[];
        return { run_id: a.p_run, stubs: 0, sha256: "b".repeat(64) };
      },
      payroll_payment_inputs: () => ({
        ...setup, kind: "US_CONTRACTOR", approved: db.approved, written: db.written, stubs: [], staff: [], taxDeposits: [], contractorPayments: contractors, contractor_totals, form1099NecThresholdCents: 210_000, approval: db.approval, history: [],
        accounts: [{ ...account, ownerId: CONTRACTOR, ownerName: "Synthetic Contractor", accountType: "CHECKING", holder: "CONSUMER", confirmedAt: "2027-01-05T00:00:00Z", holdUntil: "2027-01-08T07:00:00Z" }],
        reviews: [CONTRACTOR, second].map((payeeId) => ({ payeeId, code: "NEW_PAYEE", reviewedBy: MANAGER })), checks: [{ payeeId: second, checkNumber: "1003", addressLines: ["2 Example St"] }],
      }),
      payroll_sensitive_fetch: () => rows,
      payroll_payments_read: () => paymentsRead(),
      payroll_file_record: (a) => ({ id: a.p_id, sha256: a.p_sha256 }),
      payroll_accounting_inputs: () => ({ stubs: [], deposit: null, mapping: { version: "1", accounts: suggestedMapping().accounts }, version: 1, staffInfo: [] }),
    },
  });
  const ask = async (make: (deps: typeof w.deps) => (r: Request) => Promise<Response>, body: unknown) => {
    const answer = await send(make(w.deps), post(body));
    assert.equal(answer.status, 200, answer.text);
    return answer.json;
  };

  await ask(createCalculateHandler, { runId: RUN, mode: "PREVIEW" });
  db.approved = true;
  const calculated: CalculateStoredResponse = await ask(createCalculateHandler, { runId: RUN, mode: "CALCULATE" });
  assert.deepEqual([calculated.people, calculated.owed], [[], [{ agency: "IRS_945", cents: 12_000 }]]);

  const preview: PaymentsPreviewResponse = await ask(createFilesHandler, { kind: "PAYMENTS_PREVIEW", runId: RUN });
  assert.deepEqual([preview.ready, preview.totalCents], [true, 118_000]);
  db.approval = { batchHash: preview.batchHash, totalCents: preview.totalCents };
  const bank: BankFileResponse = await ask(createFilesHandler, { kind: "BANK_FILE", runId: RUN, batchHash: preview.batchHash });
  assert.equal(bank.summary.totalCreditCents, 80_000);
  const { checks }: ChecksResponse = await ask(createFilesHandler, { kind: "CHECKS", runId: RUN, batchHash: preview.batchHash });
  assert.deepEqual(checks.map((c) => [c.payeeName, c.checkNumber, c.amountCents, c.amountWords]), [["Synthetic Helper", "1003", 38_000, "Three hundred eighty and 00/100 dollars"]]);

  const journal: AccountingFilesResponse = await ask(createAccountingHandler, { runId: RUN });
  assert.deepEqual([journal.debitCents, journal.creditCents, journal.notes], [130_000, 130_000, []]);
  assert.deepEqual(journal.lines.map((l) => l.creditCents), [0, db.liabilities[0].cents, bank.summary.totalCreditCents, checks[0].amountCents], "each bank line is one line at the bank");
});

test("an underpaid correction: plan, freeze, approve, pay only the difference, journal", async () => {
  const { inputs: setup } = await paymentInputs();
  const rows = await bankRows();
  let approval: { batchHash: string; totalCents: number } | null = null;
  const c = await twoRuns(AFTER, {
    // As payroll_payment_inputs does for a correction: one amount per person, the sum of what changed.
    payroll_payment_inputs: (a) => {
      const run = c.state.runs.get(a.p_run as string)!;
      const nets = new Map<string, Paystub[]>();
      for (const s of run.stubs) nets.set(s.staffId, [...(nets.get(s.staffId) ?? []), s]);
      return {
        ...setup, runId: a.p_run, kind: run.kind, payday: run.content.payday, approved: run.approved, written: run.stubs.length > 0, stubs: run.stubs, taxDeposits: [], approval,
        staffCorrections: run.kind !== "FIX_MISTAKE" ? [] : [...nets].map(([staffId, stubs]) => ({
          correctionId: `${a.p_run}:${staffId}`, staffId, amountCents: sum(stubs.map((s) => s.netCents)), effectiveDate: run.content.payday, sourceIds: stubs.map((s) => s.stubId), memo: "Correction to earlier pay",
        })),
      };
    },
    payroll_sensitive_fetch: (a) => rows.filter((r) => (a.p_staff as string[]).includes(r.staff_id)),
    payroll_file_record: (a) => ({ id: a.p_id, sha256: a.p_sha256 }),
    payroll_accounting_inputs: (a) => ({
      stubs: c.state.runs.get(a.p_run as string)!.stubs, deposit: null, mapping: { version: "1", accounts: suggestedMapping().accounts }, version: 1,
      staffInfo: [{ staffId: STAFF_A, staffGroup: "TECHNICIANS", workersCompClass: null, retirementPlanType: null }],
    }),
  });
  const files = createFilesHandler(c.deps);
  const ok = async (work: ReturnType<typeof send>) => {
    const answer = await work;
    assert.equal(answer.status, 200, answer.text);
    return answer.json;
  };
  const was = c.state.runs.get(RUN)!.stubs.find((s) => s.staffId === STAFF_A)!;

  // Paid for 70 hours; it should have been 80.
  const plan: PlanCorrectionResponse = await ok(c.ask({
    mode: "PLAN_CORRECTION", mistake: "UNDERPAID", runId: RUN, correctionRunId: FIX, reason: "Ten hours were left out", people: [{ staffId: STAFF_A, earnings: [{ kind: "REGULAR", hours: 80, cents: 240_000, rateCents: 3000 }] }],
  }));
  assert.equal(plan.ok, true, JSON.stringify(plan.blocks));
  c.freeze(plan.correctionRunId, plan.freeze!.kind, plan.freeze!.data);
  assert.equal((await c.ask({ runId: FIX, mode: "CALCULATE" })).json.code, "NOT_APPROVED");
  c.state.runs.get(FIX)!.approved = true;
  const stored: CalculateStoredResponse = await ok(c.ask({ runId: FIX, mode: "CALCULATE" }));
  const difference = plan.payToStaff[0].cents;
  assert.deepEqual([stored.totals.grossCents, stored.totals.netCents], [240_000 - was.grossCents, difference]);
  assert.deepEqual(stored.owed.map((o) => [o.agency, o.cents]).sort(), plan.taxChange.map((t) => [t.agency, t.cents]).sort());

  const preview: PaymentsPreviewResponse = await ok(send(files, post({ kind: "PAYMENTS_PREVIEW", runId: FIX })));
  assert.deepEqual(preview.payments.map((p) => [p.payeeId, p.amountCents, p.effectiveDate]), [[STAFF_A, difference, "2027-06-04"]]);
  assert.deepEqual(preview.problems.filter((p) => p.blocking), []);
  approval = { batchHash: preview.batchHash, totalCents: preview.totalCents };
  const bank: BankFileResponse = await ok(send(files, post({ kind: "BANK_FILE", runId: FIX, batchHash: preview.batchHash })));
  assert.equal(bank.summary.totalCreditCents, difference);

  const journal: AccountingFilesResponse = await ok(send(createAccountingHandler(c.deps), post({ runId: FIX })));
  assert.deepEqual([journal.debitCents, journal.date], [journal.creditCents, "2027-06-04"]);
  assert.equal(journal.lines.find((l) => l.account === "Net Pay Clearing")!.creditCents, difference);
});
