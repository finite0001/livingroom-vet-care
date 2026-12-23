import { roundHours } from "./adapters";
import { adjustmentKinds, money, reimbursementCategories, shortDay, type PayrollContent, type PayrollLine } from "./model";

const typeText: Record<string, string> = {
  HOURLY: "Hourly",
  SALARIED_NONEXEMPT: "Salaried, overtime eligible",
  SALARIED_EXEMPT: "Salaried, exempt",
  OWNER: "Owner, not in payroll",
};
const hourLabels = [
  ["regular_hours", "Regular"],
  ["overtime_hours", "Overtime"],
  ["pto_hours", "PTO"],
  ["sick_hours", "Sick"],
  ["holiday_hours", "Holiday"],
] as const;

function Line({ line }: { line: PayrollLine }) {
  const shown = hourLabels.filter(([key]) => roundHours(line[key]) !== 0);
  const rest = roundHours(line.rest_premium_hours);
  return (
    <li className="space-y-1 border-t py-2 text-sm">
      <p>
        Week {shortDay(line.week_from)} – {shortDay(line.week_until)}
        {line.amount_cents !== null && ` · ${money(line.amount_cents)} ${line.basis === "HOURLY" ? "an hour" : "a year"}`}
      </p>
      <p className="tabular-nums">
        {shown.length ? shown.map(([key, label]) => `${label} ${roundHours(line[key])}`).join(" · ") : "Salary only"}
      </p>
      {rest > 0 && <p className="text-muted-foreground">Includes {rest} hours for missed rest breaks (included above).</p>}
    </li>
  );
}

export function Review({ content }: { content: PayrollContent }) {
  const people = new Map<string, string>();
  for (const item of [...content.lines, ...content.rows, ...content.bonuses, ...content.adjustments, ...content.reimbursements]) people.set(item.staff_id, item.name);
  if (people.size === 0) return <p>No one has hours or pay in this period.</p>;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Open each person and compare. Salaried hours are for information; your payroll provider already has the salary.</p>
      {[...people].map(([id, name]) => {
        const lines = content.lines.filter((l) => l.staff_id === id);
        const extras = [
          ...content.bonuses.filter((x) => x.staff_id === id).map((x) => ({ id: x.id, text: `Bonus ${money(x.amount_cents)}, recorded by ${x.recorded_by ?? "a former manager"}`, reason: x.reason })),
          ...content.adjustments
            .filter((x) => x.staff_id === id)
            .map((x) => ({
              id: x.id,
              text: `Adjustment ${x.amount_cents !== null ? money(x.amount_cents) : `${x.hours} ${adjustmentKinds[x.kind].toLowerCase()}`} for ${shortDay(x.original_from)} – ${shortDay(x.original_until)}`,
              reason: x.reason,
            })),
          ...content.reimbursements
            .filter((x) => x.staff_id === id)
            .map((x) => ({ id: x.id, text: `Reimbursement ${money(x.amount_cents)}, ${reimbursementCategories[x.category].toLowerCase()}`, reason: x.reason })),
        ];
        const total = (key: "regular_hours" | "overtime_hours") => roundHours(lines.reduce((sum, l) => sum + l[key], 0));
        return (
          <details key={id} className="rounded-lg border px-3">
            <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-x-3 py-2">
              <span className="font-medium">{name}</span>
              <span className="text-sm tabular-nums text-muted-foreground">
                {total("regular_hours")} regular · {total("overtime_hours")} overtime
              </span>
            </summary>
            <p className="pb-2 text-sm text-muted-foreground">
              {[...new Set(lines.map((l) => typeText[l.employment_type ?? ""] ?? "Employment type missing"))].join(", ")}
            </p>
            <ul>
              {lines.map((l) => (
                <Line key={`${l.week_from}-${l.employment_type}-${l.amount_cents}`} line={l} />
              ))}
              {extras.map((x) => (
                <li key={x.id} className="border-t py-2 text-sm">
                  {x.text}. <span className="text-muted-foreground">{x.reason}</span>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </div>
  );
}
