/**
 * The one place that words what happened to a message. Every list, thread and
 * reminder panel reads these, so a wording change here reaches all of them.
 * "Accepted" only means the provider took it. It must never read as delivered.
 */
const deliveryLabels = {
  scheduled: "Scheduled",
  pending: "Queued",
  queued: "Queued",
  claimed: "Sending",
  processing: "Sending",
  accepted: "Sent, delivery not confirmed yet",
  delivered: "Delivered",
  failed: "Not delivered",
  uncertain: "Not sure this was delivered",
  blocked: "Blocked, not sent",
  suppressed: "Blocked, not sent",
  cancelled: "Cancelled",
} as const;

export type DeliveryState = keyof typeof deliveryLabels;

export const deliveryStatusUnavailable = "Delivery status unavailable";

export function isDeliveryState(state: string): state is DeliveryState {
  return Object.prototype.hasOwnProperty.call(deliveryLabels, state);
}

export function deliveryLabel(state: string | null | undefined): string {
  return state && isDeliveryState(state) ? deliveryLabels[state] : deliveryStatusUnavailable;
}

const stopReasons: Record<string, string> = {
  recipient_suppressed: "Not sent. This client asked not to be contacted this way, or has not agreed to it.",
  reminder_source_or_recipient_ineligible: "Not sent. When this reminder came due, the visit or the client's contact choices had changed.",
  invoice_reminder_source_ineligible: "Not sent. The invoice or the client's contact choices had changed.",
  invoice_reminder_superseded: "Not sent. A newer invoice reminder replaced it.",
};
/** Words for a message the hub itself held back. Null when a provider really was asked to send it. */
export const stoppedBeforeSending = (lastError: string | null | undefined): string | null => (lastError && stopReasons[lastError]) || null;

/** What staff should do next, for the states that need a person. */
export function deliveryAdvice(state: string, channel: "SMS" | "EMAIL"): string | null {
  if (state === "failed") return `Check the ${channel === "EMAIL" ? "email address" : "phone number"}, then send again.`;
  if (state === "uncertain") return "Check with the client before sending it again.";
  return null;
}

/** Confirmation after the server records a message. Queued is not sent. */
export function queuedToast(state: string, channel: "SMS" | "EMAIL"): string {
  const kind = channel === "EMAIL" ? "Email" : "Text";
  return state === "pending" ? `${kind} queued` : `${kind}: ${deliveryLabel(state)}`;
}
