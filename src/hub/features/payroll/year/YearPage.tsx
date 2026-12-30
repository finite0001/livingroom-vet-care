import { Button } from "@/components/ui/button";
import { errorText } from "../errors";
import { type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { niceDate } from "../due/dates";
import { paths } from "../setup/fields";
import { useLawFacts, useYear } from "./api";
import { Challenges } from "./Challenges";
import { CheckRow, FindingRow } from "./Checks";
import { ClinicItems } from "./ClinicItems";
import { plural, type YearView } from "./model";
import { SignOff, Signatures } from "./Signatures";

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 space-y-2">
      <h2 className="font-display text-lg">{title}</h2>
      {children}
    </section>
  );
}
function Closed({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="min-w-0 rounded-xl border bg-card" open={open}>
      <summary className="flex min-h-11 cursor-pointer items-center p-4 text-sm font-medium">{title}</summary>
      {children}
    </details>
  );
}
const rows = (view: YearView, entries: YearView["checked"]) => (
  <ul className="divide-y border-t">
    {entries.map((c) => <CheckRow key={c.key} view={view} check={c} />)}
  </ul>
);

function Year({ view }: { view: YearView }) {
  const law = useLawFacts(view.year);
  const names = new Map((law.data?.clinic?.exempt_w4s ?? []).map((x) => [x.staff_id, x.name]));
  return (
    <div className="max-w-3xl space-y-5">
      <p role="status" className={`font-display text-2xl ${view.ready ? "text-success" : "text-primary"}`}>{view.headline}</p>
      <Challenges view={view} law={law} />
      {law.error && <p className="text-sm text-muted-foreground">Reported changes could not be checked: {errorText(law.error)}</p>}
      <Closed title={`Checked automatically: ${plural(view.watched, "value")}`}>
        <p className="px-4 pb-4 text-sm text-muted-foreground">
          {view.watcherLastDeliveredOn ? `The automatic check last reported on ${niceDate(view.watcherLastDeliveredOn)}.` : "The automatic check has not reported yet."}
        </p>
      </Closed>
      {view.tables && view.openChecks > 0 && (
        <Group title={`Please check these (${view.openChecks})`}>
          <p className="text-sm">Open the official page. Is the number the system uses still right for {view.year}?</p>
          {view.groups.map((g, i) => (
            <Closed key={g.agency} title={`${g.agency} (${g.entries.length})`} open={i === 0}>
              {rows(view, g.entries)}
            </Closed>
          ))}
        </Group>
      )}
      {view.checked.length > 0 && <Closed title={`Already checked: ${view.checked.length}`}>{rows(view, view.checked)}</Closed>}
      <Group title="About the clinic">
        <ClinicItems view={view} names={names} />
      </Group>
      {view.findings.length > 0 && (
        <Group title={`Found by the automatic check (${view.findings.length})`}>
          <ul className="divide-y rounded-xl border bg-card">
            {view.findings.map((f) => <FindingRow key={f.id} finding={f} />)}
          </ul>
        </Group>
      )}
      <Group title="Sign off">
        <div className="space-y-3 rounded-xl border bg-card p-4">
          <Signatures view={view} />
          {view.signoffMissing && (
            <p className="text-sm text-muted-foreground">{view.signoffMissing.sentence} {view.signoffMissing.fix}</p>
          )}
          <SignOff view={view} />
        </div>
      </Group>
    </div>
  );
}

/** For pay managers and administrators. The accountant cannot reach this route and signs on their own page. */
export default function YearPage() {
  const raw = Number(useParams().year);
  const year = Number.isInteger(raw) && raw >= 2000 && raw <= 2100 ? raw : null;
  const query = useYear(year ?? 0, year !== null);
  return (
    <PageShell>
      <PageHeader title={year ? `Ready for ${year}` : "Tax year check"} description={<Button asChild variant="outline"><Link to={paths.setup}>Back to payroll setup</Link></Button>} />
      {year === null ? (
        <p>Choose a year from payroll setup.</p>
      ) : query.isPending ? (
        <LoadingState label="Loading the checklist…" />
      ) : query.isError ? (
        <LoadErrorState label="The checklist" detail={errorText(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        <Year key={year} view={query.data} />
      )}
    </PageShell>
  );
}
