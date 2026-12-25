import type { SelectedConversationAttachment } from "./attachment-selection";

export type DraftChannel = "SMS" | "EMAIL" | "NOTE";

/** Unsent text and who it is for. Null channel means staff have not chosen one yet. */
export interface MessageDraft {
  channel: DraftChannel | null;
  subject: string;
  content: string;
  attachments: SelectedConversationAttachment[];
  /** New message only: the family it is addressed to. */
  household: { id: string; name: string } | null;
}

export const emptyDraft: MessageDraft = {
  channel: null,
  subject: "",
  content: "",
  attachments: [],
  household: null,
};

// Memory only. Client messages must never be written to browser storage, so a
// page reload or sign-out drops them.
const drafts = new Map<string, MessageDraft>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** One draft per staff member and conversation, so text cannot cross either. */
export const draftKey = (userId: string, scope: string) => `${userId}:${scope}`;

export function hasDraftText(draft: MessageDraft): boolean {
  return !!draft.content.trim() || !!draft.subject.trim() || draft.attachments.length > 0;
}

export function readDraft(key: string): MessageDraft {
  return drafts.get(key) ?? emptyDraft;
}

export function updateDraft(key: string, change: Partial<MessageDraft>): void {
  drafts.set(key, { ...readDraft(key), ...change });
  changed();
}

export function clearDraft(key: string): void {
  if (drafts.delete(key)) changed();
}

/**
 * Empties a draft once it was sent, unless staff have typed something else since.
 * The channel stays as chosen: after a private note, the next line must not
 * quietly become a message to the client.
 */
export function clearSentDraft(key: string, sent: Pick<MessageDraft, "content" | "subject">): void {
  const draft = drafts.get(key);
  if (!draft || draft.content !== sent.content || draft.subject !== sent.subject) return;
  updateDraft(key, { subject: "", content: "", attachments: [] });
}

/** True while any message has been typed but not sent. */
export function hasUnsentDrafts(): boolean {
  return [...drafts.values()].some(hasDraftText);
}

/** Forget a channel choice nobody typed into, so the next visit starts fresh. */
export function dropEmptyDraft(key: string): void {
  if (!hasDraftText(readDraft(key))) clearDraft(key);
}

/** Keep only the signed-in person's drafts; with nobody signed in, keep none. */
export function clearOtherDrafts(userId: string | null): void {
  const others = [...drafts.keys()].filter((key) => !userId || !key.startsWith(draftKey(userId, "")));
  for (const key of others) drafts.delete(key);
  if (others.length) changed();
}

export function subscribeToDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
