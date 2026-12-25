import { useQuery } from "@tanstack/react-query";
import { readMessageProblems } from "./api";

/** Shared by Home, Operations and the list they link to, so the three always agree. */
export function useMessageProblems(actor: string | undefined) {
  return useQuery({
    queryKey: ["message-problems", actor],
    enabled: !!actor,
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: 1,
    queryFn: () => readMessageProblems(),
  });
}
