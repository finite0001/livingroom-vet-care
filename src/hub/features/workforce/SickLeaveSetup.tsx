import { useId, useState } from "react";
import { refreshStaffFacts } from "@/hub/lib/refresh-staff";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import {
  readSickSetup,
  runSickJob,
  sickCommand,
  toggleSickJob,
} from "./leave-api";
import {
  formatDay,
  formatHours,
  personGaps,
  type SickPerson,
} from "./leave-model";
import { WorkforceForm } from "./WorkforceForm";

type FormValues = Record<string, string | boolean>;
const typeLabel = {
  HOURLY: "Hourly",
  SALARIED_NONEXEMPT: "Salaried, overtime applies",
  SALARIED_EXEMPT: "Salaried, overtime-exempt",
  OWNER: "Owner, does not earn sick leave",
} as const;

interface PersonRowProps {
  person: SickPerson;
}
function PersonRow({ person }: PersonRowProps) {
  const gaps = personGaps(person);
  return (
    <li className="space-y-1 py-3 text-sm">
      <div className="flex flex-wrap justify-between gap-2">
        <span className="font-medium">{person.name ?? "Staff"}</span>
        {person.enrolled_on && (
          <span className="tabular-nums">
            {formatHours(person.available)} available
          </span>
        )}
      </div>
      <p className="text-muted-foreground">
        {person.employment_type
          ? typeLabel[person.employment_type]
          : "Type needed"}
        {person.employment_type === "SALARIED_EXEMPT" &&
          ` · earns on ${person.weekly_hours ?? 40} hours a week`}
        {person.enrolled_on &&
          ` · ${formatHours(person.counted_hours)} counted this year`}
      </p>
      {person.departure && (
        <p className="text-muted-foreground">
          Left {formatDay(person.departure.separated_on)} with{" "}
          {formatHours(person.departure.unused_hours)} unused. Restored if
          rehired by {formatDay(person.departure.restore_by)}.
        </p>
      )}
      {gaps.map((gap) => (
        <p key={gap} className="text-destructive">
          {gap}
        </p>
      ))}
    </li>
  );
}
/** Manager setup for sick leave earned by hours worked. */
export function SickLeaveSetup() {
  const { session } = useAuth();
  const client = useQueryClient();
  const id = useId();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const query = useQuery({
    queryKey: ["workforce", "sick-setup", session?.user.id],
    queryFn: readSickSetup,
    enabled: Boolean(session?.user.id),
  });
  async function attempt(work: () => Promise<string>) {
    setPending(true);
    setError("");
    setNotice("");
    try {
      const message = await work();
      await refreshStaffFacts(client);
      setNotice(message);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save. Retry.");
      return false;
    } finally {
      setPending(false);
    }
  }
  /** Saves one form. Throws on refusal, so the form can show the reason beside its button. */
  async function save(action: string, data: unknown, requestId: string) {
    setPending(true);
    setError("");
    setNotice("");
    try {
      await sickCommand(action, data, requestId);
      await refreshStaffFacts(client);
      return true;
    } finally {
      setPending(false);
    }
  }
  const d = query.data;
  const rule = d?.rules[0];
  const options = (people: SickPerson[]) =>
    people.map((p) => ({ value: p.staff_id, label: p.name ?? "Staff" }));
  const enrolled = d?.people.filter((p) => p.enrolled_on) ?? [];
  const exempt = enrolled.filter(
    (p) => p.employment_type === "SALARIED_EXEMPT",
  );
  const present = enrolled.filter((p) => !p.departure);
  const departed = enrolled.filter((p) => p.departure);
  const name = (staff: string) =>
    d?.people.find((p) => p.staff_id === staff)?.name ?? "Staff";
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="space-y-4 rounded-xl border bg-card p-4"
    >
      <header className="space-y-1">
        <h2 id={`${id}-title`} className="font-display text-xl">
          Sick leave
        </h2>
        <p className="text-sm text-muted-foreground">
          Earned by hours worked, as Colorado requires. PTO has its own section
          below.
        </p>
      </header>
      {error && (
        <p
          role="alert"
          className="rounded border border-destructive p-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {query.isPending ? (
        <p role="status">Loading sick leave setup…</p>
      ) : query.isError ? (
        <div role="alert" className="space-y-3">
          <p>{query.error.message}</p>
          <Button onClick={() => void query.refetch()}>Retry</Button>
        </div>
      ) : (
        d && (
          <>
            {d.rules.length === 0 ? (
              <p className="text-sm">
                Not set up. Save the rule below, then enroll each employee.
              </p>
            ) : (
              <ul className="space-y-1 text-sm">
                {d.rules.map((r) => (
                  <li key={r.effective_from}>
                    From {formatDay(r.effective_from)}: 1 hour per{" "}
                    {r.worked_per_hour} worked, up to{" "}
                    {formatHours(r.yearly_cap)} a year,{" "}
                    {formatHours(r.carryover_hours)} carry over
                  </li>
                ))}
              </ul>
            )}
            {rule && (
              <div className="space-y-2">
                <p className="text-sm">
                  Automatic earning:{" "}
                  {d.job_active === null
                    ? "Needs backend setup"
                    : d.job_active
                      ? "On, every hour"
                      : "Off"}
                  {d.last_run_at &&
                    ` · Last updated ${new Intl.DateTimeFormat("en-US", {
                      timeZone: "America/Denver",
                      dateStyle: "medium",
                      timeStyle: "short",
                    }).format(new Date(d.last_run_at))}`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={pending || d.job_active === null}
                    onClick={() =>
                      void attempt(async () =>
                        (await toggleSickJob(!d.job_active))
                          ? "Automatic earning is on."
                          : "Automatic earning is off.",
                      )
                    }
                  >
                    {d.job_active ? "Turn off" : "Turn on"}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      void attempt(async () => {
                        const { entries } = await runSickJob();
                        return entries === 0
                          ? "Everything is up to date."
                          : `${entries} ${entries === 1 ? "entry" : "entries"} added.`;
                      })
                    }
                  >
                    Update now
                  </Button>
                </div>
              </div>
            )}
            {d.late_reductions.length > 0 && (
              <div className="space-y-2 rounded border border-destructive p-3 text-sm">
                <h3 className="font-medium">
                  Reductions made over a month after the work
                </h3>
                <p>
                  Colorado allows corrections within a month, with written
                  notice. Tell the employee in writing, or add the hours back
                  with a leave balance adjustment.
                </p>
                <ul>
                  {d.late_reductions.map((r) => (
                    <li key={r.id}>
                      {name(r.staff_id)} · {formatDay(r.first_day)}
                      {r.last_day !== r.first_day &&
                        ` – ${formatDay(r.last_day)}`}{" "}
                      · {formatHours(r.hours)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <h3 className="font-medium">Employees</h3>
              <ul className="divide-y">
                {d.people.map((p) => (
                  <PersonRow key={p.staff_id} person={p} />
                ))}
              </ul>
              {rule && d.people.some((p) => p.active && !p.enrolled_on) && (
                <p className="text-sm text-muted-foreground">
                  Enroll people with “Enroll employee & opening balance” below.
                </p>
              )}
            </div>
            <div className="grid items-start gap-4 md:grid-cols-2">
              <WorkforceForm
                key={rule?.version ?? 0}
                title={rule ? "Change the sick leave rule" : "Sick leave rule"}
                description={
                  rule
                    ? "Changes start on January 1, before any hours are counted for that year."
                    : "These are Colorado’s minimums. Start on the first day of a month."
                }
                pending={pending}
                fields={[
                  {
                    name: "effective_from",
                    label: "Starts on",
                    type: "date",
                    value: rule
                      ? ""
                      : `${Number(d.today.slice(0, 4)) + 1}-01-01`,
                  },
                  {
                    name: "worked_per_hour",
                    label: "Hours worked to earn 1 hour",
                    type: "number",
                    value: rule?.worked_per_hour ?? 30,
                  },
                  {
                    name: "yearly_cap",
                    label: "Most hours earned in a year",
                    type: "number",
                    value: rule?.yearly_cap ?? 48,
                  },
                  {
                    name: "carryover_hours",
                    label: "Most hours carried into the next year",
                    type: "number",
                    value: rule?.carryover_hours ?? 48,
                  },
                  {
                    name: "allow_negative",
                    label: "Allow leave before it is earned",
                    type: "checkbox",
                    value: d.allow_negative,
                  },
                ]}
                submit={(v: FormValues, requestId) =>
                  save(
                    "rule",
                    {
                      version: rule
                        ? Math.max(...d.rules.map((r) => r.version))
                        : 0,
                      effective_from: v.effective_from,
                      worked_per_hour: Number(v.worked_per_hour),
                      yearly_cap: Number(v.yearly_cap),
                      carryover_hours: Number(v.carryover_hours),
                      allow_negative: Boolean(v.allow_negative),
                    },
                    requestId,
                  )
                }
              />
              {exempt.length > 0 && (
                <WorkforceForm
                  title="Normal week for exempt staff"
                  description="For sick leave, needed only when the normal week is under 40 hours. PTO always needs it if exempt staff earn on their normal week."
                  pending={pending}
                  fields={[
                    {
                      name: "staff_id",
                      label: "Employee",
                      options: options(exempt),
                    },
                    { name: "effective_on", label: "Starts on", type: "date" },
                    {
                      name: "weekly_hours",
                      label: "Normal hours a week",
                      type: "number",
                    },
                  ]}
                  submit={(v, requestId) =>
                    save(
                      "normal_hours",
                      { ...v, weekly_hours: Number(v.weekly_hours) },
                      requestId,
                    )
                  }
                />
              )}
              {present.length > 0 && (
                <WorkforceForm
                  title="Record a last day"
                  description="Sets the sick balance to 0 and keeps the unused hours on file for a rehire."
                  pending={pending}
                  button="Record last day"
                  fields={[
                    {
                      name: "staff_id",
                      label: "Employee",
                      options: options(present),
                    },
                    { name: "separated_on", label: "Last day", type: "date" },
                    {
                      name: "paid_hours",
                      label: "Sick hours paid out",
                      type: "number",
                      value: 0,
                    },
                  ]}
                  submit={(v, requestId) =>
                    save(
                      "separate",
                      { ...v, paid_hours: Number(v.paid_hours) },
                      requestId,
                    )
                  }
                />
              )}
              {departed.length > 0 && (
                <WorkforceForm
                  title="Record a rehire"
                  description="Within six months, unused sick hours that were not paid out are restored."
                  pending={pending}
                  button="Record rehire"
                  fields={[
                    {
                      name: "separation_id",
                      label: "Employee",
                      options: departed.flatMap((p) =>
                        p.departure
                          ? [
                              {
                                value: p.departure.id,
                                label: p.name ?? "Staff",
                              },
                            ]
                          : [],
                      ),
                    },
                    { name: "rehired_on", label: "Rehire date", type: "date" },
                  ]}
                  submit={(v, requestId) => save("rehire", v, requestId)}
                />
              )}
            </div>
          </>
        )
      )}
    </section>
  );
}
