import assert from "node:assert/strict";
import { test } from "node:test";
import { entryForContractorRun, entryTotals, PostingBlockedError, qboPurchaseRequest, reversalOf, suggestedMapping } from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import type { ContractorRun } from "../../supabase/functions/_shared/payroll/accounting/index.ts";

const mapping = suggestedMapping();
type Payment = ContractorRun["payments"][number];
const pay = (paymentId: string, over: Partial<Payment> = {}): Payment => ({ paymentId, contractorId: `for-${paymentId}`, grossCents: 1000, backupWithholdingCents: 0, netCents: 1000, method: "ACH", ...over });
const run = (payments: Payment[], internationalTransfers: ContractorRun["internationalTransfers"] = []): ContractorRun => ({ runId: "00000000-0000-4000-8000-0000000000f1", payday: "2027-05-14", payments, internationalTransfers });
const blocked = (r: ContractorRun, code: string) => assert.throws(() => entryForContractorRun(r, mapping), (e) => e instanceof PostingBlockedError && e.code === code);

test("one entry per contractor run, with a bank line for the file, each check and each transfer", () => {
  const input = run([pay("a"), pay("b", { grossCents: 500, backupWithholdingCents: 120, netCents: 380 }), pay("c", { method: "CHECK" }), pay("d", { method: "CHECK", grossCents: 70, netCents: 70 })],
    [{ paymentId: "t", contractorId: "abroad", amountMinorUnits: 900, currency: "USD" }]);
  const { entry, notes } = entryForContractorRun(input, mapping);
  assert.deepEqual(entry.lines.map((l) => [l.role, l.debitCents, l.creditCents]), [
    ["CONTRACTOR_EXPENSE", 3470, 0], ["TAX_LIABILITY:BACKUP_WH", 0, 120], ["BANK", 0, 1380], ["BANK", 0, 1000], ["BANK", 0, 70], ["BANK", 0, 900],
  ]);
  assert.deepEqual([entry.kind, entry.sourceType, notes.length], ["CONTRACTOR_RUN", "contractor_run", 1]);
  assert.deepEqual(entryForContractorRun(input, mapping).entry, entry, "the same every time");
  assert.deepEqual(entryTotals(reversalOf(entry)), entryTotals(entry));
  assert.match(entryForContractorRun(input, mapping, { version: 2 }).entry.docNumber, /-R1$/);
  assert.throws(() => qboPurchaseRequest(entry), PostingBlockedError, "it goes to QuickBooks as a journal entry");
});

test("a contractor run that cannot be recorded safely is blocked", () => {
  blocked(run([]), "NOT_A_BANK_PAYMENT");
  blocked(run([pay("a"), pay("a")]), "DUPLICATE_PAYMENT");
  blocked(run([pay("a", { netCents: 999 })]), "PAYMENT_DOES_NOT_ADD_UP");
  blocked(run([pay("a", { method: "CARD_OR_PAYMENT_APP", backupWithholdingCents: 10, netCents: 990 })]), "NOT_A_BANK_PAYMENT");
  blocked(run([], [{ paymentId: "t", contractorId: "abroad", amountMinorUnits: 900, currency: "EUR" }]), "NOT_IN_DOLLARS");
});
