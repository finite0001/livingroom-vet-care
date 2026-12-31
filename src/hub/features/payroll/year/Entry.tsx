// The ways into the yearly check: the payroll home, the setup checklist, the accountant's page and a refused pay run.
import { Button } from "@/components/ui/button";
import { errorText } from "../errors";
import { Link } from "react-router-dom";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { denverToday } from "../due/dates";
import { useYear, yearPath } from "./api";
import { refusedYear, yearNeedingAction, type YearView } from "./model";
import { SignOff, Signatures } from "./Signatures";

function useBothYears() {
  const today = denverToday();
  const year = Number(today.slice(0, 4));
  const now = useYear(year);
  const next = useYear(year + 1);
  return { today, now, next };
}

/** On the payroll home, only when someone has to act. Says nothing when it cannot tell; the setup row does. */
export function YearNotice() {
  const { today, now, next } = useBothYears();
  const view = yearNeedingAction([now.data, next.data].filter((v): v is YearView => !!v), today);
  if (!view) return null;
  return (
    <Link to={yearPath(view.year)} className="flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-xl border border-warning bg-card p-4">
      <span className="font-medium">Get ready for {view.year}</span>
      <span className="text-sm">{view.headline}</span>
    </Link>
  );
}

/** One row of the setup checklist. */
export function YearCheckRow() {
  const { today, now, next } = useBothYears();
  const views = [now.data, next.data].filter((v): v is YearView => !!v);
  const view = yearNeedingAction(views, today) ?? views.filter((v) => v.ready).at(-1) ?? null;
  const year = view?.year ?? Number(today.slice(0, 4)) + 1;
  const status = view?.headline ?? (now.isPending || next.isPending ? "Checking…" : "Could not check");
  return (
    <li>
      <Link to={yearPath(year)} className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 p-4 hover:bg-muted/50">
        <span className="min-w-0 flex-[1_1_14rem]">
          <span className="block font-medium">Tax year check</span>
          <span className="block text-sm text-muted-foreground">Two people confirm the tax numbers each year.</span>
        </span>
        <span className={view?.ready ? "text-sm font-medium text-success" : "text-sm font-medium text-primary"}>{status}</span>
      </Link>
    </li>
  );
}

function AccountantYear({ year, manager }: { year: number; manager: boolean }) {
  const query = useYear(year);
  if (query.isPending) return <LoadingState compact label={`Loading ${year}…`} />;
  if (query.isError)
    return <LoadErrorState compact label={`The ${year} check`} detail={errorText(query.error)} onRetry={() => void query.refetch()} />;
  const view = query.data;
  const reviewed = view.reviewed;
  return (
    <section aria-label={`${year} tax year check`} className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
      <h3 className="font-medium">{view.headline}</h3>
      <Signatures view={view} />
      {reviewed.length > 0 && (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm">What was checked ({reviewed.length})</summary>
          <ul className="space-y-1 text-sm">
            {reviewed.map((c) => (
              <li key={c.key} className="break-words">
                <Button asChild variant="outline"><a href={c.sourceUrl} target="_blank" rel="noopener noreferrer">{c.name}</a></Button>: {c.done ? "still correct" : "still open"} ({c.review!.by})
              </li>
            ))}
          </ul>
        </details>
      )}
      {!manager ? <SignOff view={view} /> : <Link className="inline-flex min-h-11 items-center text-sm underline" to={yearPath(year)}>Open the {year} checklist</Link>}
    </section>
  );
}

/** On the accountant's page. Read only, except the accountant's own signature. */
export function TaxYearChecks({ manager }: { manager: boolean }) {
  const year = Number(denverToday().slice(0, 4));
  return (
    <section aria-label="Tax year checks" className="space-y-3">
      <h2 className="font-display text-lg">Tax year checks</h2>
      <AccountantYear year={year + 1} manager={manager} />
      <AccountantYear year={year} manager={manager} />
    </section>
  );
}

/** Under a refusal: where to go when the year is not signed. */
export function YearFixLink({ message }: { message: string }) {
  const year = refusedYear(message);
  if (!year) return null;
  return <Link className="font-medium underline" to={yearPath(year)}>Get ready for {year}</Link>;
}
