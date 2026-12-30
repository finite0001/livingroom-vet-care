import { useState } from "react";
import { Button } from "@/components/ui/button";
import { dollarsToCents } from "../workforce/people-model";
import { WorkforceForm } from "../workforce/WorkforceForm";
import { Decisions } from "./Decisions";
import { money, periodLabel, reimbursementCategories, shortDay, type PayrollOverview } from "./model";
import type { SectionProps } from "./types";

type Item = PayrollOverview["reimbursements"][number];
interface SummaryProps {
  item: Item;
  data: PayrollOverview;
  name?: string;
}
function Summary({ item, data, name }: SummaryProps) {
  const period = data.periods.find((p) => p.id === item.period_id);
  return (
    <>
      <h3 className="font-medium">
        {name && `${name} · `}
        {money(item.amount_cents)} · {reimbursementCategories[item.category]}
      </h3>
      <p className="text-sm text-muted-foreground">
        Spent {shortDay(item.spent_on)}. {period && `Pay period ${periodLabel(period)}. `}
        {item.reason}
      </p>
    </>
  );
}

export function Reimbursements({ data, pending, send }: SectionProps) {
  const [adding, setAdding] = useState(false);
  const live = (id: string) => data.reimbursements.some((a) => a.reverses_id === id && (a.status === "PENDING" || a.status === "APPROVED"));
  return (
    <section id="reimbursements" className="scroll-mt-20 space-y-3">
      <h2 className="font-display text-xl">Reimbursements</h2>
      <p className="text-sm text-muted-foreground">Expenses the clinic pays back. These are kept separate from wages.</p>
      {data.reimbursements.length === 0 && <p className="text-sm">No reimbursements yet.</p>}
      {data.reimbursements.map((r) => (
        <article key={r.id} className="space-y-2 rounded-xl border bg-card p-4">
          <Summary item={r} data={data} name={data.staff.find((s) => s.id === r.staff_id)?.name ?? "Staff"} />
          <Decisions item={r} kind="reimbursement" periodId={r.period_id} data={data} reversed={live(r.id)} pending={pending} send={send} />
        </article>
      ))}
      {!adding ? (
        <Button variant="outline" onClick={() => setAdding(true)}>
          Add a reimbursement
        </Button>
      ) : (
      <WorkforceForm
        title="New reimbursement"
        button="Add reimbursement"
        pending={pending}
        fields={[
          { name: "staff_id", label: "Employee", options: data.staff.map((s) => ({ value: s.id, label: s.name })) },
          { name: "category", label: "Expense type", options: Object.entries(reimbursementCategories).map(([value, label]) => ({ value, label })) },
          { name: "amount", label: "Amount (USD)" },
          { name: "spent_on", label: "Date spent", type: "date" },
          { name: "period_id", label: "Pay period", options: data.periods.filter((p) => p.state === "OPEN").map((p) => ({ value: p.id, label: periodLabel(p) })) },
          { name: "reason", label: "What it was for" },
        ]}
        submit={(v, requestId) =>
          send(
            "reimbursement",
            { staff_id: v.staff_id, category: v.category, amount_cents: dollarsToCents(v.amount), spent_on: v.spent_on, period_id: v.period_id, reason: v.reason },
            requestId,
            "Reimbursement added. Another pay manager must approve it.",
          )
        }
      />
      )}
    </section>
  );
}

const plainStatus = { PENDING: "Waiting for approval", APPROVED: "Approved", DENIED: "Denied", WITHDRAWN: "Withdrawn" } as const;
export function MyReimbursements({ data }: { data: PayrollOverview }) {
  if (data.reimbursements.length === 0) return <p>You have no reimbursements. Ask a pay manager to add one.</p>;
  return (
    <section className="space-y-3">
      {data.reimbursements.map((r) => (
        <article key={r.id} className="space-y-1 rounded-xl border bg-card p-4">
          <Summary item={r} data={data} />
          <p className="text-sm">{plainStatus[r.status]}</p>
        </article>
      ))}
    </section>
  );
}
