import type { QueryClient } from "@tanstack/react-query";

/** The threads themselves. A save waits for these, so staff see its result. */
const threads = ["messages", "conversation", "conversations", "unread-count"];

/** Everything else that shows messages, counts or delivery. Refreshed behind the scenes. */
const elsewhere = [
  "client-messages",
  "communication-outbox",
  "daily-communications",
  "unknown-senders",
  "patient-360",
  "household-360",
  "timeline-360",
  "today",
];

/** Call after any note, send, read or filing, so no screen keeps an old copy. */
export async function refreshMessages(client: QueryClient) {
  const refresh = (names: string[]) =>
    Promise.all(names.map((name) => client.invalidateQueries({ queryKey: [name] })));
  void refresh(elsewhere);
  await refresh(threads);
}
