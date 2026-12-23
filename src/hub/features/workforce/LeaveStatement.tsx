import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { readLeaveStatement } from "./leave-api";
import {
  entryLabel,
  formatDay,
  formatHours,
  formatSigned,
  lapsedHours,
  leaveKindLabel,
  ptoSentences,
  sickProgress,
  type LeaveAccount,
  type LeaveStatementData,
} from "./leave-model";

interface AccountCardProps {
  account: LeaveAccount;
  statement: LeaveStatementData;
}
function AccountCard({ account, statement }: AccountCardProps) {
  const past = statement.year < statement.this_year;
  const lapsed = lapsedHours(account);
  const other = Math.round((account.other + lapsed) * 10000) / 10000;
  const label = leaveKindLabel[account.kind];
  const progress =
    account.kind === "SICK" && statement.sick && !past
      ? sickProgress(statement.sick, account.earned)
      : undefined;
  const rows: [string, number][] = [
    [`Carried over from ${statement.year - 1}`, account.carried_over],
    [past ? `Earned in ${statement.year}` : "Earned this year", account.earned],
    ...(other !== 0
      ? ([["Opening balance and other changes", other]] as [string, number][])
      : []),
    [past ? `Used in ${statement.year}` : "Used this year", account.used],
    ...(lapsed !== 0
      ? ([["Over the carryover limit, not kept", lapsed]] as [string, number][])
      : []),
    ...(account.scheduled !== 0
      ? ([["Approved for later", account.scheduled]] as [string, number][])
      : []),
  ];
  return (
    <article className="space-y-4 rounded-xl border bg-card p-4 shadow-soft">
      <header>
        <h3 className="font-display text-lg">{label}</h3>
        <p className="font-display text-2xl">
          {formatHours(account.available)}
        </p>
        <p className="text-sm text-muted-foreground">
          {past ? `Left at the end of ${statement.year}` : "Available now"}
        </p>
      </header>
      <dl className="divide-y text-sm">
        {rows.map(([term, hours]) => (
          <div key={term} className="flex justify-between gap-4 py-2">
            <dt>{term}</dt>
            <dd className="whitespace-nowrap font-medium tabular-nums">
              {formatHours(hours)}
            </dd>
          </div>
        ))}
      </dl>
      {account.kind === "SICK" && statement.sick && (
        <p className="text-sm text-muted-foreground">
          You earn 1 hour for every {statement.sick.worked_per_hour} hours
          worked, up to {formatHours(statement.sick.yearly_cap)} a year. Up to{" "}
          {formatHours(statement.sick.carryover_hours)} carry over.
          {progress === null &&
            " You have earned the full amount for this year."}
          {typeof progress === "number" &&
            ` ${formatHours(statement.sick.counted_hours)} counted so far; about ${formatHours(progress)} of work until the next full hour.`}
        </p>
      )}
      {account.kind === "PTO" && ptoSentences(statement).length > 0 && (
        <p className="text-sm text-muted-foreground">
          {ptoSentences(statement).join(" ")}
        </p>
      )}
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium underline">
          {label} entries ({account.entries.length})
        </summary>
        {account.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No entries in {statement.year}.
          </p>
        ) : (
          <ul className="divide-y text-sm">
            {account.entries.map((entry) => (
              <li key={entry.id} className="flex justify-between gap-4 py-2">
                <div className="min-w-0">
                  <p>
                    {formatDay(entry.date)} ·{" "}
                    {entryLabel(entry, statement.today)}
                  </p>
                  <p className="break-words text-muted-foreground">
                    {entry.note}
                  </p>
                </div>
                <p className="whitespace-nowrap font-medium tabular-nums">
                  {formatSigned(entry.hours)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </details>
    </article>
  );
}
/** Earned, used, carried over and available leave with the dated entries behind each number. */
export function LeaveStatement() {
  const { session } = useAuth();
  const id = useId();
  const [staffId, setStaffId] = useState<string | null>(null);
  const [year, setYear] = useState<number | null>(null);
  const query = useQuery({
    queryKey: ["workforce", "leave-statement", session?.user.id, staffId, year],
    queryFn: () => readLeaveStatement(staffId, year),
    enabled: Boolean(session?.user.id),
    // Keep the pickers in place while another person or year loads; the figures below are hidden meanwhile.
    placeholderData: (previous) => previous,
  });
  const d = query.data;
  const own = !staffId || staffId === session?.user.id;
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-4">
      <h2 id={`${id}-title`} className="font-display text-xl">
        {own ? "My leave statement" : "Leave statement"}
      </h2>
      {d && (
        <div className="flex flex-wrap gap-3">
          {d.can_manage && (
            <label className="text-sm">
              Employee
              <select
                className="mt-1 block h-11 min-w-48 rounded-md border bg-background px-3"
                value={staffId ?? session?.user.id ?? ""}
                onChange={(e) => {
                  setStaffId(e.target.value);
                  setYear(null);
                }}
              >
                {d.staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id === session?.user.id
                      ? `${s.name ?? "Me"} (me)`
                      : (s.name ?? "Staff")}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="text-sm">
            Year
            <select
              className="mt-1 block h-11 rounded-md border bg-background px-3"
              value={year ?? d.this_year}
              onChange={(e) => setYear(Number(e.target.value))}
            >
              {[0, 1, 2, 3].map((back) => (
                <option key={back} value={d.this_year - back}>
                  {d.this_year - back}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {query.isError ? (
        <div role="alert" className="space-y-3 rounded-xl border p-4">
          <p>{query.error.message}</p>
          <Button onClick={() => void query.refetch()}>Retry</Button>
        </div>
      ) : !d || query.isPlaceholderData ? (
        <p role="status">Loading leave statement…</p>
      ) : d.accounts.length === 0 ? (
        <p className="rounded-xl border bg-card p-4 text-sm">
          No leave account is set up yet. A manager can add one under Policies &
          setup.
        </p>
      ) : (
        <div className="grid items-start gap-4 md:grid-cols-2">
          {d.accounts.map((account) => (
            <AccountCard key={account.kind} account={account} statement={d} />
          ))}
        </div>
      )}
    </section>
  );
}
