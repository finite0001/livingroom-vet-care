import { useRef, useState } from "react";
import { refreshStaffFacts } from "@/hub/lib/refresh-staff";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hub/contexts/auth-context";
import { breakCommand, readShiftBreaks } from "./time-rules-api";

/** The signed-in person's breaks for their current or most recent shift. */
export function useShiftBreaks() {
  const { session } = useAuth();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["workforce", "shift-breaks", session?.user.id],
    queryFn: readShiftBreaks,
    enabled: Boolean(session?.user.id),
    refetchInterval: 60000,
  });
  const [pending, setPending] = useState(false);
  // Keep the same request ID until it succeeds, so a retry cannot record two breaks.
  const request = useRef<{ key: string; id: string } | null>(null);
  async function send(action: string, data: unknown, id?: string) {
    const key = JSON.stringify([action, data]);
    if (request.current?.key !== key)
      request.current = { key, id: crypto.randomUUID() };
    setPending(true);
    try {
      await breakCommand(action, data, id ?? request.current.id);
      request.current = null;
    } finally {
      setPending(false);
      await refreshStaffFacts(client);
    }
  }
  const openMeal = query.data?.breaks.find(
    (b) => b.kind === "MEAL" && !b.ends_at,
  );
  return { query, pending, send, openMeal };
}
