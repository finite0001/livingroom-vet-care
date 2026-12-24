import { smsBlockedReason, type SmsConsentStatus } from "./sms-consent-status.ts";
import type { DraftChannel } from "./message-drafts.ts";

/**
 * The one rule for which channels a screen may offer. The server decides consent
 * (current_sms_consent) and checks it again on sending; this only reads the answer.
 */
export interface ContactDetails {
  phone: string | null | undefined;
  email: string | null | undefined;
  consent: SmsConsentStatus | null | undefined;
  /** False until both the contact details and the consent answer have loaded. */
  loaded: boolean;
}

export interface ChannelAccess {
  /** Where the message goes, or null when there is nothing on file. */
  to: string | null;
  allowed: boolean;
  /** Lower-case phrase, once we know it is not allowed: "client replied STOP on Sep 30, 2026". */
  reason: string | null;
}

export interface ContactChannels {
  loaded: boolean;
  SMS: ChannelAccess;
  EMAIL: ChannelAccess;
}

const digits = (value: string | null | undefined) => value?.replace(/\D/g, "") ?? "";

export function contactChannels({ phone, email, consent, loaded }: ContactDetails): ContactChannels {
  // Consent belongs to one number. An answer about an older number counts for nothing.
  const current = consent && phone && digits(consent.phone_number) === digits(phone) ? consent : null;
  const smsAllowed = loaded && current?.can_message === true;
  const smsReason = smsAllowed || !loaded
    ? null
    : !phone
      ? "no phone number on file"
      : (current && smsBlockedReason(current)) || "no SMS consent on record for this number";
  return {
    loaded,
    SMS: { to: phone || null, allowed: smsAllowed, reason: smsReason },
    EMAIL: { to: email || null, allowed: !!email, reason: email || !loaded ? null : "no email address on file" },
  };
}

/** First way to actually reach the client. A private note only when there is none. */
export function defaultChannel(channels: ContactChannels, preferred: "SMS" | "EMAIL"): DraftChannel {
  // Until consent has loaded, a text may still turn out to be fine.
  const sms = !!channels.SMS.to && !channels.SMS.reason;
  if (preferred === "EMAIL" && channels.EMAIL.allowed) return "EMAIL";
  if (sms) return "SMS";
  return channels.EMAIL.allowed ? "EMAIL" : "NOTE";
}
