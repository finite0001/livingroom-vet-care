import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { refreshStaffFacts } from "@/hub/lib/refresh-staff";
import { formatDay, formatHours } from "./leave-model";
import { ptoCommand, readPtoSetup, runPto, togglePto } from "./pto-api";
import {
  limitBelowYear,
  personTerms,
  setupNotes,
  versionOn,
  yearOfEarning,
  type PtoGroup,
  type PtoPerson,
  type PtoSetupData,
  type SetupNote,
} from "./pto-model";
import { WorkforceForm } from "./WorkforceForm";

const RULES_URL =
  "https://cdle.colorado.gov/sites/cdle/files/adopted_wage_protection_rules_7_ccr_1103-7_12.8.25.pdf";
const INFO_URL =
  "https://cdle.colorado.gov/sites/cdle/files/info_%233e_payment_of_earned_vacation_upon_separation_of_employment_05.29.2024_accessible.pdf";
const NO_PTO = "NONE";
const overtimeLabel = {
  COUNT: "Overtime hours earn PTO",
  EXCLUDE: "Overtime hours do not earn PTO",
  WEEK_40: "Up to 40 hours a week earn PTO",
} as const;
const exemptLabel = {
  NORMAL_WEEK: "Exempt staff earn on their normal week",
  CLOCKED: "Exempt staff earn on clocked hours",
  NONE: "Exempt staff do not earn PTO",
} as const;
const toOptions = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));
const optionalNumber = (value: string | boolean) =>
  value === "" ? null : Number(value);

interface NeedsSetupProps {
  notes: SetupNote[];
}
function NeedsSetup({ notes }: NeedsSetupProps) {
  if (notes.length === 0) return null;
  return (
    <section
      aria-label="PTO needs setup"
      className="space-y-2 rounded border border-destructive p-3 text-sm"
    >
      <h3 className="font-medium">Needs setup</h3>
      <ul className="list-disc space-y-1 pl-5">
        {notes.map((n) => (
          <li key={n.title + n.names.join()}>
            {n.title}
            {n.names.length > 0 ? (
              <>
                : <strong>{n.names.join(", ")}</strong>
              </>
            ) : (
              "."
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
interface GroupRowProps {
  group: PtoGroup;
}
function GroupRow({ group }: GroupRowProps) {
  const latest = group.rates[0];
  return (
    <li className="space-y-1 py-3 text-sm">
      <p className="font-medium">{group.name}</p>
      {group.rates.length === 0 && (
        <p className="text-destructive">Rate needs setup</p>
      )}
      {group.rates.map((r) => (
        <p key={r.effective_from} className="text-muted-foreground">
          From {formatDay(r.effective_from)}: {r.hours_per_hour} hours of PTO
          per hour worked,{" "}
          {r.cap_hours === null
            ? "limit needs setup"
            : `up to ${formatHours(r.cap_hours)} banked`}
        </p>
      ))}
      {latest && limitBelowYear(latest.hours_per_hour, latest.cap_hours) && (
        <p>
          Check this limit: a year of full-time work earns{" "}
          {formatHours(yearOfEarning(latest.hours_per_hour))}. Colorado’s rule
          names a limit of one year’s worth or more.
        </p>
      )}
    </li>
  );
}
interface PersonRowProps {
  setup: PtoSetupData;
  person: PtoPerson;
}
function PersonRow({ setup, person }: PersonRowProps) {
  const terms = personTerms(setup, person);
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
      {terms && <p className="text-muted-foreground">{terms}</p>}
      {person.gap && person.gap !== "RULE" && (
        <p className="text-destructive">Needs setup</p>
      )}
      {person.at_limit && !person.departure && (
        <p>
          At the limit
          {person.limit_since && ` since ${formatDay(person.limit_since)}`}.
          Earning starts again after PTO is used.
        </p>
      )}
      {person.departure && person.available > 0 && (
        <p className="text-destructive">
          Left {formatDay(person.departure.separated_on)}.{" "}
          {formatHours(person.available)} of unused PTO must be paid.
        </p>
      )}
      {person.departure?.booked_after && (
        <p className="text-destructive">
          Cancel PTO approved after the last day. Those hours are owed too.
        </p>
      )}
    </li>
  );
}
/** Manager setup for PTO earned by hours worked. */
export function PtoSetup() {
  const { session } = useAuth();
  const client = useQueryClient();
  const id = useId();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const query = useQuery({
    queryKey: ["workforce", "pto-setup", session?.user.id],
    queryFn: readPtoSetup,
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
      await ptoCommand(action, data, requestId);
      await refreshStaffFacts(client);
      return true;
    } finally {
      setPending(false);
    }
  }
  const d = query.data;
  const rule = d?.rules[0];
  const groups = d?.groups.map((g) => ({ value: g.id, label: g.name })) ?? [];
  const staff =
    d?.people
      .filter((p) => p.active && p.employment_type !== "OWNER")
      .map((p) => ({ value: p.staff_id, label: p.name ?? "Staff" })) ?? [];
  const owed = d?.people.filter((p) => p.departure && p.available > 0) ?? [];
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="space-y-4 rounded-xl border bg-card p-4"
    >
      <header className="space-y-1">
        <h2 id={`${id}-title`} className="font-display text-xl">
          PTO
        </h2>
        <p className="text-sm text-muted-foreground">
          Earned by hours worked, at the rate of each person’s PTO group. Earned
          PTO never expires, and unused PTO is paid when someone leaves.
        </p>
        <p className="flex flex-wrap gap-x-4 text-sm">
          <a
            className="inline-flex min-h-11 items-center underline"
            href={INFO_URL}
            target="_blank"
            rel="noreferrer"
          >
            Colorado guidance on earned vacation
          </a>
          <a
            className="inline-flex min-h-11 items-center underline"
            href={RULES_URL}
            target="_blank"
            rel="noreferrer"
          >
            Rule 2.17
          </a>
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
        <p role="status">Loading PTO setup…</p>
      ) : query.isError ? (
        <div role="alert" className="space-y-3">
          <p>{query.error.message}</p>
          <Button onClick={() => void query.refetch()}>Retry</Button>
        </div>
      ) : (
        d && (
          <>
            <NeedsSetup notes={setupNotes(d)} />
            {d.switch_on && (
              <div className="space-y-2 text-sm">
                <p>
                  {d.switch_on > d.today
                    ? `Monthly PTO ends and hourly earning starts on ${formatDay(d.switch_on)}. Balances carry over.`
                    : `Earned by hours worked since ${formatDay(d.switch_on)}.`}
                </p>
                <ul className="space-y-1">
                  {d.rules.map((r) => (
                    <li key={r.effective_from}>
                      From {formatDay(r.effective_from)}:{" "}
                      {overtimeLabel[r.overtime]}.{" "}
                      {r.exempt
                        ? `${exemptLabel[r.exempt]}.`
                        : "Exempt staff need setup."}
                    </li>
                  ))}
                </ul>
                <p>
                  Automatic earning: {d.state.active ? "On" : "Off"}
                  {d.state.last_run_at &&
                    ` · Last updated ${new Intl.DateTimeFormat("en-US", {
                      timeZone: "America/Denver",
                      dateStyle: "medium",
                      timeStyle: "short",
                    }).format(new Date(d.state.last_run_at))}`}
                </p>
                {d.state.active && !d.job_active && (
                  <p className="text-destructive">
                    PTO updates with the hourly sick leave job, which is not
                    running. Turn on automatic earning under Sick leave.
                  </p>
                )}
                {d.state.last_error && (
                  <p className="text-destructive">
                    The last automatic update failed: {d.state.last_error}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={pending}
                    onClick={() =>
                      void attempt(async () =>
                        (await togglePto(!d.state.active))
                          ? "Automatic PTO earning is on."
                          : "Automatic PTO earning is off.",
                      )
                    }
                  >
                    {d.state.active ? "Turn PTO off" : "Turn PTO on"}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      void attempt(async () => {
                        const { entries } = await runPto();
                        return entries === 0
                          ? "PTO is up to date."
                          : `${entries} PTO ${entries === 1 ? "entry" : "entries"} added.`;
                      })
                    }
                  >
                    Update PTO now
                  </Button>
                </div>
              </div>
            )}
            <div>
              <h3 className="font-medium">PTO groups</h3>
              {d.groups.length === 0 ? (
                <p className="text-sm">No groups yet. Add one below.</p>
              ) : (
                <ul className="divide-y">
                  {d.groups.map((g) => (
                    <GroupRow key={g.id} group={g} />
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="font-medium">Employees and PTO</h3>
              <ul className="divide-y">
                {d.people.map((p) => (
                  <PersonRow key={p.staff_id} setup={d} person={p} />
                ))}
              </ul>
            </div>
            <div className="grid items-start gap-4 md:grid-cols-2">
              <WorkforceForm
                title="Add a PTO group"
                pending={pending}
                fields={[{ name: "name", label: "Group name" }]}
                submit={(v, requestId) =>
                  save("group", { group_id: null, name: v.name }, requestId)
                }
              />
              {groups.length > 0 && (
                <WorkforceForm
                  title="PTO rate and limit"
                  description="At the limit, earning pauses until PTO is used. A lower limit never removes earned hours. Leave the limit blank if it is not decided; nobody in the group earns until it is set."
                  pending={pending}
                  fields={[
                    { name: "group_id", label: "PTO group", options: groups },
                    {
                      name: "effective_from",
                      label: "Rate starts on",
                      type: "date",
                    },
                    {
                      name: "hours_per_hour",
                      label: "PTO hours earned per hour worked",
                      type: "number",
                    },
                    {
                      name: "cap_hours",
                      label: "Most PTO hours banked, full time",
                      type: "number",
                      optional: true,
                    },
                  ]}
                  submit={(v, requestId) =>
                    save(
                      "rate",
                      {
                        group_id: v.group_id,
                        effective_from: v.effective_from,
                        hours_per_hour: Number(v.hours_per_hour),
                        cap_hours: optionalNumber(v.cap_hours),
                        version: versionOn(
                          d.groups.find((g) => g.id === v.group_id)?.rates,
                          v.effective_from,
                        ),
                      },
                      requestId,
                    )
                  }
                />
              )}
              <WorkforceForm
                title="Assign an employee"
                description="Part-time staff need their own limit. For full-time staff, leave it blank to use the group’s."
                pending={pending}
                fields={[
                  {
                    name: "staff_id",
                    label: "Employee for PTO",
                    options: staff,
                  },
                  {
                    name: "group_id",
                    label: "Assigned group",
                    options: [
                      ...groups,
                      { value: NO_PTO, label: "Does not earn PTO" },
                    ],
                  },
                  {
                    name: "effective_from",
                    label: "Assignment starts on",
                    type: "date",
                  },
                  {
                    name: "schedule",
                    label: "Schedule",
                    options: [
                      { value: "FULL", label: "Full time" },
                      { value: "PART", label: "Part time" },
                    ],
                  },
                  {
                    name: "cap_hours",
                    label: "Personal limit in hours",
                    type: "number",
                    optional: true,
                  },
                ]}
                submit={(v, requestId) =>
                  save(
                    "assign",
                    {
                      staff_id: v.staff_id,
                      group_id: v.group_id === NO_PTO ? null : v.group_id,
                      effective_from: v.effective_from,
                      part_time: v.schedule === "PART",
                      cap_hours: optionalNumber(v.cap_hours),
                      version: versionOn(
                        d.people.find((p) => p.staff_id === v.staff_id)
                          ?.assignments,
                        v.effective_from,
                      ),
                    },
                    requestId,
                  )
                }
              />
              <WorkforceForm
                key={`rule-${rule?.version ?? 0}`}
                title={rule ? "Change the PTO rule" : "Switch to hourly PTO"}
                description={
                  rule
                    ? "Until PTO is first counted, a new date moves the switch. After that, changes start on a date that is not counted yet."
                    : "Start on the first day of a month. Monthly PTO stops then, and balances carry over."
                }
                pending={pending}
                fields={[
                  {
                    name: "effective_from",
                    label: "Rule starts on",
                    type: "date",
                    value: rule?.effective_from,
                  },
                  {
                    name: "overtime",
                    label: "Overtime hours",
                    options: toOptions(overtimeLabel),
                    value: rule?.overtime,
                  },
                  {
                    name: "exempt",
                    label: "Salaried-exempt staff (blank = not decided)",
                    options: toOptions(exemptLabel),
                    optional: true,
                    value: rule?.exempt,
                  },
                  {
                    name: "allow_negative",
                    label: "PTO before it is earned",
                    options: [
                      { value: "no", label: "Not allowed" },
                      { value: "yes", label: "Allowed" },
                    ],
                    value: d.allow_negative ? "yes" : "no",
                  },
                ]}
                submit={(v, requestId) =>
                  save(
                    "rule",
                    {
                      version: rule?.version ?? 0,
                      effective_from: v.effective_from,
                      overtime: v.overtime,
                      exempt: v.exempt || null,
                      allow_negative: v.allow_negative === "yes",
                    },
                    requestId,
                  )
                }
              />
              <WorkforceForm
                key={`waiting-${d.state.waiting_days}`}
                title="PTO waiting period"
                description="Days after the PTO eligibility date before PTO can be used. PTO is still earned meanwhile. Enter 0 for none; blank means not decided, and nothing is blocked."
                pending={pending}
                fields={[
                  {
                    name: "days",
                    label: "Days to wait",
                    type: "number",
                    optional: true,
                    value: d.state.waiting_days,
                  },
                ]}
                submit={(v, requestId) =>
                  save("waiting", { days: optionalNumber(v.days) }, requestId)
                }
              />
              {owed.length > 0 && (
                <WorkforceForm
                  title="Record unused PTO as paid"
                  description="Pay it in the final paycheck first. It is due at once after a dismissal or layoff, and by the next regular payday after a resignation. Recording it here sets the balance to 0."
                  pending={pending}
                  button="Record payment"
                  fields={[
                    {
                      name: "separation_id",
                      label: "Employee who left",
                      options: owed.flatMap((p) =>
                        p.departure
                          ? [
                              {
                                value: p.departure.id,
                                label: `${p.name ?? "Staff"} · ${p.available} hours`,
                              },
                            ]
                          : [],
                      ),
                    },
                    {
                      name: "hours",
                      label: "PTO hours paid",
                      type: "number",
                    },
                  ]}
                  submit={(v, requestId) =>
                    save(
                      "payout",
                      {
                        separation_id: v.separation_id,
                        hours: Number(v.hours),
                      },
                      requestId,
                    )
                  }
                />
              )}
            </div>
          </>
        )
      )}
    </section>
  );
}
