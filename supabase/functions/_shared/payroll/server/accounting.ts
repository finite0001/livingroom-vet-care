// payroll-accounting: the journal for one run or one tax deposit, as a
// QuickBooks import file and as a general-ledger file. Summaries only: no
// names, Social Security numbers or bank numbers are in a journal.

import type { JournalEntry } from "../accounting/index.ts";
import { ALL_STAFF_GROUP, entryForCanceledContractorPayments, entryForContractorRun, entryForDeposit, entryTotals, generalLedgerCsv, groupingFromStaff, journalForRun, qboJournalCsv, wagesRole } from "../accounting/index.ts";
import type { AccountingEntry, AccountingFilesResponse, AccountingResponse } from "./api-types.ts";
import type { AccountingInputs, CalcInputs } from "./db.ts";
import { canonicalJson, sha256Hex } from "../evidence/canonical.ts";
import type { PayrollDependencies } from "./http.ts";
import { createPayrollHandler, explain, onlyKeys, Refusal, requireId, requirePayManager } from "./http.ts";
import type { QboPoster } from "./qbo-poster.ts";
import { postEntry } from "./qbo-poster.ts";

export interface AccountingDependencies extends PayrollDependencies {
  /** Null: not built. Even when supplied, `qboPostingEnabled` must also be true. */
  qboPoster: QboPoster | null;
  qboPostingEnabled: boolean;
}

/** `run` is the frozen run, read only when it has no paychecks. `canceledFrom`: the contractor run it takes payments out of. */
function entryFor(inputs: AccountingInputs, source: { runId: string } | { depositId: string }, run: CalcInputs | null, canceledFrom: CalcInputs | null): { entry: JournalEntry; notes: string[] } {
  const mapping = inputs.mapping;
  if (!mapping) throw new Refusal(409, "ACCOUNTS_NOT_SET_UP", "Choose the accounts payroll posts to first.");
  const options = { version: inputs.version };
  if ("depositId" in source) {
    if (!inputs.deposit || inputs.deposit.depositId !== source.depositId) throw new Refusal(409, "DEPOSIT_NOT_FOUND", "That tax deposit was not found.");
    return { entry: entryForDeposit(inputs.deposit, mapping, options), notes: [] };
  }
  if (inputs.stubs.some((s) => s.runId !== source.runId)) throw new Refusal(409, "WRONG_RUN", "A different run came back. Refresh and try again.");
  // The database already refused a run that is not calculated.
  if (inputs.stubs.length === 0) {
    if (run && canceledFrom) {
      const { payday } = canceledFrom.content;
      const ids = run.canceledPayments.map((c) => c.paymentId);
      const [payments, internationalTransfers] = [canceledFrom.contractorPayments.filter((p) => ids.includes(p.paymentId)), canceledFrom.internationalTransfers.filter((t) => ids.includes(t.paymentId))];
      if (run.runId !== source.runId || canceledFrom.runId !== run.correctsRunId || payday === null || ids.some((id) => ![...payments, ...internationalTransfers].some((p) => p.paymentId === id))) throw new Refusal(409, "WRONG_RUN", "A different run came back. Refresh and try again.");
      return entryForCanceledContractorPayments({ runId: run.runId, payday, payments, internationalTransfers }, mapping, options);
    }
    if (!run || run.content.payday === null || (run.kind !== "US_CONTRACTOR" && run.kind !== "NON_US_CONTRACTOR")) throw new Refusal(409, "NO_PAYCHECKS", "This run has no paychecks to record.");
    if (run.runId !== source.runId) throw new Refusal(409, "WRONG_RUN", "A different run came back. Refresh and try again.");
    return entryForContractorRun({ runId: run.runId, payday: run.content.payday, payments: run.contractorPayments, internationalTransfers: run.internationalTransfers }, mapping, options);
  }
  const oneWagesAccount = wagesRole(ALL_STAFF_GROUP) in mapping.accounts && Object.keys(mapping.accounts).filter((role) => role.startsWith("WAGES:")).length === 1;
  // A correction can hold paystubs filed under more than one payday. It is one posting, on the last of them.
  const date = inputs.stubs.map((s) => s.payday).sort().at(-1)!;
  const stubs = inputs.stubs.some((s) => s.grossCents < 0) ? inputs.stubs.map((s) => ({ ...s, payday: date })) : inputs.stubs;
  return { entry: journalForRun(stubs, mapping, oneWagesAccount ? { mode: "NONE" } : groupingFromStaff(inputs.staffInfo), options), notes: [] };
}

export function createAccountingHandler(deps: AccountingDependencies) {
  return createPayrollHandler("payroll-accounting", deps, async ({ body, caller }): Promise<AccountingResponse> => {
    onlyKeys(body, ["runId", "depositId", "action"]);
    const action = body.action ?? "FILES";
    if (action !== "FILES" && action !== "POST_TO_QUICKBOOKS") throw new Refusal(400, "BAD_REQUEST", "Choose the files.");
    if ((body.runId === undefined) === (body.depositId === undefined)) throw new Refusal(400, "BAD_REQUEST", "Choose one pay run or one tax deposit.");
    const source = body.runId !== undefined ? { runId: requireId(body, "runId") } : { depositId: requireId(body, "depositId") };
    await requirePayManager(caller);
    if (action === "POST_TO_QUICKBOOKS" && (!deps.qboPostingEnabled || !deps.qboPoster)) throw new Refusal(503, "NOT_CONNECTED", "QuickBooks is not connected. Download the import file instead.");

    const inputs = await caller.gateway.accountingInputs(caller.actorId, source);
    const run = source.runId !== undefined && inputs.stubs.length === 0 ? await caller.gateway.calcInputs(caller.actorId, source.runId) : null;
    const canceledFrom = run && run.canceledPayments.length > 0 && run.correctsRunId !== null ? await caller.gateway.calcInputs(caller.actorId, run.correctsRunId) : null;
    const { entry, notes } = explain("CANNOT_EXPORT", () => entryFor(inputs, source, run, canceledFrom));
    const about: AccountingEntry = { docNumber: entry.docNumber, date: entry.date, version: entry.version, mappingVersion: Number(entry.mappingVersion), ...entryTotals(entry), entrySha256: await sha256Hex(canonicalJson(entry)) };
    if (action === "POST_TO_QUICKBOOKS") {
      const posted = await explain("CANNOT_EXPORT", () => postEntry(deps.qboPoster!, entry));
      return { ...about, posted };
    }
    return explain("CANNOT_EXPORT", (): AccountingFilesResponse => ({
      ...about, notes,
      lines: entry.lines.map((l) => ({ account: l.account.name, description: l.description, debitCents: l.debitCents, creditCents: l.creditCents })),
      files: [
        { name: `${entry.docNumber}-quickbooks.csv`, contentType: "text/csv", text: qboJournalCsv([entry]) },
        { name: `${entry.docNumber}-ledger.csv`, contentType: "text/csv", text: generalLedgerCsv([entry]) },
      ],
    }));
  });
}
