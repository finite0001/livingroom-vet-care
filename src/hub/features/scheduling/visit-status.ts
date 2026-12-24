import type { Tables } from "@/integrations/supabase/types";
import type { StatusTone } from "../../components/shared/StatusChip";

export type VisitStatus = Tables<"appointments">["status"];

interface VisitStatusMeta {
  label: string;
  tone: StatusTone;
  /** Closed visits can't change again; the database refuses it. */
  closed: boolean;
}

/** The one place for visit status names, colors and which ones are final. */
export const visitStatuses: Record<VisitStatus, VisitStatusMeta> = {
  // Booked, awaiting the client.
  SCHEDULED: { label: "Booked", tone: "info", closed: false },
  // CONFIRMED means checked in: the visit that is happening.
  // A client saying they will come is recorded separately (ClientConfirmation).
  CONFIRMED: { label: "Checked in", tone: "terracotta", closed: false },
  COMPLETED: { label: "Completed", tone: "success", closed: true },
  CANCELLED: { label: "Cancelled", tone: "destructive", closed: true },
  NO_SHOW: { label: "No show", tone: "warning", closed: true },
};

interface VisitAction {
  /** Button wording where space is short, such as a list row. */
  label: string;
  /** Button wording where the visit is the only one in view. */
  fullLabel: string;
  /** Said once it is saved. */
  done: string;
}

/** Wording for changing a visit's status, used by Home, Schedule, the More menu and the booking form. */
export const visitActions: Record<Exclude<VisitStatus, "SCHEDULED">, VisitAction> = {
  CONFIRMED: { label: "Check in", fullLabel: "Check in for this visit", done: "Checked in" },
  COMPLETED: { label: "Complete", fullLabel: "Complete visit", done: "Visit completed" },
  CANCELLED: { label: "Cancel visit", fullLabel: "Cancel visit", done: "Visit cancelled" },
  NO_SHOW: { label: "Mark no-show", fullLabel: "Mark no-show", done: "Marked no-show" },
};

interface CountedVisit {
  status: VisitStatus;
  visit_type: string;
}

export const isOpenVisit = (visit: Pick<CountedVisit, "status">) => !visitStatuses[visit.status].closed;
export const didNotHappen = (visit: Pick<CountedVisit, "status">) =>
  visit.status === "CANCELLED" || visit.status === "NO_SHOW";

/** The one count of a day's visits. Cancelled and no-show visits are never counted as visits. */
export function countVisits(visits: CountedVisit[]) {
  const kept = visits.filter((visit) => !didNotHappen(visit));
  return {
    visits: kept.length,
    housecalls: kept.filter((visit) => visit.visit_type === "housecall").length,
    open: kept.filter(isOpenVisit).length,
    missed: visits.length - kept.length,
  };
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** "7 visits · 1 house call · 2 cancelled or no-show" */
export function daySummary(visits: CountedVisit[]): string {
  if (!visits.length) return "Nothing scheduled";
  const count = countVisits(visits);
  return [
    plural(count.visits, "visit"),
    plural(count.housecalls, "house call"),
    count.missed ? `${count.missed} cancelled or no-show` : "",
  ].filter(Boolean).join(" · ");
}

/** "7 visits today, 5 still to go" */
export function todaySummary(visits: CountedVisit[]): string {
  const count = countVisits(visits);
  if (!count.visits) return "No visits on the books today";
  const total = `${plural(count.visits, "visit")} today`;
  if (!count.open) return `${total}, all done`;
  return count.open === count.visits ? total : `${total}, ${count.open} still to go`;
}
