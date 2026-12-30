import { pageName } from "@/hub/components/layout/nav-items";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hub/contexts/auth-context";
import { urgentReviewMark } from "./InboundReviewState";

/** Messages from people we could not match to a family, waiting for staff. */
export function UnknownSendersLink() {
  const { session } = useAuth();
  const count = useQuery({
    queryKey: ["unknown-senders", session?.user.id],
    enabled: !!session,
    refetchInterval: 30_000,
    queryFn: async () => {
      const waiting = () => supabase
        .from("communication_inbound")
        .select("id", { count: "exact", head: true })
        .is("message_id", null);
      const [all, urgent] = await Promise.all([waiting(), waiting().like("review_reason", `%${urgentReviewMark}%`)]);
      if (all.error) throw all.error;
      if (urgent.error) throw urgent.error;
      if (all.count === null || urgent.count === null) throw new Error("Unknown sender count unavailable");
      return { all: all.count, urgent: urgent.count };
    },
  });
  return (
    <Link
      to="/hub/inbox/review"
      className={`inline-flex min-h-11 items-center text-sm underline md:min-h-0 ${count.data?.urgent ? "font-semibold text-destructive" : count.data?.all ? "font-semibold text-foreground" : "text-primary"}`}
    >
      {pageName("/hub/inbox/review")}{count.isError ? " (count unavailable)" : count.data ? ` (${count.data.all}${count.data.urgent ? `, ${count.data.urgent} urgent` : ""})` : ""}
    </Link>
  );
}
