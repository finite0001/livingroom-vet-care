import { pageName } from "@/hub/components/layout/nav-items";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hub/contexts/auth-context";

/** Messages from people we could not match to a family, waiting for staff. */
export function UnknownSendersLink() {
  const { session } = useAuth();
  const count = useQuery({
    queryKey: ["unknown-senders", session?.user.id],
    enabled: !!session,
    refetchInterval: 30_000,
    queryFn: async () => {
      const { count, error } = await supabase
        .from("communication_inbound")
        .select("id", { count: "exact", head: true })
        .is("message_id", null);
      if (error) throw error;
      if (count === null) throw new Error("Unknown sender count unavailable");
      return count;
    },
  });
  return (
    <Link
      to="/hub/inbox/review"
      className={`inline-flex min-h-11 items-center text-sm underline md:min-h-0 ${count.data ? "font-semibold text-foreground" : "text-primary"}`}
    >
      {pageName("/hub/inbox/review")}{count.isError ? " (count unavailable)" : count.data !== undefined ? ` (${count.data})` : ""}
    </Link>
  );
}
