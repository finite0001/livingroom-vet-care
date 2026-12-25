import { PageTitle } from "@/hub/components/shared/PageTitle";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ClipboardList, PawPrint, Settings } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { pageName } from "@/hub/components/layout/nav-items";
import { useAuth } from "@/hub/contexts/auth-context";
import { formatDateTime, formatDay, patientHref } from "../patient-360/model";
import { PharmacyQueue } from "./PharmacyQueue";
import { PharmacyActions } from "./PharmacyActions";
import { DestinationSummary } from "./PharmacyDestination";
import { readRoute } from "./api";
import { RecordDetails } from "../controlled-drugs/RecordDetails";
import { prescriptionStatus, signedAllowance } from "../prescriptions/labels";
import {
  destinationCurrent, followUpRequired, parseTarget, pharmacyBase, pharmacyPath, stageLabel, type PharmacyRoute, type Stage, type Target,
} from "./model";

export default function PharmacyPage() {
  const { session, hasRole } = useAuth();
  const actor = session?.user.id;
  const [params] = useSearchParams();
  const target = parseTarget(params);
  const detail = ["order", "pet", "client"].some(k => params.has(k));
  if (!actor) return null;
  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 p-4 md:p-6">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <PageTitle path="/hub/tools/pharmacies" />
          <div className="flex flex-wrap gap-2">
            {!detail && hasRole("ADMIN") && <Button variant="outline" asChild>
              <Link to="/hub/settings#pharmacy-portals"><Settings aria-hidden="true" /> Pharmacy settings</Link>
            </Button>}
            <Button variant="outline" asChild>
              {detail ? <Link to={pharmacyBase}><ArrowLeft aria-hidden="true" /> All pharmacy orders</Link>
                : <Link to="/hub/tools/refills"><ClipboardList aria-hidden="true" /> {pageName("/hub/tools/refills")}</Link>}
            </Button>
          </div>
        </div>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
          Prepare and track signed prescriptions for outside pharmacies. Complete delivery in the pharmacy portal or by the agreed method. Direct sending from this app is off.
        </p>
      </header>
      {!detail ? <PharmacyQueue key={actor} actor={actor} />
        : target ? <Order key={actor + params.toString()} actor={actor} target={target} />
        : <p role="alert">This order link is incomplete. Choose the signed prescription from the worklist.</p>}
    </div>
  );
}

function Order({ actor, target }: { actor: string; target: Target }) {
  const cache = useQueryClient();
  const [saved, setSaved] = useState<Stage | null>(null);
  const order = useQuery({
    queryKey: ["pharmacy-route", actor, target.authorization_id, target.pet_id, target.client_id],
    queryFn: () => readRoute(actor, target),
    retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  function refresh(stage: Stage | null) {
    setSaved(stage);
    void cache.invalidateQueries({ queryKey: ["pharmacy-work", actor] });
    void order.refetch();
  }
  if (order.isPending || order.isFetching || order.isPaused) {
    return <LoadingState rows={2} compact={order.isPaused}
      label={order.isPaused ? "Waiting for connection…" : "Checking signed order and current pharmacy history…"} />;
  }
  if (order.isError) {
    return <LoadErrorState compact label="Current pharmacy order" onRetry={() => refresh(saved)}
      detail={saved ? "Your change was saved. Refresh to see the latest history before continuing."
        : "Check your access and the signed order. Refresh before taking action."} />;
  }
  const r = order.data;
  const latest = r.events[0];
  const a = r.artifact;
  const needsChoice = latest?.stage === "prepared" && !destinationCurrent(latest.destination, r.portals);
  return (
    <div className="grid min-w-0 gap-4 [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:items-start">
      <section aria-label="Signed order" className="min-w-0 space-y-3 rounded-2xl border bg-card p-4 shadow-sm md:p-5">
        <div>
          <h2 className="font-display text-xl">{a.patient.name} · {a.patient.species}</h2>
          <p className="text-sm text-muted-foreground">{a.household.name}</p>
        </div>
        <div className="space-y-1 border-y py-3 text-sm">
          <p className="text-base font-semibold">{a.medication.name} · {a.medication.strength}</p>
          <p>{a.medication.form} · {a.medication.route}</p>
          <p className="whitespace-pre-wrap py-1">{a.medication.directions}</p>
          <p>{signedAllowance(a.quantity_per_fill, a.unit, a.refills_authorized)}</p>
        </div>
        <div className="space-y-1 text-sm">
          <p>{formatDay(a.starts_on)} through {formatDay(a.expires_on)}</p>
          <p>Signed by {a.signature_name} · {formatDateTime(a.signed_at)}</p>
          <RecordDetails items={[{ label: "Prescription ID", value: r.authorization_id }]} />
        </div>
        <Button variant="outline" asChild>
          <Link to={patientHref(r.pet_id, "medical", "prescriptions")}><PawPrint aria-hidden="true" /> Patient prescriptions</Link>
        </Button>
      </section>
      <section aria-label="Pharmacy handoff" className="min-w-0 space-y-4 rounded-2xl border bg-card p-4 shadow-sm md:p-5">
        <h2 className="font-display text-xl">
          {r.state !== "active" ? "Order: " + prescriptionStatus(r.state).toLowerCase() : needsChoice ? "Choose an available pharmacy" : stageLabel(latest?.stage ?? null, latest?.destination.provider)}
        </h2>
        {saved && <p role="status" className="text-sm font-medium">Practice record updated.</p>}
        {latest && <DestinationSummary destination={latest.destination} />}
        <RouteNotice route={r} />
        <PharmacyActions key={latest?.id ?? "initial"} route={r} onSaved={refresh} onRefresh={() => refresh(null)} />
      </section>
      <section aria-label="Pharmacy history" className="min-w-0 space-y-3 lg:col-span-2">
        <h2 className="font-display text-lg">Pharmacy history</h2>
        <p className="text-sm text-muted-foreground">
          Staff record these events. Pharmacy receipt, printing and client copies do not confirm a fill.
        </p>
        {!latest ? <p className="text-sm">No handoff recorded.</p> :
          <ol className="divide-y rounded-xl border bg-card text-sm">
            {r.events.map((event, index) =>
              <li key={event.id} className="grid min-w-0 gap-2 p-4 md:grid-cols-2">
                <div className="space-y-1">
                  <p className="font-medium">{stageLabel(event.stage, event.destination.provider)}</p>
                  <p className="text-xs text-muted-foreground">{event.actor_name ?? "Name not recorded"} · {formatDateTime(event.created_at)}</p>
                  {event.note && <p className="whitespace-pre-wrap">{event.note}</p>}
                  {!event.actor_name && <RecordDetails items={[{ label: "Staff ID", value: event.actor_id }]} />}
                  {event.stage === "submitted" && r.events[index + 1]?.stage === "prepared" && <p>Prior submission recorded. Veterinarian verified a noncontrolled medication.</p>}
                  {event.stage === "in_progress" && <p>Veterinarian verified a noncontrolled medication.</p>}
                </div>
                <DestinationSummary destination={event.destination} />
              </li>)}
          </ol>}
      </section>
    </div>
  );
}

function RouteNotice({ route: r }: { route: PharmacyRoute }) {
  const stage = r.events[0]?.stage;
  if (r.blocked_by) {
    return (
      <div className="space-y-2 text-sm">
        <p role="alert" className="text-clinical-alert">An earlier prescription may still be at the pharmacy. Confirm its outcome before starting another handoff.</p>
        <Link className="font-medium underline" to={pharmacyPath(r.blocked_by, r.pet_id, r.client_id)}>Review earlier order</Link>
      </div>
    );
  }
  if (r.state !== "active") {
    return (
      <div className="space-y-2 text-sm">
        {r.state === "future" ? <p>Handoff becomes available on the start date.</p>
          : followUpRequired(r) ? <p role="alert" className="text-clinical-alert">
            Contact the pharmacy now. Changing a chart does not withdraw an outside order. Have a currently authorized veterinarian record the outcome.
          </p> : <p>This order is closed to new submissions.</p>}
        {r.replacement_id &&
          <Link className="font-medium underline" to={pharmacyPath(r.replacement_id, r.pet_id, r.client_id)}>Review replacement</Link>}
      </div>
    );
  }
  if ((stage === "prepared" || stage === "in_progress") && !destinationCurrent(r.events[0].destination, r.portals)) {
    return <p role="alert" className="text-sm text-clinical-alert">
      {stage === "prepared" ? "Portal access changed. Choose a pharmacy again before starting a handoff."
        : "Portal access changed. Verify the previous attempt before continuing. Record an earlier submission or confirm nothing went out."}
    </p>;
  }
  if (stage === "received") return <p className="text-sm">The pharmacy acknowledged receipt. Check with the pharmacy for fill status.</p>;
  if (stage === "submitted" && r.events[0].destination.provider === "owner") return (
    <p className="text-sm">The owner has the signed original. Pharmacy receipt and filling are unconfirmed. Check before issuing anything else.</p>
  );
  if (stage === "submitted") return <p className="text-sm">Check the pharmacy’s reply before recording receipt or refusal. Do not resubmit.</p>;
  if (stage === "declined") return <p className="text-sm">Confirm the next pharmacy with the client. Medication changes require a new signed order.</p>;
  if (stage === "in_progress" && r.signer_eligible) return null;
  return (
    <p className="text-sm">
      {r.signer_eligible
        ? "Use this workflow for noncontrolled prescriptions only. A verified destination is required before handoff."
        : "Only the currently authorized veterinarian who signed this prescription may start or complete its handoff."}
    </p>
  );
}
