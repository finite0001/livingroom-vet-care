import { hubDeviceStorage } from "../lib/hub-storage.ts";

export interface AuthRequest {
  revision: number;
  userId: string | null;
  identityChanged: boolean;
  preserveAccess: boolean;
}

/**
 * What this browser currently knows about the signed-in person's access.
 * - confirmed: the last check passed.
 * - unconfirmed: the last check could not reach the server. Pages stay, saves wait.
 * - signed-out: the sign-in ran out. Pages stay hidden behind sign-in, nothing is sent.
 * The server still decides every request; this only stops the browser from sending.
 */
export type AccessState = "confirmed" | "unconfirmed" | "signed-out";

// Keep request ordering independent of React rendering: token refreshes may overlap
// each other, sign-out, or an account switch while their queries are in flight.
export function createAuthRequestState() {
  let revision = 0;
  let userId: string | null = null;
  let verified = false;
  const isCurrent = (request: AuthRequest) => request.revision === revision && request.userId === userId;
  const begin = (nextUserId: string | null): AuthRequest => {
    const identityChanged = userId !== nextUserId;
    if (identityChanged) verified = false;
    userId = nextUserId;
    return { revision: ++revision, userId, identityChanged, preserveAccess: Boolean(userId) && verified };
  };
  return {
    begin,
    refresh(expectedUserId: string): AuthRequest | null {
      return userId === expectedUserId ? begin(expectedUserId) : null;
    },
    isCurrent,
    resolve(request: AuthRequest, active: boolean) {
      if (!isCurrent(request)) return false;
      verified = active;
      return true;
    },
    /** The sign-in ran out. Returns whose page to keep, only if their access had been confirmed. */
    expire(): string | null {
      revision++;
      return verified ? userId : null;
    },
    invalidate() {
      revision++;
      verified = false;
    },
  };
}

/** True when a staff check got no answer, as opposed to an answer of "no". */
export function couldNotCheck(status: number | undefined): boolean {
  return !status || status === 408 || status === 429 || status >= 500;
}

/** Somebody signed in again: let the access check through while saves still wait. */
export function reopenChecks(): void {
  if (access === "signed-out") setAccessState("unconfirmed");
}

export const accessNotSentMessage = "Not sent. We can't confirm your access right now. Try again in a moment.";
export const signedOutNotSentMessage = "Not sent. You were signed out. Sign in again to save.";

let access: AccessState = "confirmed";
let waiting: (() => void)[] = [];
/** Set only by AuthProvider. */
export function setAccessState(next: AccessState): void {
  access = next;
  if (next === "signed-out") return;
  const release = waiting;
  waiting = [];
  for (const resume of release) resume();
}

/**
 * The Supabase client sends everything through here, so no screen can save
 * while access is unconfirmed. Refused requests never leave the browser.
 */
export async function staffFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, globalThis.location?.href);
  if (!url.pathname.startsWith("/auth/v1/")) {
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (access === "signed-out") {
      // Hold it until someone signs in, so background reloads do not replace the hidden
      // page with errors. It was built without a sign-in, so it is refused, never sent late.
      await new Promise<void>((resume) => waiting.push(resume));
      throw new Error(signedOutNotSentMessage);
    }
    if (access === "unconfirmed" && method !== "GET" && method !== "HEAD") throw new Error(accessNotSentMessage);
  }
  return fetch(input, init);
}

const signedOutAtKey = "lrv:signed-out-at";
type SignOutClock = Pick<Storage, "getItem" | "setItem">;
/** Tells this person's other tabs that the sign-out was deliberate, so they close too. */
export function noteDeliberateSignOut(storage?: SignOutClock, now = Date.now()): void {
  try { (storage ?? hubDeviceStorage).setItem(signedOutAtKey, String(now)); } catch { /* Other tabs then ask for sign-in instead. */ }
}
export function deliberatelySignedOutSince(time: number, storage?: SignOutClock): boolean {
  try { return Number((storage ?? hubDeviceStorage).getItem(signedOutAtKey) ?? 0) >= time; } catch { return false; }
}
