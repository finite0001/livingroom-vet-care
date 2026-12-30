// Emails the daily audit summary to someone outside the clinic's database.
// It goes straight to the mail service, like dispatch-outbound-deliveries: the
// message queue is for clients, and needs a conversation and a staff sender.
//
// PAYROLL_AUDIT_ANCHOR_EMAIL is the one address it goes to. The rest is what the
// other mail uses already: APP_ENV, OUTBOUND_DELIVERY_MODE (and, in test mode,
// OUTBOUND_TEST_EMAILS), RESEND_API_KEY, RESEND_FROM, AGENTMAIL_INBOX_ADDRESS.

import type { DeliveryPolicyEnvironment, EmailReplyToEnvironment } from "../../delivery-policy.ts";
import { authorizeDelivery, DeliveryPolicyError, requireEmailConfiguration } from "../../delivery-policy.ts";
import type { AuditAnchorResponse } from "./api-types.ts";
import { Refusal } from "./http.ts";

export interface AnchorMailEnvironment extends DeliveryPolicyEnvironment, EmailReplyToEnvironment {
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
  PAYROLL_AUDIT_ANCHOR_EMAIL?: string;
}
type Anchor = AuditAnchorResponse["anchor"];
/** Checks the settings first and refuses if one is missing. What it gives back sends one summary. */
export type AnchorMail = () => (anchor: Anchor) => Promise<void>;

export const mailNotSetUp = () => new Refusal(503, "ANCHOR_EMAIL_NOT_SET_UP", "The daily summary cannot be emailed yet. Set PAYROLL_AUDIT_ANCHOR_EMAIL and turn on email sending.");
const notSent = () => new Refusal(502, "ANCHOR_EMAIL_FAILED", "The daily summary could not be emailed. Run the job for that day again.");

export function anchorMail(env: AnchorMailEnvironment, transport: typeof fetch = fetch): AnchorMail {
  return () => {
    let to: string;
    let config: ReturnType<typeof requireEmailConfiguration>;
    try {
      to = authorizeDelivery(env, "EMAIL", env.PAYROLL_AUDIT_ANCHOR_EMAIL).recipient;
      config = requireEmailConfiguration(env);
    } catch (error) {
      if (error instanceof DeliveryPolicyError) throw mailNotSetUp();
      throw error;
    }
    return async ({ date, subject, body }) => {
      let ok = false;
      try {
        const response = await transport("https://api.resend.com/emails", {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(20_000), // the scheduler waits 30
          // The same day again within 24 hours is dropped by the mail service.
          headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `payroll-audit-anchor/${date}` },
          body: JSON.stringify({ from: config.from, reply_to: config.replyTo, to: [to], subject, text: body }),
        });
        ok = response.ok;
        await response.body?.cancel();
      } catch { /* the cause can hold the address or the key */ }
      if (!ok) throw notSent();
    };
  };
}
