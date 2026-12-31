// Interface for a future direct bank connection. No implementation: today the
// only outputs are a file a person uploads and steps a person follows.

import type { IsoDate } from "../contract.ts";
import type { PaymentBatch, PaymentItem } from "./types.ts";

export type SenderPaymentState =
  | "QUEUED_FOR_APPROVAL"
  | "APPROVED"
  | "SENT"
  | "SETTLED"
  | "RETURNED"
  | "REJECTED"
  | "CANCELLED";

export interface SenderReceipt {
  idempotencyKey: string;
  /** The bank's own id for the payment or request. */
  providerId: string;
  state: SenderPaymentState;
}

export interface SenderStatus extends SenderReceipt {
  /** Bank return or rejection reason, in the bank's words. */
  reason: string | null;
  settledOn: IsoDate | null;
}

/**
 * A bank connection that moves money once a person has approved it.
 *
 * Rules for any implementation:
 * - A person approves every payment. `queueForApproval` never moves money.
 * - `send` must refuse unless `approvedBatchHash` equals `batch.hash`.
 * - Pass each item's `idempotencyKey` to the bank as its duplicate guard.
 * - Bank secrets stay in edge functions; never return or log account numbers.
 *
 * What the two candidate banks would need (from the December 2026 review;
 * confirm against each bank's current documents before building):
 *
 * Bank A (online business bank with a payments API, free ACH):
 * - One request per payee; there is no batch call.
 * - Safest path is its "request to send" call: the payment waits in the bank's
 *   own approval queue, and the approver must be a different bank user from the
 *   one who made the API token. Status must be polled; no approval webhook.
 * - Its direct-send call skips the bank's approval rules, needs a fixed IP
 *   address (edge functions have none, so a proxy is needed), and needs an
 *   idempotency key. Use only with tight limits.
 * - No addenda field was found, so it cannot carry tax payments (CCD+ TXP).
 *   Unused API tokens expire after about 45 days. Ask the bank in writing
 *   whether payroll by API is allowed and how consumer payments are labelled.
 *
 * Bank B (bank API platform with ACH addenda, per-item fees):
 * - ACH transfers accept addenda, so tax payments with TXP are possible.
 * - Transfers can be created as "requires approval" and then approved or
 *   cancelled by API. An API key can approve its own transfers, so the approval
 *   key must stay out of the app or approval must be enforced in the app.
 * - Same-day is the default. Whether a small clinic is accepted, and the
 *   monthly fee, were not confirmed.
 */
export interface PaymentSender {
  /** Places payments where the approver can see them. Moves no money. */
  queueForApproval(batch: PaymentBatch): Promise<SenderReceipt[]>;
  /** Sends approved payments. Must be safe to call twice with the same batch. */
  send(batch: PaymentBatch, approvedBatchHash: string): Promise<SenderReceipt[]>;
  status(item: PaymentItem, providerId: string): Promise<SenderStatus>;
  /** Cancels a payment that has not left the bank yet. */
  cancel(item: PaymentItem, providerId: string): Promise<{ cancelled: boolean; reason: string }>;
}
