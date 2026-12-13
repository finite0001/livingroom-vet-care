import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, CalendarDays, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AuthorizationTime } from "@/shared/ProcedureAuthorizationDocument";
import { denverCalendarDay } from "../care-reminders/date-tools";
import { VisitFormDelivery } from "../procedures/VisitFormDelivery";
import { readFormVisits } from "./api";
import { matchingVisits, throughDay, visitLabels, type LibraryVisit } from "./visits";

interface Props { actor: string }
interface VisitProps { visit: LibraryVisit; onClose(): void }
const selectClass = "h-11 w-full rounded-md border border-input bg-background px-3 text-base md:text-sm";

function ReviewVisit({ visit, onClose }: VisitProps) {
  return <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="outline" type="button" onClick={onClose}>
        <ArrowLeft aria-hidden="true" />Back to visits
      </Button>
      <Link className="inline-flex min-h-11 items-center gap-2 text-sm text-primary underline"
        to={`/hub/schedule?date=${denverCalendarDay(visit.scheduled_at)}#appointment-${visit.appointment_id}`}>
        <CalendarDays className="size-4" aria-hidden="true" />Find in schedule
      </Link>
    </div>
    <div>
      <h2 className="font-display text-xl">{visit.patient_name}</h2>
      <p className="text-sm text-muted-foreground">{visit.owner_name} · <AuthorizationTime value={visit.scheduled_at} /></p>
    </div>
    <VisitFormDelivery appointmentId={visit.appointment_id} petId={visit.pet_id} clientId={visit.client_id} />
  </div>;
}

export function FormVisits({ actor }: Props) {
  const [start, setStart] = useState(() => denverCalendarDay());
  const [days, setDays] = useState(7);
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState<LibraryVisit | null>(null);
  const end = throughDay(start, days);
  const visits = useQuery({
    queryKey: ["procedure-form-visits", actor, start, end],
    queryFn: () => readFormVisits(actor, start, end!),
    enabled: Boolean(end), retry: false, gcTime: 0, refetchInterval: 30_000,
  });
  const rows = matchingVisits(visits.data ?? [], search, filter);
  const current = selection && visits.data?.find(row => row.appointment_id === selection.appointment_id &&
    row.pet_id === selection.pet_id && row.client_id === selection.client_id && row.scheduled_at === selection.scheduled_at);

  if (selection && current && !visits.isError) {
    return <ReviewVisit visit={current} onClose={() => setSelection(null)} />;
  }
  if (selection) return <div className="space-y-3 text-sm">
    <p role="alert">We couldn’t confirm the same visit. Return to the list and check the schedule before sending anything.</p>
    <Button type="button" variant="outline" onClick={() => setSelection(null)}>Back to visits</Button>
  </div>;

  return <section className="min-w-0 space-y-4 text-sm" aria-label="Visit signatures">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div className="space-y-1">
        <h2 className="font-display text-xl">Visit signatures</h2>
        <p className="max-w-2xl text-muted-foreground">
          Open a scheduled visit to verify the signer, issue a private link or check a decision.
          Texting requires a separate recipient and permission check.
        </p>
      </div>
      <Button type="button" variant="outline" disabled={!end || visits.isFetching} onClick={() => void visits.refetch()}>
        <RefreshCw aria-hidden="true" />Refresh visits
      </Button>
    </header>
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <label className="min-w-0 space-y-1 font-medium">
        <span>Start date (Mountain time)</span>
        <Input type="date" min="1900-01-01" max="9999-11-30" className="h-11 min-w-0" value={start}
          onChange={e => setStart(e.target.value)} />
      </label>
      <label className="min-w-0 space-y-1 font-medium">
        <span>Period</span>
        <select value={days} className={selectClass} onChange={e => setDays(Number(e.target.value))}>
          <option value="1">One day</option><option value="7">7 days</option><option value="31">31 days</option>
        </select>
      </label>
      <label className="min-w-0 space-y-1 font-medium">
        <span>Signature status</span>
        <select className={selectClass} value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="">All statuses</option><option value="needed">Signature needed</option>
          <option value="pending">Awaiting signature</option><option value="approved">Approved</option>
          <option value="changed">Changed since issue</option><option value="review">Needs review</option>
        </select>
      </label>
      <label className="min-w-0 space-y-1 font-medium">
        <span>Find a visit</span>
        <Input type="search" autoComplete="off" value={search} placeholder="Pet, owner or procedure"
          className="h-11" onChange={e => setSearch(e.target.value)} />
      </label>
    </div>
    {!end ? <p role="alert">Choose a valid start date.</p> :
      visits.isPending ? <p role="status">Checking visit signatures…</p> :
      visits.isError ? <p role="alert">Visit signatures are unavailable. Refresh visits to try again.</p> :
      rows.length === 0 ? <p role="status" className="rounded-xl border border-dashed p-6 text-muted-foreground">
        {visits.data.length ? "No visits match these filters." : "No scheduled visits need a form in this period. Check the date or review form assignments under By procedure."}
      </p> :
      <ul className="divide-y rounded-xl border bg-card">
        {rows.map(row => <li key={row.appointment_id} className="min-w-0 p-4">
          <div className="grid min-w-0 gap-3 md:grid-cols-[1fr_1.3fr_auto] md:items-center">
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <h3 className="text-base font-semibold">{row.patient_name}</h3>
              <p>{row.owner_name}</p>
              <p className="text-muted-foreground"><AuthorizationTime value={row.scheduled_at} /></p>
            </div>
            <ul className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
              {row.procedures.map(p => <li key={p.id}>
                {p.name} · Form v{p.revision}
                <span className="block font-medium">{visitLabels[p.status]}</span>
              </li>)}
            </ul>
            <Button type="button" className="min-h-11" variant="outline" onClick={() => setSelection(row)}
              aria-label={`Open visit for ${row.patient_name} with ${row.owner_name}`}>
              Open visit<ArrowRight aria-hidden="true" />
            </Button>
          </div>
        </li>)}
      </ul>}
  </section>;
}
