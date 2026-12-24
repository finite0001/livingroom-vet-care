export interface ContactFields {
  name: string;
  email: string;
  phone: string | null;
  subject: string;
  message: string;
  sms_consent: boolean;
}
export interface ContactPointer {
  request_id: string;
  capability: string;
}
// A site key means the widget must produce a token. An intake URL alone is the
// owner-approved no-challenge mode (edge CONTACT_VERIFICATION=none); neither
// keeps the form unavailable.
export function contactVerification(
  endpoint: string,
  siteKey: string,
): "turnstile" | "none" | "unavailable" {
  return !endpoint ? "unavailable" : siteKey ? "turnstile" : "none";
}
export function newContactPointer(): ContactPointer {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return {
    request_id: crypto.randomUUID(),
    capability: [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(""),
  };
}
export function readContactPointer(
  storage: () => Pick<Storage, "getItem"> = () => window.sessionStorage,
): ContactPointer | null {
  try {
    const p = JSON.parse(storage().getItem("lrv-contact-request") ?? "null");
    return p &&
      typeof p.request_id === "string" &&
      /^[0-9a-f-]{36}$/.test(p.request_id) &&
      typeof p.capability === "string" &&
      /^[a-f0-9]{64}$/.test(p.capability)
      ? p
      : null;
  } catch {
    return null;
  }
}
export function saveContactPointer(pointer: ContactPointer): boolean {
  try {
    window.sessionStorage.setItem("lrv-contact-request", JSON.stringify(pointer));
    return true;
  } catch {
    return false;
  }
}
export function clearContactPointer(): void {
  try {
    window.sessionStorage.removeItem("lrv-contact-request");
  } catch {
    // A confirmed receipt stays confirmed even if local cleanup is blocked.
    // A later reload can safely recover the same already-received reference.
  }
}
export class ContactResponseError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Receipt is not confirmed. Check this request before retrying.");
    this.status = status;
  }
}
// The intake function answers 400, 403 and 429 only before it saves anything.
// Everything else (timeouts, dropped connections, 5xx) may hide a saved message.
export function submitDefinitelyNotSaved(error: unknown): boolean {
  return error instanceof ContactResponseError && [400, 403, 429].includes(error.status);
}
// Optional, but a number we are given must be one staff can use.
export function contactPhoneError(phone: string): string | null {
  if (!phone.trim()) return null;
  const digits = phone.replace(/\D/g, "");
  return digits.length === 10 || (digits.length === 11 && digits.startsWith("1"))
    ? null
    : "Enter a 10-digit phone number.";
}
export async function contactRequest(
  endpoint: string,
  pointer: ContactPointer,
  fields?: ContactFields,
  token?: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  if (!endpoint) throw new Error("The request form is not available yet.");
  const response = await fetcher(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...pointer,
      action: fields ? "submit" : "receipt",
      ...(fields ? { payload: fields, token } : {}),
    }),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new ContactResponseError(response.status);
  const value = await response.json();
  if (typeof value?.received !== "boolean")
    throw new Error("Receipt is not confirmed.");
  return value.received;
}
