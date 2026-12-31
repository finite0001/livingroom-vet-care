import { errorText } from "../errors";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ROUTES } from "../run/model";
import { useQueries, useQuery } from "@tanstack/react-query";
import { BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/hub/components/shared/EmptyState";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { useAuth } from "@/hub/contexts/auth-context";
import { readLedger, readLiabilities, readStubs } from "../due/api";
import { denverToday, niceDate } from "../due/dates";
import { agencyName } from "../due/model";
import { standing, type Deposit, type LiabilityRow } from "../due/reads";
import { Card, Field, Table } from "../due/ui";
import { money } from "../model";
import { readPayments } from "./api";
import { EntryPanel } from "./EntryPanel";
import { clearing, owedAndPaid, runKindName, runsFrom, type Run } from "./model";

async function loadBooks(year: number) {
  const [stubs, liabilities, ledger, next] = await Promise.all([readStubs(year), readLiabilities(year), readLedger(year), readLedger(year + 1)]);
  // Next year's ledger can hold payments for late paydays of this year.
  return { runs: runsFrom(stubs), liabilities, deposits: [...ledger.deposits, ...next.deposits] };
}

interface EntryListProps {
  runs: Run[];
  deposits: Deposit[];
}
function EntryList({ runs, deposits }: EntryListProps) {
  const [open, setOpen] = useState("");
  const rows = [
    ...runs.map((r) => ({ key: r.id, date: r.payday, text: `${runKindName(r.kind)}, paid ${niceDate(r.payday)}, ${r.people} ${r.people === 1 ? "person" : "people"}`, source: { runId: r.id } as const })),
    ...standing(deposits).map((d) => ({
      key: d.id,
      date: d.paid_on,
      text: `Tax payment of ${money(d.amount_cents)} to ${agencyName(d.agency)}, ${niceDate(d.paid_on)}`,
      source: { depositId: d.id } as const,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));
  if (rows.length === 0) return <EmptyState icon={BookOpen} title="Nothing for the books yet" description="Pay runs and tax payments appear here." />;
  return (
    <ul className="space-y-2">
      {rows.map((row) => (
        <li key={row.key} className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 flex-[1_1_14rem] text-sm">{row.text}</p>
            <Button type="button" variant="outline" aria-expanded={open === row.key} onClick={() => setOpen(open === row.key ? "" : row.key)}>
              {open === row.key ? "Close" : "Show accounting file"}
            </Button>
          </div>
          {open === row.key && <EntryPanel source={row.source} />}
        </li>
      ))}
    </ul>
  );
}

function Clearing({ runs }: { runs: Run[] }) {
  const user = useAuth().session?.user.id;
  const queries = useQueries({
    queries: runs.map((r) => ({ queryKey: ["workforce", "payroll-books", user, "payments", r.id], queryFn: () => readPayments(r.id) })),
  });
  if (queries.some((q) => q.isPending)) return <LoadingState compact label="Loading payments…" />;
  const failed = queries.find((q) => q.isError);
  if (failed) return <LoadErrorState compact label="Payments" detail={errorText(failed.error)} onRetry={() => queries.forEach((q) => void q.refetch())} />;
  const rows = runs.map((r, i) => ({ run: r, ...clearing(r, queries[i].data ?? []) }));
  const open = rows.filter((r) => r.leftCents !== 0).length;
  return (
    <Card>
      <h2 className="font-display text-lg">Did everyone get paid?</h2>
      <p className="text-sm">{open === 0 ? "Yes. Every payday is covered by payment files and checks." : `${open} ${open === 1 ? "payday is" : "paydays are"} not fully paid yet.`}</p>
      {open > 0 && (
        <div className="flex flex-wrap gap-2">
          {rows.filter((r) => r.leftCents !== 0).map((r) => (
            <Button key={r.run.id} asChild variant="outline">
              <Link to={ROUTES.run(r.run.id)}>Check the {niceDate(r.run.payday)} payments</Link>
            </Button>
          ))}
        </div>
      )}
      <Table
        label="Take-home pay by payday"
        headers={["Payday", "Owed", "In payment files and checks", "Left"]}
        rows={rows.map((r) => [niceDate(r.run.payday), money(r.owedCents), money(r.paidCents), <strong key="l">{money(r.leftCents)}</strong>])}
      />
    </Card>
  );
}

function Liabilities({ liabilities, deposits }: { liabilities: LiabilityRow[]; deposits: Deposit[] }) {
  const quarters = new Set(liabilities.map((l) => l.payday).map((d) => `${d.slice(0, 4)}-Q${Math.ceil(Number(d.slice(5, 7)) / 3)}`));
  const rows = owedAndPaid(liabilities, deposits).filter((r) => quarters.has(r.period));
  return (
    <Card>
      <h2 className="font-display text-lg">Tax owed and paid</h2>
      {rows.length === 0 ? (
        <p className="text-sm">No tax is owed yet.</p>
      ) : (
        <Table
          label="Tax owed and paid"
          headers={["Quarter", "Agency", "Owed", "Paid", "Still owed"]}
          rows={rows.map((r) => [r.period, agencyName(r.agency), money(r.accruedCents), money(r.depositedCents), <strong key="o">{money(r.outstandingCents)}</strong>])}
        />
      )}
      <p className="text-sm text-muted-foreground">A negative amount means more was paid than the paychecks owe.</p>
    </Card>
  );
}

/** For pay managers. */
export default function BooksPage() {
  const user = useAuth().session?.user.id;
  const thisYear = Number(denverToday().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const query = useQuery({ queryKey: ["workforce", "payroll-books", user, year], queryFn: () => loadBooks(year), enabled: Boolean(user) });
  return (
    <PageShell>
      <PageHeader title="Books" description="The accounting files to put in QuickBooks, and whether everyone got paid." />
      <div className="max-w-40">
        <Field label="Year">
          <NativeSelect value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {[thisYear + 1, thisYear, thisYear - 1, thisYear - 2].map((y) => <option key={y} value={y}>{y}</option>)}
          </NativeSelect>
        </Field>
      </div>
      {query.isPending ? (
        <LoadingState label="Loading the books…" />
      ) : query.isError ? (
        <LoadErrorState label="The books" detail={errorText(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        <Tabs defaultValue="entries">
          <TabsList>
            <TabsTrigger value="entries">Entries</TabsTrigger>
            <TabsTrigger value="clearing">Did everyone get paid?</TabsTrigger>
            <TabsTrigger value="tax">Tax owed</TabsTrigger>
          </TabsList>
          <TabsContent value="entries"><EntryList runs={query.data.runs} deposits={query.data.deposits} /></TabsContent>
          <TabsContent value="clearing"><Clearing runs={query.data.runs} /></TabsContent>
          <TabsContent value="tax"><Liabilities liabilities={query.data.liabilities} deposits={query.data.deposits} /></TabsContent>
        </Tabs>
      )}
    </PageShell>
  );
}
