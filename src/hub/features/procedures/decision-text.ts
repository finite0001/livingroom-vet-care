import { z } from "zod";

export interface DecisionTextTarget {
  family: "authorization" | "estimate";
  grantId: string;
  petId: string;
  clientId: string;
  recipientName: string;
}

const uuid = z.string().guid();
const instant = z.string().datetime({ offset: true });
const phone = z.string().regex(/^\+[1-9][0-9]{7,14}$/);
const receipt = z.object({
  id: uuid, outbox_id: uuid, state: z.enum(["pending", "claimed", "accepted", "delivered", "failed", "uncertain"]),
  queued_at: instant, updated_at: instant, recipient: phone, attempted: z.boolean(),
}).strict();
export const textQueuedSchema = z.object({id: uuid, outbox_id: uuid}).strict();
const reviewSchema = z.object({
  actor_id: uuid, family: z.enum(["authorization", "estimate"]), grant_id: uuid, client_id: uuid, pet_id: uuid,
  expires_at: instant, recipient_label: z.string().min(1), body_template: z.string().min(1).max(1600),
  phone: phone.nullable(), block_reason: z.enum(["no_phone", "shared_phone", "suppressed", "consent_missing", "consent_withdrawn"]).nullable(),
  latest: receipt.nullable(), review_hash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

export interface DecisionTextReview extends z.infer<typeof reviewSchema> {}

export const textStates = {
  pending: "Queued",
  claimed: "Sending",
  accepted: "Accepted by provider, delivery unconfirmed",
  delivered: "Delivered",
  failed: "Failed",
  uncertain: "Delivery uncertain",
};

export function parseTextReview(value: unknown, actorId: string, target: DecisionTextTarget): DecisionTextReview {
  const r = reviewSchema.parse(value);
  if (r.actor_id !== actorId || r.grant_id !== target.grantId || r.family !== target.family ||
    r.pet_id !== target.petId || r.client_id !== target.clientId || r.recipient_label !== target.recipientName ||
    !r.body_template.endsWith("{{" + target.family + "_link}}") || (!r.phone && !r.block_reason)) {
    throw new Error("This message does not match the selected recipient.");
  }
  return r;
}

export function mayQueueText(review: DecisionTextReview, now = Date.now()) {
  const last = review.latest;
  return Boolean(review.phone && !review.block_reason && Date.parse(review.expires_at) > now &&
    (!last || last.state === "delivered" || (last.state === "failed" && !last.attempted)));
}
