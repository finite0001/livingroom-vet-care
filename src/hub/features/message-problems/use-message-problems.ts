import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { markMessageHandled, readHandledMessages, readMessageProblems, type HandledCursor, type HandledMark } from "./api";

/** Everything about message problems sits under this key, so one refresh updates every count and list. */
export const messageProblemsKey = (actor: string | undefined) => ["message-problems", actor] as const;

/** Shared by Home, Operations and the list they link to, so the three always agree. */
export function useMessageProblems(actor: string | undefined) {
  return useQuery({
    queryKey: messageProblemsKey(actor),
    enabled: !!actor,
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: 1,
    queryFn: () => readMessageProblems(actor!),
  });
}

export function useHandledMessages(actor: string) {
  return useInfiniteQuery({
    queryKey: [...messageProblemsKey(actor), "handled"],
    enabled: !!actor,
    retry: 1,
    initialPageParam: null as HandledCursor | null,
    queryFn: ({ pageParam }) => readHandledMessages(actor, pageParam),
    getNextPageParam: (page) => {
      const last = page.items.at(-1);
      return page.has_more && last ? { at: last.handled_at, id: last.id } : undefined;
    },
  });
}

export function useMarkHandled(actor: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (mark: HandledMark) => markMessageHandled(actor, mark),
    onSuccess: () => toast.success("Marked handled"),
    // Refused marks refresh too: the message may have changed, or someone else was first.
    onSettled: () => cache.invalidateQueries({ queryKey: messageProblemsKey(actor) }),
  });
}
