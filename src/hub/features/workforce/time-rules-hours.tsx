import { refreshStaffFacts } from "@/hub/lib/refresh-staff";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAuth } from "@/hub/contexts/auth-context";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { BreakReview } from "./BreakReview";
import type { WorkEntry } from "./model";
import { breakCommand, readWorkedHours } from "./time-rules-api";
import { hoursByStaff } from "./time-rules-model";

interface WorkedHoursReviewProps {
  from: string;
  until: string;
  entries: WorkEntry[];
  canManage: boolean;
  name: (id: string) => string;
  stamp: (value: string) => string;
}
/** Hours and breaks for a date range, calculated by the database. */
export function WorkedHoursReview({
  from,
  until,
  entries,
  canManage,
  name,
  stamp,
}: WorkedHoursReviewProps) {
  const { session } = useAuth();
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const query = useQuery({
    queryKey: ["workforce", "hours", session?.user.id, from, until],
    queryFn: () => readWorkedHours(from, until),
    enabled: Boolean(session?.user.id),
  });
  async function save(action: string, data: unknown, id: string) {
    setPending(true);
    setError("");
    try {
      await breakCommand(action, data, id);
      await refreshStaffFacts(client);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save. Try again.");
      return false;
    } finally {
      setPending(false);
    }
  }
  if (query.isPending) return <p role="status">Loading hours…</p>;
  if (query.isError)
    return (
      <LoadErrorState
        label="Hours and breaks"
        className="py-4"
        detail={query.error.message}
        onRetry={() => void query.refetch()}
      />
    );
  const totals = hoursByStaff(query.data);
  return (
    <>
      <section className="space-y-2">
        <h2 className="font-display text-xl">Hours in selected range</h2>
        <p className="text-sm text-muted-foreground">
          Unpaid meals are taken out. Overtime is time over 40 hours a week
          (Sunday to Saturday), 12 hours a day or 12 hours in a row. Open shifts
          are not counted yet.
        </p>
        {totals.length === 0 && <p>No worked time in this range.</p>}
        {totals.map((t) => (
          <article key={t.staffId} className="rounded-xl border bg-card p-3">
            <h3 className="font-medium">{name(t.staffId)}</h3>
            <p>
              {t.regular.toFixed(2)} regular hours ·{" "}
              <strong className={t.overtime > 0 ? "text-destructive" : ""}>
                {t.overtime.toFixed(2)} overtime hours
              </strong>
            </p>
            {t.missedRest > 0 && (
              <p className="text-sm text-muted-foreground">
                Includes {Math.round(t.missedRest * 60)} minutes for missed rest
                breaks.
              </p>
            )}
            {t.open && <p className="text-sm">Open shift needs review.</p>}
            {t.needsType && (
              <p className="text-sm text-destructive">
                Employment type needs setup. Overtime is shown until it is set.
              </p>
            )}
          </article>
        ))}
      </section>
      {error && (
        <p
          role="alert"
          className="rounded border border-destructive p-3 text-destructive"
        >
          {error}
        </p>
      )}
      <BreakReview
        breaks={query.data.breaks}
        entries={entries}
        canManage={canManage}
        pending={pending}
        name={name}
        stamp={stamp}
        save={save}
      />
    </>
  );
}
