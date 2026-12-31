// Builds the provider-neutral PaymentBatch from approved stubs, correction
// amounts owed to staff, reissued paychecks, contractor payments,
// international transfers and tax deposits. Pure: same input, same batch,
// same hash.
//
// A paycheck with net pay below zero is never paid from here and never turned
// into a collection: it is refused, and the person approving is sent to the
// correction path ("Fix a payroll mistake"), which works out what is owed and
// hands back plain amounts (`staffCorrections`) when money is due to staff.
//
// International transfers are kept in their own list on the batch
// (`internationalTransfers`), never in `items`. The domestic direct deposit file is
// built from `items` alone, so a transfer abroad cannot enter it.

import type {
  Agency,
  BankAccountRef,
  Cents,
  ContractorPayment,
  InternationalTransfer,
  IsoDate,
  Liability,
  Paystub,
  TaxCode,
  TaxPaymentMethod,
} from "../contract.ts";
import { AGENCY_OF } from "../contract.ts";
import type {
  InternationalTransferItem,
  PaymentBatch,
  PaymentBatchTotals,
  PaymentItem,
  PaymentMethod,
  PaymentProblem,
  PaymentPurpose,
  PaymentStatus,
} from "./types.ts";
import { formatCents, isCents, isIsoDate, sha256Hex } from "./util.ts";

export type SplitRule =
  | { kind: "FIXED"; cents: Cents }
  | { kind: "PERCENT"; basisPoints: number }
  | { kind: "REMAINDER" };

export interface NetPayDestination {
  account: BankAccountRef;
  rule: SplitRule;
}

export interface StaffPayee {
  staffId: string;
  displayName: string;
  /** ACH needs at least one destination with exactly one REMAINDER rule. CHECK needs none. */
  method: "ACH" | "CHECK";
  destinations: NetPayDestination[];
}

/**
 * The contract's contractor payment plus the name to show. `netCents` is what
 * is sent; `backupWithholdingCents` stays with the clinic until it is
 * deposited with the IRS (agency IRS_945) as its own tax deposit.
 */
export interface ContractorPaymentInput extends ContractorPayment {
  displayName: string;
}

/**
 * Money owed to a staff member because of a correction (for example an
 * underpaid paycheck). The amount comes from the correction path already
 * figured; nothing is recalculated here. It is paid the way the person is
 * normally paid: by check, or to the one account that takes the rest of
 * their pay (never split, so a small amount does not vanish into a fixed
 * split).
 */
export interface StaffCorrectionInput {
  /** The caller's id for this correction payment. */
  correctionId: string;
  staffId: string;
  /** Always more than zero. Money owed back by staff is never part of a payment batch. */
  amountCents: Cents;
  effectiveDate: IsoDate;
  /** The paychecks or correction records this amount comes from. */
  sourceIds: string[];
  memo: string;
}

/**
 * A paycheck sent again because the first payment went to the wrong place.
 * Exactly the original take-home amount; taxes and wages do not change.
 */
export interface ReissueInput {
  staffId: string;
  /** The paycheck being paid again, from this run. Do not also pass its stub, or it would be paid twice. */
  stubId: string;
  amountCents: Cents;
  method: "ACH" | "CHECK";
  /** The corrected destination for ACH. Null for a check. */
  account: BankAccountRef | null;
  effectiveDate: IsoDate;
  /**
   * Last part of the idempotency key, so the new payment cannot collide with
   * the original. Must start with "<stubId>:reissue-".
   */
  keyPart: string;
  memo: string;
}

export interface TaxDepositInput {
  /** The caller's id for this deposit (one agency, one deposit period). */
  depositId: string;
  agency: Agency;
  taxPeriodEnd: IsoDate;
  dueDate: IsoDate;
  /** The date the money should reach the agency. */
  effectiveDate: IsoDate;
  method: TaxPaymentMethod;
  /** Everything this deposit covers. The amount is the sum; nothing is rounded or re-derived. */
  liabilities: Liability[];
}

export interface BuildPaymentBatchInput {
  runId: string;
  stubs: Paystub[];
  staff: StaffPayee[];
  contractorPayments: ContractorPaymentInput[];
  taxDeposits: TaxDepositInput[];
  /** Correction amounts owed to staff. Leave out when there are none. */
  staffCorrections?: StaffCorrectionInput[];
  /** Paychecks to send again to a corrected destination. Leave out when there are none. */
  reissues?: ReissueInput[];
  /** Payments abroad, as instructions for a person. Never part of the bank file. Leave out when there are none. */
  internationalTransfers?: InternationalTransfer[];
}

export type BuildPaymentBatchResult =
  | { ok: true; batch: PaymentBatch; notes: string[] }
  | { ok: false; problems: PaymentProblem[] };

export const AGENCY_NAMES: Record<Agency, string> = {
  IRS_941: "IRS (Form 941 taxes)",
  IRS_940: "IRS (Form 940 unemployment tax)",
  IRS_945: "IRS (Form 945 backup withholding)",
  CO_DOR: "Colorado Department of Revenue (wage withholding)",
  CO_UI: "Colorado unemployment insurance",
  CO_FAMLI: "Colorado FAMLI",
  DENVER_OPT: "City and County of Denver (occupational privilege tax)",
};

/** `p1-` plus 40 hex characters: short, fixed length, and safe for bank duplicate guards. */
export function idempotencyKey(runId: string, purpose: PaymentPurpose, payeeId: string, part: string): string {
  const canonical = JSON.stringify(["payment-v1", runId, purpose, payeeId, part]);
  return `p1-${sha256Hex(canonical).slice(0, 40)}`;
}

function invalid(message: string, key: string | null = null): PaymentProblem {
  return { code: "INVALID_INPUT", blocking: true, idempotencyKey: key, message };
}

/** Splits net pay across destinations. Fixed amounts first, then percentages of the whole, then the remainder. */
export function splitNetPay(netCents: Cents, destinations: NetPayDestination[]): { accountId: string; cents: Cents }[] {
  let remaining = netCents;
  const amounts = new Map<string, Cents>();
  for (const d of destinations) {
    if (d.rule.kind !== "FIXED") continue;
    const take = Math.min(d.rule.cents, remaining);
    amounts.set(d.account.accountId, take);
    remaining -= take;
  }
  for (const d of destinations) {
    if (d.rule.kind !== "PERCENT") continue;
    const take = Math.min(Math.floor((netCents * d.rule.basisPoints) / 10000), remaining);
    amounts.set(d.account.accountId, take);
    remaining -= take;
  }
  for (const d of destinations) {
    if (d.rule.kind === "REMAINDER") amounts.set(d.account.accountId, remaining);
  }
  return destinations.map((d) => ({ accountId: d.account.accountId, cents: amounts.get(d.account.accountId) ?? 0 }));
}

function validateDestinations(staff: StaffPayee): string | null {
  if (staff.method === "CHECK") return null;
  const d = staff.destinations;
  if (d.length === 0) return `${staff.displayName} has no bank account on file.`;
  if (d.filter((x) => x.rule.kind === "REMAINDER").length !== 1) {
    return `${staff.displayName}: exactly one account must take the rest of the pay.`;
  }
  if (d.some((x) => !x.account)) return `${staff.displayName}: an account is missing its reference.`;
  if (new Set(d.map((x) => x.account.accountId)).size !== d.length) {
    return `${staff.displayName}: the same account is listed twice.`;
  }
  for (const x of d) {
    if (!x.account.accountId || !x.account.fingerprint) return `${staff.displayName}: an account is missing its reference.`;
    if (x.rule.kind === "FIXED" && (!isCents(x.rule.cents) || x.rule.cents <= 0)) {
      return `${staff.displayName}: a fixed split amount must be more than zero.`;
    }
    if (x.rule.kind === "PERCENT" && (!Number.isInteger(x.rule.basisPoints) || x.rule.basisPoints <= 0 || x.rule.basisPoints >= 10000)) {
      return `${staff.displayName}: a percentage split must be between 0% and 100%.`;
    }
  }
  return null;
}

function totalsOf(items: PaymentItem[], transfers: InternationalTransferItem[]): PaymentBatchTotals {
  const sum = (p: PaymentPurpose) => items.filter((i) => i.purpose === p).reduce((a, i) => a + i.amountCents, 0);
  const netPayCents = sum("NET_PAY");
  const contractorCents = sum("CONTRACTOR");
  const taxCents = sum("TAX");
  return {
    itemCount: items.length,
    totalCents: netPayCents + contractorCents + taxCents,
    netPayCents,
    contractorCents,
    taxCents,
    internationalTransferCount: transfers.length,
  };
}

/**
 * The approval hash. It covers every field that decides who is paid, how much,
 * how, where and when. Status is left out, so tracking progress does not void an
 * approval; any other edit does.
 */
export function hashPaymentBatch(batch: Pick<PaymentBatch, "runId" | "items"> & { internationalTransfers?: InternationalTransferItem[] }): string {
  const rows = [...batch.items]
    .sort((a, b) => (a.idempotencyKey < b.idempotencyKey ? -1 : a.idempotencyKey > b.idempotencyKey ? 1 : 0))
    .map((i) => [
      i.idempotencyKey,
      i.runId,
      i.purpose,
      i.payeeKind,
      i.payeeId,
      i.payeeName,
      i.method,
      i.accountId,
      i.accountLast4,
      i.accountFingerprint,
      i.amountCents,
      i.effectiveDate,
      i.sourceIds,
      i.memo,
      i.tax && [i.tax.agency, i.tax.depositId, i.tax.taxPeriodEnd, i.tax.dueDate, i.tax.lines.map((l) => [l.code, l.cents])],
    ]);
  // International transfers are part of the approval too. A batch with none
  // hashes exactly as before.
  const transfers = [...(batch.internationalTransfers ?? [])]
    .sort((a, b) => (a.idempotencyKey < b.idempotencyKey ? -1 : a.idempotencyKey > b.idempotencyKey ? 1 : 0))
    .map((t) => [t.idempotencyKey, t.runId, t.paymentId, t.contractorId, t.payeeName, t.amountMinorUnits, t.currency, t.feePayer, t.service, t.sendOn, t.memo]);
  const parts: unknown[] = ["payment-batch-v1", batch.runId, rows];
  if (transfers.length > 0) parts.push(transfers);
  return sha256Hex(JSON.stringify(parts));
}

/** Returns a copy with one item's status changed. The hash stays the same. */
export function withStatus(batch: PaymentBatch, key: string, status: PaymentStatus): PaymentBatch {
  if (!batch.items.some((i) => i.idempotencyKey === key)) throw new Error("No payment in this batch has that key.");
  return { ...batch, items: batch.items.map((i) => (i.idempotencyKey === key ? { ...i, status } : i)) };
}

export function buildPaymentBatch(input: BuildPaymentBatchInput): BuildPaymentBatchResult {
  const problems: PaymentProblem[] = [];
  const notes: string[] = [];
  const items: PaymentItem[] = [];
  if (!input.runId) problems.push(invalid("The pay run has no id."));

  // No check or deposit goes out without a name, whatever kind of payment it is.
  if (input.staff.some((s) => !s.displayName.trim())) problems.push(invalid("Someone on this payroll has no name on their staff account. An administrator needs to add it before anyone here can be paid."));
  const staffById = new Map(input.staff.map((s) => [s.staffId, s]));
  const base = { runId: input.runId, status: "PENDING" as PaymentStatus, tax: null };

  for (const stub of input.stubs) {
    if (stub.runId !== input.runId) {
      problems.push(invalid(`A pay stub belongs to a different pay run (${stub.stubId}).`));
      continue;
    }
    const staff = staffById.get(stub.staffId);
    if (!staff) {
      problems.push(invalid(`No payment details were supplied for a person on this run (stub ${stub.stubId}).`));
      continue;
    }
    if (!isCents(stub.netCents) || stub.netCents < 0) {
      problems.push(invalid(
        `${staff.displayName}: net pay is below zero, so this paycheck cannot be paid and nothing will be collected from here. ` +
          `Use "Fix a payroll mistake" to correct the paycheck; it works out what is owed either way.`,
      ));
      continue;
    }
    if (!isIsoDate(stub.payday)) {
      problems.push(invalid(`${staff.displayName}: the payday is not a valid date.`));
      continue;
    }
    if (stub.netCents === 0) {
      notes.push(`${staff.displayName}: net pay is $0.00, so there is nothing to send.`);
      continue;
    }
    const memo = `Pay for ${stub.periodStart} to ${stub.periodEnd}`;
    if (staff.method === "CHECK") {
      items.push({
        ...base,
        idempotencyKey: idempotencyKey(input.runId, "NET_PAY", staff.staffId, `${stub.stubId}:check`),
        purpose: "NET_PAY", payeeKind: "STAFF", payeeId: staff.staffId, payeeName: staff.displayName,
        method: "CHECK", accountId: null, accountLast4: null, accountFingerprint: null,
        amountCents: stub.netCents, effectiveDate: stub.payday, sourceIds: [stub.stubId], memo,
      });
      continue;
    }
    const bad = validateDestinations(staff);
    if (bad) {
      problems.push(invalid(bad));
      continue;
    }
    const parts = splitNetPay(stub.netCents, staff.destinations);
    for (const d of staff.destinations) {
      const cents = parts.find((p) => p.accountId === d.account.accountId)!.cents;
      if (cents === 0) continue;
      items.push({
        ...base,
        idempotencyKey: idempotencyKey(input.runId, "NET_PAY", staff.staffId, `${stub.stubId}:${d.account.accountId}`),
        purpose: "NET_PAY", payeeKind: "STAFF", payeeId: staff.staffId, payeeName: staff.displayName,
        method: "ACH", accountId: d.account.accountId, accountLast4: d.account.last4, accountFingerprint: d.account.fingerprint,
        amountCents: cents, effectiveDate: stub.payday, sourceIds: [stub.stubId], memo,
      });
    }
  }

  // Correction amounts owed to staff: plain amounts, paid the person's usual way.
  for (const c of input.staffCorrections ?? []) {
    const staff = staffById.get(c.staffId);
    if (!c.correctionId || !staff) {
      problems.push(invalid("A correction payment is missing its id, or no payment details were supplied for the person."));
      continue;
    }
    if (!isCents(c.amountCents) || c.amountCents <= 0) {
      problems.push(invalid(
        `${staff.displayName}: a correction payment must be more than zero. Money a person owes back is not collected from here; ` +
          `"Fix a payroll mistake" sets out how it is repaid.`,
      ));
      continue;
    }
    if (!isIsoDate(c.effectiveDate)) {
      problems.push(invalid(`${staff.displayName}: the correction payment date is not a valid date.`));
      continue;
    }
    if (!Array.isArray(c.sourceIds) || c.sourceIds.length === 0) {
      problems.push(invalid(`${staff.displayName}: the correction payment does not say which paycheck it corrects.`));
      continue;
    }
    const common = {
      ...base,
      idempotencyKey: idempotencyKey(input.runId, "NET_PAY", staff.staffId, `correction:${c.correctionId}`),
      purpose: "NET_PAY" as const, payeeKind: "STAFF" as const, payeeId: staff.staffId, payeeName: staff.displayName,
      amountCents: c.amountCents, effectiveDate: c.effectiveDate, sourceIds: [...c.sourceIds], memo: c.memo,
    };
    if (staff.method === "CHECK") {
      items.push({ ...common, method: "CHECK", accountId: null, accountLast4: null, accountFingerprint: null });
      continue;
    }
    const bad = validateDestinations(staff);
    if (bad) {
      problems.push(invalid(bad));
      continue;
    }
    const main = staff.destinations.find((d) => d.rule.kind === "REMAINDER")!.account;
    items.push({ ...common, method: "ACH", accountId: main.accountId, accountLast4: main.last4, accountFingerprint: main.fingerprint });
  }

  // Reissues: the same take-home amount again, to the corrected destination.
  const stubsById = new Map(input.stubs.map((s) => [s.stubId, s]));
  for (const r of input.reissues ?? []) {
    const staff = staffById.get(r.staffId);
    if (!staff) {
      problems.push(invalid("No payment details were supplied for a person whose pay is being sent again."));
      continue;
    }
    const original = stubsById.get(r.stubId);
    if (original && (original.staffId !== r.staffId || original.runId !== input.runId)) {
      problems.push(invalid(`${staff.displayName}: the paycheck to send again belongs to someone else or to another run.`));
      continue;
    }
    if (original) {
      problems.push(invalid(`${staff.displayName}: the same paycheck is on this batch as a first payment and as a reissue. Send one or the other.`));
      continue;
    }
    if (!r.stubId || typeof r.keyPart !== "string" || !r.keyPart.startsWith(`${r.stubId}:reissue-`)) {
      problems.push(invalid(`${staff.displayName}: the reissue is missing its paycheck or its reissue number.`));
      continue;
    }
    if (!isCents(r.amountCents) || r.amountCents <= 0) {
      problems.push(invalid(`${staff.displayName}: the amount to send again must be more than zero.`));
      continue;
    }
    if (!isIsoDate(r.effectiveDate)) {
      problems.push(invalid(`${staff.displayName}: the reissue date is not a valid date.`));
      continue;
    }
    const ach = r.method === "ACH";
    if (r.method !== "ACH" && r.method !== "CHECK") {
      problems.push(invalid(`${staff.displayName}: a reissue is sent by bank deposit or by check.`));
      continue;
    }
    if (ach && (!r.account || !r.account.accountId || !r.account.fingerprint)) {
      problems.push(invalid(`${staff.displayName} has no bank account picked for the new payment.`));
      continue;
    }
    items.push({
      ...base,
      idempotencyKey: idempotencyKey(input.runId, "NET_PAY", staff.staffId, r.keyPart),
      purpose: "NET_PAY", payeeKind: "STAFF", payeeId: staff.staffId, payeeName: staff.displayName,
      method: r.method,
      accountId: ach ? r.account!.accountId : null,
      accountLast4: ach ? r.account!.last4 : null,
      accountFingerprint: ach ? r.account!.fingerprint : null,
      amountCents: r.amountCents, effectiveDate: r.effectiveDate, sourceIds: [r.stubId], memo: r.memo,
    });
  }

  for (const c of input.contractorPayments) {
    if (!c.paymentId || !c.contractorId) {
      problems.push(invalid("A contractor payment is missing its id."));
      continue;
    }
    if (c.method === "INTERNATIONAL_TRANSFER") {
      problems.push(invalid(
        `${c.displayName}: a payment abroad cannot go in a domestic direct deposit file or be paid by check from here. Give it as an international transfer instead.`,
      ));
      continue;
    }
    if (c.method !== "ACH" && c.method !== "CHECK") {
      problems.push(invalid(`${c.displayName}: a payment made by card or payment app has already been paid elsewhere. Leave it out of this batch.`));
      continue;
    }
    if (![c.grossCents, c.reportableCents, c.backupWithholdingCents, c.netCents].every(isCents)
      || c.grossCents <= 0 || c.reportableCents < 0 || c.reportableCents > c.grossCents
      || c.backupWithholdingCents < 0 || c.backupWithholdingCents > c.grossCents) {
      problems.push(invalid(`${c.displayName}: the contractor payment must be more than zero, with backup withholding no larger than the payment.`));
      continue;
    }
    if (c.netCents !== c.grossCents - c.backupWithholdingCents) {
      problems.push(invalid(`${c.displayName}: the amount to send is not the payment less backup withholding.`));
      continue;
    }
    if (!isIsoDate(c.paidOn)) {
      problems.push(invalid(`${c.displayName}: the payment date is not a valid date.`));
      continue;
    }
    const ach = c.method === "ACH";
    if (ach && (!c.account || !c.account.accountId || !c.account.fingerprint)) {
      problems.push(invalid(`${c.displayName} has no bank account on file.`));
      continue;
    }
    if (c.backupWithholdingCents > 0) {
      notes.push(
        `${c.displayName}: ${formatCents(c.backupWithholdingCents)} of backup withholding was held back from ${formatCents(c.grossCents)}. ` +
          `It is owed to the IRS (Form 945) as its own tax deposit.`,
      );
    }
    if (c.netCents === 0) {
      notes.push(`${c.displayName}: nothing is left to send after backup withholding.`);
      continue;
    }
    items.push({
      ...base,
      idempotencyKey: idempotencyKey(input.runId, "CONTRACTOR", c.contractorId, c.paymentId),
      purpose: "CONTRACTOR", payeeKind: "CONTRACTOR", payeeId: c.contractorId, payeeName: c.displayName,
      method: c.method as PaymentMethod,
      accountId: ach ? c.account!.accountId : null,
      accountLast4: ach ? c.account!.last4 : null,
      accountFingerprint: ach ? c.account!.fingerprint : null,
      amountCents: c.netCents, effectiveDate: c.paidOn, sourceIds: [c.paymentId], memo: c.memo,
    });
  }

  // International transfers: instructions for a person, kept out of `items`.
  const transfers: InternationalTransferItem[] = [];
  for (const t of input.internationalTransfers ?? []) {
    if (!t.paymentId || !t.contractorId) {
      problems.push(invalid("An international transfer is missing its id."));
      continue;
    }
    if (!Number.isSafeInteger(t.amountMinorUnits) || t.amountMinorUnits <= 0) {
      problems.push(invalid(`${t.payeeName}: the transfer amount must be more than zero.`));
      continue;
    }
    if (typeof t.currency !== "string" || !/^[A-Z]{3}$/.test(t.currency)) {
      problems.push(invalid(`${t.payeeName}: the currency must be a three-letter code such as USD.`));
      continue;
    }
    if (!t.service) {
      problems.push(invalid(`${t.payeeName}: no international transfer service is set up. A domestic direct deposit file cannot pay someone abroad.`));
      continue;
    }
    if (!isIsoDate(t.sendOn)) {
      problems.push(invalid(`${t.payeeName}: the send date is not a valid date.`));
      continue;
    }
    transfers.push({
      ...t,
      idempotencyKey: idempotencyKey(input.runId, "CONTRACTOR", t.contractorId, `international:${t.paymentId}`),
      runId: input.runId,
      status: "PENDING",
    });
  }

  for (const t of input.taxDeposits) {
    const name = AGENCY_NAMES[t.agency];
    if (!name || !t.depositId) {
      problems.push(invalid("A tax deposit is missing its agency or id."));
      continue;
    }
    if (!isIsoDate(t.taxPeriodEnd) || !isIsoDate(t.dueDate) || !isIsoDate(t.effectiveDate)) {
      problems.push(invalid(`${name}: a date on this deposit is not valid.`));
      continue;
    }
    if (t.effectiveDate > t.dueDate) {
      problems.push(invalid(`${name}: the payment date is after the due date (${t.dueDate}).`));
      continue;
    }
    const byCode = new Map<TaxCode, Cents>();
    let total = 0;
    let bad = false;
    for (const l of t.liabilities) {
      const lineSum = l.lines.reduce((a, x) => a + x.cents, 0);
      if (l.agency !== t.agency || !isCents(l.cents) || l.cents < 0 || lineSum !== l.cents || l.lines.some((x) => AGENCY_OF[x.code] !== t.agency || !isCents(x.cents) || x.cents < 0)) {
        bad = true;
        break;
      }
      total += l.cents;
      for (const x of l.lines) byCode.set(x.code, (byCode.get(x.code) ?? 0) + x.cents);
    }
    if (bad) {
      problems.push(invalid(`${name}: the amounts owed do not add up or belong to another agency.`));
      continue;
    }
    if (total === 0) {
      notes.push(`${name}: nothing is owed for this deposit, so there is nothing to send.`);
      continue;
    }
    items.push({
      ...base,
      idempotencyKey: idempotencyKey(input.runId, "TAX", t.agency, t.depositId),
      purpose: "TAX", payeeKind: "AGENCY", payeeId: t.agency, payeeName: name,
      method: t.method, accountId: null, accountLast4: null, accountFingerprint: null,
      amountCents: total, effectiveDate: t.effectiveDate,
      sourceIds: [...new Set(t.liabilities.map((l) => l.runId))].sort(),
      memo: `Tax deposit for period ending ${t.taxPeriodEnd}`,
      tax: {
        agency: t.agency, depositId: t.depositId, taxPeriodEnd: t.taxPeriodEnd, dueDate: t.dueDate,
        lines: [...byCode.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([code, cents]) => ({ code, cents })),
      },
    });
  }

  const seen = new Set<string>();
  for (const i of items) {
    if (seen.has(i.idempotencyKey)) {
      problems.push({ code: "DUPLICATE_KEY", blocking: true, idempotencyKey: i.idempotencyKey, message: `${i.payeeName} appears twice for the same payment (${formatCents(i.amountCents)}).` });
    }
    seen.add(i.idempotencyKey);
  }
  for (const t of transfers) {
    if (seen.has(t.idempotencyKey)) {
      problems.push({ code: "DUPLICATE_KEY", blocking: true, idempotencyKey: t.idempotencyKey, message: `${t.payeeName} appears twice for the same international transfer.` });
    }
    seen.add(t.idempotencyKey);
  }

  if (problems.length > 0) return { ok: false, problems };
  const batch = { runId: input.runId, items, internationalTransfers: transfers, totals: totalsOf(items, transfers) };
  return { ok: true, batch: { ...batch, hash: hashPaymentBatch(batch) }, notes };
}
