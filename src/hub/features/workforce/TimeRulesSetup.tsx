import { useState } from "react";
import { refreshStaffFacts } from "@/hub/lib/refresh-staff";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hub/contexts/auth-context";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { Badge } from "@/components/ui/badge";
import { dollarsToCents } from "./people-model";
import { readTimeRules, timeRulesCommand } from "./time-rules-api";
import { employmentKinds, setupNeeds } from "./time-rules-model";
import { WorkforceForm } from "./WorkforceForm";

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const kindLabel = (kind: string | null) =>
  employmentKinds.find((k) => k.value === kind)?.label ?? "Needs setup";
/** Mount point: effective-dated time rules and employment types. */
export function TimeRulesSetup() {
  const { session } = useAuth();
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const query = useQuery({
    queryKey: ["workforce", "time-rules", session?.user.id],
    queryFn: readTimeRules,
    enabled: Boolean(session?.user.id),
  });
  async function save(action: string, data: unknown, id: string) {
    setPending(true);
    setError("");
    setNotice("");
    try {
      await timeRulesCommand(action, data, id);
      await refreshStaffFacts(client);
      setNotice("Saved.");
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save. Try again.");
      return false;
    } finally {
      setPending(false);
    }
  }
  if (query.isPending) return <p role="status">Loading time rules…</p>;
  if (query.isError)
    return (
      <LoadErrorState
        label="Time rules"
        className="py-4"
        detail={query.error.message}
        onRetry={() => void query.refetch()}
      />
    );
  const rules = query.data;
  const needs = setupNeeds(rules);
  return (
    <section className="space-y-4">
      <h2 className="font-display text-xl">Time rules</h2>
      {needs.length > 0 && (
        <div
          role="status"
          className="rounded-xl border border-destructive bg-card p-4"
        >
          <h3 className="font-medium text-destructive">Needs setup</h3>
          <ul className="list-disc pl-5 text-sm">
            {needs.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="rounded-xl border bg-card p-4 text-sm">
        <h3 className="font-display text-lg">Overtime and breaks</h3>
        <p>
          Overtime is time over 40 hours a week (Sunday to Saturday), 12 hours a
          day or 12 hours in a row. Meals of 30 minutes or more are unpaid. Each
          missed paid rest break adds 10 minutes. These follow Colorado rules
          and cannot be changed here.
        </p>
      </div>
      {error && (
        <p
          role="alert"
          className="rounded border border-destructive p-3 text-destructive"
        >
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <div className="grid items-start gap-4 md:grid-cols-2">
        <div className="space-y-3 rounded-xl border bg-card p-4">
          <h3 className="font-display text-lg">Employment types</h3>
          {rules.staff.length === 0 && <p>No active staff.</p>}
          {rules.staff.map((s) => (
            <div key={s.id} className="space-y-1 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{s.name}</span>
                <Badge variant={s.current ? "secondary" : "destructive"}>
                  {kindLabel(s.current)}
                </Badge>
              </div>
              {rules.types
                .filter((t) => t.staff_id === s.id)
                .map((t) => (
                  <p key={t.effective_from} className="text-muted-foreground">
                    From {t.effective_from}: {kindLabel(t.kind)}
                  </p>
                ))}
            </div>
          ))}
        </div>
        <WorkforceForm
          title="Set employment type"
          description="The first type can start on any day. Later changes start on a Sunday. Use the same start date to correct a mistake. Exempt staff must also meet Colorado's job-duties tests."
          pending={pending}
          fields={[
            {
              name: "staff_id",
              label: "Employee",
              options: rules.staff.map((s) => ({ value: s.id, label: s.name })),
            },
            { name: "kind", label: "Type", options: [...employmentKinds] },
            { name: "effective_from", label: "Starts", type: "date" },
          ]}
          submit={(v, requestId) =>
            save(
              "employment_type",
              {
                ...v,
                version:
                  rules.types.find(
                    (t) =>
                      t.staff_id === v.staff_id &&
                      t.effective_from === v.effective_from,
                  )?.version ?? null,
              },
              requestId,
            )
          }
        />
        <div className="space-y-3 rounded-xl border bg-card p-4">
          <h3 className="font-display text-lg">Minimum pay</h3>
          {rules.standards.length === 0 && <p>Needs setup.</p>}
          {rules.standards.map((s) => (
            <div key={s.effective_from} className="space-y-1 text-sm">
              <h4 className="font-medium">
                {s.effective_from} – {s.effective_until}
              </h4>
              <p>
                Boulder {dollars(s.boulder_cents)} an hour{" "}
                <span className="text-muted-foreground">
                  ({s.boulder_source})
                </span>
              </p>
              <p>
                Colorado {dollars(s.colorado_cents)} an hour{" "}
                <span className="text-muted-foreground">
                  ({s.colorado_source})
                </span>
              </p>
              <p>
                Exempt salary{" "}
                {s.exempt_weekly_cents === null
                  ? "needs setup"
                  : `${dollars(s.exempt_weekly_cents)} a week`}{" "}
                {s.exempt_source && (
                  <span className="text-muted-foreground">
                    ({s.exempt_source})
                  </span>
                )}
              </p>
            </div>
          ))}
        </div>
        <WorkforceForm
          title="Add or correct minimum pay"
          description="Enter the published amounts for each year. Use the same first day to correct an existing row."
          pending={pending}
          fields={[
            { name: "effective_from", label: "First day", type: "date" },
            { name: "effective_until", label: "Last day", type: "date" },
            { name: "boulder", label: "Boulder minimum ($ an hour)" },
            { name: "boulder_source", label: "Boulder source" },
            { name: "colorado", label: "Colorado minimum ($ an hour)" },
            { name: "colorado_source", label: "Colorado source" },
            {
              name: "exempt",
              label: "Exempt salary ($ a week)",
              optional: true,
            },
            {
              name: "exempt_source",
              label: "Exempt salary source",
              optional: true,
            },
          ]}
          submit={(v, requestId) =>
            save(
              "wage_standard",
              {
                effective_from: v.effective_from,
                effective_until: v.effective_until,
                boulder_cents: dollarsToCents(v.boulder),
                boulder_source: v.boulder_source,
                colorado_cents: dollarsToCents(v.colorado),
                colorado_source: v.colorado_source,
                exempt_weekly_cents: v.exempt ? dollarsToCents(v.exempt) : null,
                exempt_source: v.exempt_source || null,
                version:
                  rules.standards.find(
                    (s) => s.effective_from === v.effective_from,
                  )?.version ?? null,
              },
              requestId,
            )
          }
        />
      </div>
    </section>
  );
}
