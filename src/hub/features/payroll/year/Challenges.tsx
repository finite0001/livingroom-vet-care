import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { niceDate } from "../due/dates";
import { waitingLink } from "../waiting";
import type { useLawFacts } from "./api";
import type { YearView } from "./model";

/** A reported change stays open until a second pay manager has looked at it. Signing waits for it. */
export function Challenges({ view, law }: { view: YearView; law: ReturnType<typeof useLawFacts> }) {
  const open = law.data?.challenges ?? [];
  if (!open.length) return null;
  const names = new Map([...view.groups.flatMap((g) => g.entries), ...view.checked, ...view.reviewed].map((e) => [e.key, e.name]));
  return (
    <section aria-label="Reported changes" className="space-y-2">
      <h2 className="font-display text-lg">Reported changes waiting for a second person ({open.length})</h2>
      <ul className="divide-y rounded-xl border border-warning bg-card">
        {open.map((c) => (
          <li key={c.id} className="space-y-1 p-4 text-sm">
            <p className="font-medium">{names.get(c.key) ?? c.key}</p>
            <p className="break-words">
              {c.result === "UPDATED" ? "Reported as changed" : "Reported as a problem"} by {c.reviewed_by ?? "a pay manager"} on {niceDate(c.reviewed_on)}
              {c.note ? `: ${c.note}` : "."}
            </p>
            {c.can_decide ? (
              <Button asChild variant="outline">
                <Link to={waitingLink({ kind: "LAW_CHALLENGE", id: c.id }).to}>Check this change</Link>
              </Button>
            ) : (
              <p className="text-muted-foreground">Another pay manager has to check it, from their Payroll page.</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
