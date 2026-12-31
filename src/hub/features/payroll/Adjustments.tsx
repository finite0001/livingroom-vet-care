import { useState } from "react";
import { Button } from "@/components/ui/button";
import { WorkforceForm } from "../workforce/WorkforceForm";
import { Decisions } from "./Decisions";
import { adjustmentKinds, money, periodLabel, signedCents } from "./model";
import type { SectionProps } from "./types";

export function Adjustments({ data, pending, send, open = false, canAdd = true }: SectionProps & { open?: boolean; canAdd?: boolean }) {
  const [adding, setAdding] = useState(open);
  const name = (id: string) => data.staff.find((s) => s.id === id)?.name ?? "Staff";
  const period = (id: string) => {
    const found = data.periods.find((p) => p.id === id);
    return found ? periodLabel(found) : "Unknown period";
  };
  const options = (state: string) => data.periods.filter((p) => p.state === state).map((p) => ({ value: p.id, label: periodLabel(p) }));
  const live = (id: string) => data.adjustments.some((a) => a.reverses_id === id && (a.status === "PENDING" || a.status === "APPROVED"));
  return (
    <section id="adjustments" className="scroll-mt-20 space-y-3">
      <h2 className="font-display text-xl">Adjustments</h2>
      <p className="text-sm text-muted-foreground">Pay or take off a difference from a closed pay period on a later regular paycheck.</p>
      {data.adjustments.length === 0 && <p className="text-sm">No adjustments yet.</p>}
      {data.adjustments.map((a) => (
        <article key={a.id} className="space-y-2 rounded-xl border bg-card p-4">
          <h3 className="font-medium">
            {name(a.staff_id)} · {a.amount_cents !== null ? money(a.amount_cents) : `${a.hours} ${adjustmentKinds[a.kind].toLowerCase()}`}
          </h3>
          <p className="text-sm text-muted-foreground">
            For {period(a.original_period_id)}. Paid in {period(a.target_period_id)}. {a.reason}
          </p>
          <Decisions item={a} kind="adjustment" periodId={a.target_period_id} data={data} reversed={live(a.id)} pending={pending} send={send} />
        </article>
      ))}
      {!canAdd ? null : !adding ? (
        <Button variant="outline" onClick={() => setAdding(true)}>
          Add an adjustment
        </Button>
      ) : (
      <WorkforceForm
        title="New adjustment"
        description="Use a minus sign to deduct. For missed rest breaks, add the time as regular or overtime hours."
        button="Add adjustment"
        pending={pending}
        fields={[
          { name: "staff_id", label: "Employee", options: data.staff.map((s) => ({ value: s.id, label: s.name })) },
          { name: "kind", label: "Type", options: Object.entries(adjustmentKinds).map(([value, label]) => ({ value, label })) },
          { name: "amount", label: "Dollars or hours" },
          { name: "original_period_id", label: "Closed period to fix", options: options("CLOSED") },
          { name: "target_period_id", label: "Open period to pay it in", options: options("OPEN") },
          { name: "reason", label: "Reason" },
        ]}
        submit={(v, requestId) => {
          const dollars = v.kind === "PAY";
          const hours = Number(v.amount);
          if (!dollars && !Number.isFinite(hours)) throw new Error("Enter hours as a number, such as 1.5");
          return send(
            "adjustment",
            {
              staff_id: v.staff_id,
              kind: v.kind,
              hours: dollars ? null : hours,
              amount_cents: dollars ? signedCents(String(v.amount)) : null,
              original_period_id: v.original_period_id,
              target_period_id: v.target_period_id,
              reason: v.reason,
            },
            requestId,
            "Adjustment added. Another pay manager must approve it.",
          );
        }}
      />
      )}
    </section>
  );
}
