import { hubTabStorage } from "./hub-storage.ts";

/**
 * Remembers the id of a save that was sent but not confirmed, so entering it again
 * after a reload uses the same id and the server cannot record it twice.
 * Only the id is kept. Never store what was typed.
 */
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const keyFor = (actorId: string, scope: string, kind: string) => `lrv:safe-retry:${actorId}:${scope}:${kind}`;

export function unconfirmedId(actorId: string, scope: string, kind: string): string | null {
  try {
    const id = hubTabStorage.getItem(keyFor(actorId, scope, kind));
    return id && uuid.test(id) ? id : null;
  } catch { return null; }
}
/** Call before sending. A browser that blocks storage still saves, without the extra protection. */
export function rememberId(actorId: string, scope: string, kind: string, id: string): void {
  if (!uuid.test(id)) return;
  try { hubTabStorage.setItem(keyFor(actorId, scope, kind), id); } catch { /* see above */ }
}
/** Call once the server has answered for this id. */
export function forgetId(actorId: string, scope: string, kind: string): void {
  try { hubTabStorage.removeItem(keyFor(actorId, scope, kind)); } catch { /* nothing was stored */ }
}

/** The server already holds a save with this id, but with different details. */
export function idAlreadySaved(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return ["23505", "23514", "PT409"].includes(String(code)) && /already used|identity cannot change/i.test(String(message));
}
export const earlierUnconfirmed = "An earlier save was not confirmed. Check the list below before you enter it again.";
export const earlierWasSaved = "Your earlier entry was already saved, so this one was not added. Check the list. If you still need another entry, submit again.";
