import { useState } from "react";
import { Button } from "@/components/ui/button";
import { denverInstant, denverLocal } from "../scheduling/time";
import type { WorkEntry } from "./model";
import type { WorkedHours } from "./time-rules-model";
import { WorkforceForm } from "./WorkforceForm";

const kinds = [
  { value: "MEAL", label: "Unpaid meal" },
  { value: "MISSED_REST", label: "Missed paid rest break" },
];
interface BreakReviewProps {
  breaks: WorkedHours["breaks"];
  entries: WorkEntry[];
  canManage: boolean;
  pending: boolean;
  name: (id: string) => string;
  stamp: (value: string) => string;
  save: (action: string, data: unknown, id: string) => Promise<boolean>;
}
/** Breaks in the selected range. Staff see their own; managers can correct them. */
export function BreakReview({
  breaks,
  entries,
  canManage,
  pending,
  name,
  stamp,
  save,
}: BreakReviewProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const current = breaks.find((b) => b.id === editing);
  return (
    <section className="space-y-3">
      <h2 className="font-display text-xl">Breaks</h2>
      {breaks.length === 0 && <p>No breaks recorded in this range.</p>}
      {breaks.map((b) => (
        <article
          key={b.id}
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-3"
        >
          <div>
            <h3 className="font-medium">
              {name(b.staff_id)} ·{" "}
              {b.kind === "MEAL" ? "Unpaid meal" : "Missed rest break"}
            </h3>
            <p className="text-sm text-muted-foreground">
              {stamp(b.starts_at)}
              {b.kind === "MEAL" &&
                ` – ${b.ends_at ? stamp(b.ends_at) : "still open"}`}
            </p>
            {b.outside_entry && (
              <p className="text-sm text-destructive">
                Needs review: the shift changed and no longer covers this break.
              </p>
            )}
          </div>
          {canManage && (
            <Button
              variant="outline"
              className="h-11"
              onClick={() => setEditing(editing === b.id ? null : b.id)}
            >
              {editing === b.id ? "Stop editing" : "Correct"}
            </Button>
          )}
        </article>
      ))}
      {canManage && (
        <WorkforceForm
          key={current ? `${current.id}-${current.version}` : "new"}
          title={current ? `Correct ${name(current.staff_id)}'s break` : "Add a break"}
          description="The employee must submit their time again after any change. Leave the end empty for a missed rest break."
          pending={pending}
          fields={[
            ...(current
              ? []
              : [
                  {
                    name: "entry_id",
                    label: "Shift",
                    options: entries.map((e) => ({
                      value: e.id,
                      label: `${name(e.staff_id)} · ${stamp(e.clock_in_at)}`,
                    })),
                  },
                ]),
            { name: "kind", label: "Type", options: kinds, value: current?.kind },
            {
              name: "starts_at",
              label: "Start (Denver)",
              type: "datetime-local" as const,
              value: current ? denverLocal(current.starts_at) : null,
            },
            {
              name: "ends_at",
              label: "End (Denver)",
              type: "datetime-local" as const,
              optional: true,
              value:
                current?.kind === "MEAL" && current.ends_at
                  ? denverLocal(current.ends_at)
                  : null,
            },
            { name: "reason", label: "Reason" },
          ]}
          submit={async (v, requestId) => {
            const done = await save(
              "correct",
              {
                entry_id: current?.entry_id ?? v.entry_id,
                kind: v.kind,
                starts_at: instant(String(v.starts_at), current?.starts_at),
                ends_at:
                  v.kind === "MEAL" && v.ends_at
                    ? instant(String(v.ends_at), current?.ends_at)
                    : null,
                version: current?.version ?? null,
                reason: v.reason,
              },
              current?.id ?? requestId,
            );
            if (done) setEditing(null);
            return done;
          }}
        />
      )}
      {canManage && current && (
        <WorkforceForm
          key={`remove-${current.id}`}
          title="Remove this break"
          button="Remove break"
          pending={pending}
          fields={[{ name: "reason", label: "Reason" }]}
          submit={async (v) => {
            const done = await save(
              "remove",
              { version: current.version, reason: v.reason },
              current.id,
            );
            if (done) setEditing(null);
            return done;
          }}
        />
      )}
    </section>
  );
}
/** Keep the recorded seconds when the minute shown in the form was not changed. */
function instant(local: string, saved?: string | null) {
  return saved && denverLocal(saved) === local ? saved : denverInstant(local);
}
