import { outcomeUnknown } from "../../lib/plain-error.ts";

interface NoteStore {
  insert: (id: string, content: string) => Promise<{ error: unknown }>;
  read: (id: string) => Promise<{ data: { content: string } | null; error: unknown }>;
}
export type NoteOutcome = "saved" | "unconfirmed" | "refused" | "earlier-saved";

// Ids only. The same draft keeps one id until the server confirms it, so a retry
// cannot add the note twice.
const waiting = new Map<string, string>();

/** `draftKey` is the staff member and conversation, as message drafts use. */
export async function savePrivateNote(draftKey: string, content: string, store: NoteStore): Promise<NoteOutcome> {
  const id = waiting.get(draftKey) ?? crypto.randomUUID();
  waiting.set(draftKey, id);
  const { error } = await store.insert(id, content);
  if (!error) { waiting.delete(draftKey); return "saved"; }
  if ((error as { code?: unknown }).code === "23505") {
    // The first attempt did get through.
    const saved = await store.read(id);
    if (saved.error || !saved.data) return "unconfirmed";
    waiting.delete(draftKey);
    return saved.data.content === content ? "saved" : "earlier-saved";
  }
  return outcomeUnknown(error) ? "unconfirmed" : "refused";
}

export const noteMessages: Record<Exclude<NoteOutcome, "saved">, string> = {
  unconfirmed: "We couldn't confirm that the note saved. Your text is kept. Press save again, it won't be added twice.",
  refused: "The private note was not saved. Your draft has been kept.",
  "earlier-saved": "An earlier version of this note was already saved. Check it above before you save this one too.",
};
