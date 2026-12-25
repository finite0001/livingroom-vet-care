import { clearOtherDrafts } from "../features/communications/message-drafts.ts";
import { clearOtherTabWork } from "../lib/hub-storage.ts";

/** Kept under its original name for callers; the list of keys lives in hub-storage.ts. */
export { clearOtherTabWork as clearOtherInvoiceEmailIntents } from "../lib/hub-storage.ts";

/** The one place that forgets unsent work when the signed-in person changes. */
export function clearInvoiceEmailSession(actorId: string | null): void {
  clearOtherDrafts(actorId);
  try {
    clearOtherTabWork(window.sessionStorage, actorId);
  } catch {
    // Blocked browser storage must never prevent authentication or signout.
    // The composer requires writable session storage before creating an intent.
  }
}
