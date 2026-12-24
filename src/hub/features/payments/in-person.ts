import { z } from "zod";
import { formatCents, type PaymentState } from "./state.ts";

const uuid = z.string().uuid();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const amount = z.number().int().min(1).max(99999999);
const optional = z.string().trim().nullable();

export const inPersonIntentSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("record_invoice_payment"),
    args: z.object({
      p_request_id: uuid, p_invoice_id: uuid, p_client_id: uuid, p_source_hash: hash, p_method: z.string(),
      p_amount_cents: amount, p_received_on: day, p_reference: optional, p_note: optional,
    }).strict(),
  }).strict(),
  z.object({
    action: z.literal("record_invoice_in_person_refund"),
    args: z.object({
      p_request_id: uuid, p_invoice_id: uuid, p_client_id: uuid, p_source_hash: hash, p_payment_id: uuid,
      p_method: z.string(), p_amount_cents: amount, p_refunded_on: day, p_reference: optional, p_reason: z.string().trim().min(1),
    }).strict(),
  }).strict(),
  z.object({
    action: z.literal("undo_invoice_in_person_entry"),
    args: z.object({ p_request_id: uuid, p_entry_id: uuid, p_reason: z.string().trim().min(1) }).strict(),
  }).strict(),
]);
export type InPersonIntent = z.infer<typeof inPersonIntentSchema>;

/** Read back a request kept across a reload. It must belong to the open invoice. */
export function restoreInPersonIntent(raw: string, invoice: string, client: string): InPersonIntent {
  const intent = inPersonIntentSchema.parse(JSON.parse(raw));
  if (intent.action !== "undo_invoice_in_person_entry" &&
    (intent.args.p_invoice_id !== invoice || intent.args.p_client_id !== client))
    throw new Error("The saved payment request belongs to another invoice.");
  return intent;
}

/** True once the server's own history contains this exact request. */
export function inPersonIntentSaved(state: PaymentState, intent: InPersonIntent, actor: string): boolean {
  if (intent.action === "undo_invoice_in_person_entry")
    return state.in_person.some((entry) => entry.id === intent.args.p_entry_id && entry.undone?.id === intent.args.p_request_id);
  const entry = state.in_person.find((row) => row.id === intent.args.p_request_id);
  if (!entry) return false;
  if (entry.actor_id !== actor || entry.amount_cents !== String(intent.args.p_amount_cents) || entry.method !== intent.args.p_method)
    throw new Error("The saved payment does not match the original request.");
  return true;
}

export function inPersonSavedMessage(state: PaymentState, intent: InPersonIntent): string {
  const due = `Amount due is now ${formatCents(state.balance.outstanding_cents)}.`;
  if (intent.action === "undo_invoice_in_person_entry") return `Entry undone. ${due}`;
  const entry = state.in_person.find((row) => row.id === intent.args.p_request_id);
  const what = `${formatCents(String(intent.args.p_amount_cents))} ${(entry?.method_label ?? "").toLowerCase()}`.trim();
  return intent.action === "record_invoice_payment" ? `Recorded ${what} payment. ${due}` : `Recorded ${what} refund.`;
}
