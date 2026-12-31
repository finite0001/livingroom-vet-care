// The backup withholding of a US contractor run, worked out again from the
// server's own yearly amount (runs/rules.ts) and the database's own totals.
// What the browser froze with the run is only compared with it. Checked when a
// run is previewed for approval, when it is calculated, and before its payments
// are approved or put in a file.

import type { ContractorPaymentInput } from "../payments/index.ts";
import { backupWithholdingOn, runRulesFor } from "../runs/index.ts";
import { formatCents } from "../payments/index.ts";
import type { RefusalItem } from "./http.ts";
import { explain, Refusal } from "./http.ts";

/** As frozen, with the answer about last year. Null: nobody was asked. */
export type StoredContractorPayment = ContractorPaymentInput & { reportedOrWithheldLastYear: boolean | null };

/** Where one contractor stands before this run, for the payday's year. No payment is in both amounts, and none paid by card or payment app is in either. */
export interface ContractorTotals {
  contractorId: string;
  year: number;
  /** No signed W-9, or something wrong with the taxpayer number: when the run was approved, or now while it is not. */
  backupWithholding: boolean;
  /** Sent. */
  paidCents: number;
  /** In other approved runs, not sent yet, that come before this one by payday and then by approval. */
  pendingCents: number;
}

export interface ContractorRunFacts {
  kind: string;
  approved: boolean;
  contractorPayments: StoredContractorPayment[];
  contractorTotals: ContractorTotals[];
  /** The yearly amount frozen with the run. */
  form1099NecThresholdCents: number | null;
}

/** Refuses a run whose yearly amount or withholding is not the server's own. */
export function checkWithholding(run: ContractorRunFacts, payday: string | null): void {
  if (run.kind !== "US_CONTRACTOR" || payday === null) return;
  const { form1099NecThresholdCents: threshold } = explain("CANNOT_CALCULATE", () => runRulesFor(payday)).contractors;
  const year = Number(payday.slice(0, 4));
  const problems: RefusalItem[] = [];
  const no = (code: string, message: string, about: string | null) => problems.push({ code, message, about });
  const byCard = (p: StoredContractorPayment) => p.method === "CARD_OR_PAYMENT_APP";
  const frozen = run.form1099NecThresholdCents;
  if (frozen === null ? !run.contractorPayments.every(byCard) : frozen !== threshold) no("YEARLY_AMOUNT", `The yearly Form 1099 amount saved with this payment is not the ${year} amount, ${formatCents(threshold)}.`, null);

  const before = new Map<string, number>();
  for (const p of run.contractorPayments) {
    const name = p.displayName;
    if (p.reportableCents > p.grossCents || p.grossCents - p.backupWithholdingCents !== p.netCents) no("AMOUNTS", `${name}: the amounts do not add up.`, p.contractorId);
    if (byCard(p)) {
      if (p.backupWithholdingCents !== 0) no("BACKUP_WITHHOLDING", `${name}: nothing is held back from a card or payment app payment.`, p.contractorId);
      continue;
    }
    const known = run.contractorTotals.find((t) => t.contractorId === p.contractorId && t.year === year);
    if (!known) {
      no("TOTALS_MISSING", `${name}: what they were paid in ${year} could not be read.`, p.contractorId);
      continue;
    }
    const earlier = before.get(p.contractorId) ?? known.paidCents + known.pendingCents;
    before.set(p.contractorId, earlier + p.reportableCents);
    const held = backupWithholdingOn(payday, { subject: known.backupWithholding, beforeCents: earlier, reportableCents: p.reportableCents, reportedOrWithheldLastYear: p.reportedOrWithheldLastYear });
    if (held.status === "LAST_YEAR_UNKNOWN") no("LAST_YEAR_UNKNOWN", `${name}: say whether they needed a Form 1099 for ${year - 1}, or had tax held back.`, p.contractorId);
    else if (held.cents !== p.backupWithholdingCents) no("BACKUP_WITHHOLDING", `${name}: ${formatCents(held.cents)} must be held back for the IRS, but this payment holds back ${formatCents(p.backupWithholdingCents)}.`, p.contractorId);
  }
  if (problems.length > 0) {
    throw new Refusal(409, "WITHHOLDING_DIFFERS", `The tax held back in this contractor payment is not right. ${run.approved ? "Cancel it and make it again." : "Make it again before approving it."}`, problems);
  }
}
