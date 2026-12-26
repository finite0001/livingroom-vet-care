import { Link } from "react-router-dom";
import { WorkforceForm } from "../workforce/WorkforceForm";
import { adapterFor } from "./adapters";
import type { SectionProps } from "./types";

export function EmployeeMatches({ data, pending, send }: SectionProps) {
  const people = data.staff.filter((s) => s.active || data.matches.some((m) => m.staff_id === s.id));
  const needsNumber = Boolean(data.provider && adapterFor(data.provider).codes);
  return (
    <section id="employee-matches" className="scroll-mt-20 space-y-3">
      <h2 className="font-display text-xl">Employees at your payroll provider</h2>
      <p className="text-sm text-muted-foreground">
        {data.provider
          ? `Enter each name exactly as ${data.provider} shows it. ${needsNumber ? "The file also needs each employee number." : "The employee ID is optional unless two people share a name."} Never enter a Social Security number.`
          : "Payroll provider: needs setup. You can still review and freeze payroll."}
      </p>
      {!data.provider && (
        <Link to="/hub/team/time-off" className="inline-flex min-h-11 items-center underline">
          Set up provider
        </Link>
      )}
      {data.provider && people.map((s) => {
        const match = data.matches.find((m) => m.staff_id === s.id);
        return (
          <details key={s.id} className="rounded-xl border bg-card">
            <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 px-4 py-2">
              <span className="font-medium">{s.name}</span>
              <span className="text-sm text-muted-foreground">{!match ? "Not matched" : needsNumber && !match.external_employee_id ? "Needs employee number" : `${match.first_name} ${match.last_name}`}</span>
            </summary>
            <div className="p-3">
              <WorkforceForm
                key={`${data.provider}-${match?.version ?? 0}`}
                title={`Match ${s.name}`}
                button="Save match"
                pending={pending}
                fields={[
                  { name: "first_name", label: "First name shown there", value: match?.first_name },
                  { name: "last_name", label: "Last name shown there", value: match?.last_name },
                  { name: "external_employee_id", label: needsNumber ? "Employee number there" : "Employee ID there (optional)", value: match?.external_employee_id, optional: !needsNumber },
                ]}
                submit={(v) =>
                  send(
                    "match",
                    { provider: data.provider, first_name: v.first_name, last_name: v.last_name, external_employee_id: String(v.external_employee_id).trim() || null, version: match?.version ?? 0 },
                    s.id,
                  )
                }
              />
            </div>
          </details>
        );
      })}
    </section>
  );
}
