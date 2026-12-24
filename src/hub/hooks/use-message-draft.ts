import { useCallback, useSyncExternalStore } from "react";
import { useAuth } from "@/hub/contexts/auth-context";
import {
  draftKey,
  readDraft,
  subscribeToDrafts,
  updateDraft,
  type MessageDraft,
} from "@/hub/features/communications/message-drafts";

/** The signed-in person's unsent message for one conversation. Survives leaving the page. */
export function useMessageDraft(scope: string) {
  const { session } = useAuth();
  const key = draftKey(session?.user.id ?? "signed-out", scope);
  const draft = useSyncExternalStore(subscribeToDrafts, () => readDraft(key));
  const update = useCallback((change: Partial<MessageDraft>) => updateDraft(key, change), [key]);
  return { key, draft, update };
}
