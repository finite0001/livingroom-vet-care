import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { call } from "@/hub/features/workforce/leave-api";
import { money, shortDay } from "./model";
import { waitingLink, waitingSchema } from "./waiting";

/** Shown to whoever can act as the second person. Nothing to do, or no answer, shows nothing. */
// The staff list is still passed by the People page; every item now has one page, so it is not read.
export function WaitingForYou(_props: { staff?: { id: string }[] }) {
  const user = useAuth().session?.user.id;
  const query = useQuery({
    queryKey: ["workforce", "payroll-waiting", user],
    queryFn: async () => waitingSchema.parse(await call("payroll_waiting_for_me")),
    enabled: Boolean(user),
    retry: false,
  });
  if (!query.data?.length) return null;
  return (
    <section aria-label="Waiting for you" className="space-y-1 rounded-xl border border-warning bg-card p-4">
      <h2 className="font-display text-lg">Waiting for you</h2>
      <ul className="divide-y text-sm">
        {query.data.map((item) => {
          const { to, title } = waitingLink(item);
          const about = [item.name, item.payday && `payday ${shortDay(item.payday)}`, item.total_cents != null && money(item.total_cents), item.asked_by && `from ${item.asked_by}`];
          return (
            <li key={`${item.kind}-${item.id}`}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <Button asChild variant="outline">
                  <Link to={to}>{title}</Link>
                </Button>
                <span className="text-muted-foreground">{about.filter(Boolean).join(" · ")}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
