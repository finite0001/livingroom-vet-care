import { errorText } from "../errors";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { FileText } from "lucide-react";
import { NativeSelect } from "@/components/ui/native-select";
import { EmptyState } from "@/hub/components/shared/EmptyState";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { useAuth } from "@/hub/contexts/auth-context";
import { readDue, readLedger, readYearChecks } from "../due/api";
import { denverToday } from "../due/dates";
import { Card, Field } from "../due/ui";
import { Checks, ReturnDetail } from "./ReturnDetail";

async function loadYear(year: number) {
  const [due, ledger, next] = await Promise.all([readDue(), readLedger(year), readLedger(year + 1)]);
  return { tasks: due.filings.filter((f) => f.key.split(":")[1]?.startsWith(String(year))), problems: due.problems, filings: [...ledger.filings, ...next.filings] };
}

function YearCheck({ year }: { year: number }) {
  const query = useQuery({ queryKey: ["workforce", "payroll-filings", "year-check", year], queryFn: () => readYearChecks(year), retry: false });
  if (query.isPending) return <LoadingState label="Checking the year…" />;
  if (!query.data) return <LoadErrorState label="Year-end check" detail={errorText(query.error)} onRetry={() => void query.refetch()} />;
  const failed = query.data.filter((c) => !c.ok).length;
  return (
    <Card>
      <h2 className="font-display text-lg">Year-end check</h2>
      {query.data.length === 0 ? (
        <p className="text-sm">Nobody was paid in {year}.</p>
      ) : (
        <>
          <p className="text-sm font-medium">{failed === 0 ? "Wages agree across the federal, state and year-end forms." : `${failed} figures differ.`}</p>
          <Checks checks={query.data} />
        </>
      )}
    </Card>
  );
}

/** For pay managers. */
export default function FilingsPage() {
  const user = useAuth().session?.user.id;
  const [params, setParams] = useSearchParams();
  const today = denverToday();
  const thisYear = Number(today.slice(0, 4));
  const chosen = params.get("return") ?? "";
  // Early in a year the returns being filed are for the year before.
  const fallback = Number(/:(\d{4})/.exec(chosen)?.[1] ?? (today.slice(5, 7) === "01" ? thisYear - 1 : thisYear));
  const [year, setYear] = useState(fallback);
  const query = useQuery({ queryKey: ["workforce", "payroll-filings", user, year], queryFn: () => loadYear(year), enabled: Boolean(user) });
  const data = query.data;
  const tasks = data?.tasks ?? [];
  const filing = tasks.find((t) => t.key === chosen);
  return (
    <PageShell>
      <PageHeader title="Filings" description="The figures for each return, ready to copy, print or upload." />
      <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
        <Field label="Year">
          <NativeSelect value={year} onChange={(e) => { setYear(Number(e.target.value)); setParams({}); }}>
            {[thisYear, thisYear - 1].map((y) => <option key={y} value={y}>{y}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Return">
          <NativeSelect value={filing ? chosen : chosen === "tie-out" ? chosen : ""} onChange={(e) => setParams(e.target.value ? { return: e.target.value } : {})}>
            <option value="">Choose a return…</option>
            {tasks.map((t) => (
              <option key={t.key} value={t.key}>
                {t.form}, {t.periodLabel}{t.done ? " (filed)" : t.dueDate < today ? " (overdue)" : ""}
              </option>
            ))}
            <option value="tie-out">Year-end check</option>
          </NativeSelect>
        </Field>
      </div>
      {query.isPending ? (
        <LoadingState label="Loading filing figures…" />
      ) : query.isError || !data ? (
        <LoadErrorState label="Filing figures" detail={errorText(query.error)} onRetry={() => void query.refetch()} />
      ) : chosen === "tie-out" ? (
        <YearCheck year={year} />
      ) : filing ? (
        <ReturnDetail key={filing.key} year={year} filing={filing} filings={data.filings} today={today} />
      ) : (
        <EmptyState icon={FileText} title={tasks.length ? "Choose a return above" : "No returns yet"} description={tasks.length ? undefined : (data.problems[0]?.message ?? "Returns appear after the first payday of the year.")} />
      )}
    </PageShell>
  );
}
