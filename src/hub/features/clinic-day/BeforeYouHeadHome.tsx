import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { useAuth } from "@/hub/contexts/auth-context";
import { householdHref, patientHref } from "@/hub/features/patient-360/model";
import { formatDenverTime } from "@/hub/features/scheduling/time";
import { notInstalled } from "@/shared/clinic-settings-api";
import { readEndOfDay } from "./api";
import { endOfDayLines, type EndOfDayLine } from "./end-of-day-lines";

const paths = {
  invoice: (clientId: string) => householdHref(clientId, "billing", "invoices"),
  notes: (petId: string) => patientHref(petId, "medical", "soap"),
  time: formatDenverTime,
};

/** Shown on Home once the day's visits are finished. */
export function BeforeYouHeadHome() {
  const actor = useAuth().session?.user.id;
  const day = useQuery({
    // Under "today", so saves elsewhere refresh it.
    queryKey: ["today", "end-of-day", actor],
    enabled: !!actor,
    staleTime: 15_000,
    refetchInterval: 60_000,
    queryFn: () => readEndOfDay(actor!),
    retry: (failures, error) => !notInstalled(error) && failures < 1,
  });
  if (!actor || notInstalled(day.error)) return null;
  const lines = day.data && endOfDayLines(day.data, paths);
  return (
    <section aria-labelledby="before-home" className="rounded-2xl border border-border bg-card p-5 shadow-card">
      <h2 id="before-home" className="text-base font-semibold text-foreground">Before you head home</h2>
      {day.isError && !lines ? <LoadErrorState compact label="What is still open" onRetry={() => void day.refetch()} />
        : !lines ? <LoadingState compact label="Checking what is still open…" />
        : !lines.yours.length && !lines.practice.length ? <p className="mt-2 text-sm">Nothing is left open. Have a good evening.</p>
        : <>
          <LineList lines={lines.yours} />
          {lines.practice.length > 0 && <h3 className="mt-3 text-sm font-medium text-muted-foreground">Still open for the practice</h3>}
          <LineList lines={lines.practice} />
        </>}
    </section>
  );
}

interface LineListProps { lines: EndOfDayLine[] }
function LineList({ lines }: LineListProps) {
  if (!lines.length) return null;
  return (
    <ul className="mt-1 divide-y divide-border/60">
      {lines.map((line) => (
        <li key={line.key} className="flex flex-wrap items-center gap-x-3 py-1 text-sm">
          <span className="min-w-0 flex-1 basis-40">{line.text}</span>
          <span className="flex flex-wrap gap-x-3">
            {line.links.map((link, index) => (
              <Link key={`${link.path}:${index}`} to={link.path}
                className="inline-flex min-h-11 items-center font-semibold text-terracotta-dark underline-offset-2 hover:underline">{link.label}</Link>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}
