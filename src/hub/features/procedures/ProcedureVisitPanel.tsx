import { useState } from "react";
import { useProcedureVisit } from "./use-procedure-visit";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { StatusChip } from "@/hub/components/shared/StatusChip";
import { useAuth } from "@/hub/contexts/auth-context";
import { VisitFormDelivery } from "./VisitFormDelivery";
import { householdHref, patientHref } from "../patient-360/model";
import { pharmacyPath } from "../pharmacy/model";
import { ProcedureOutcomeReview } from "./ProcedureOutcomeReview";
import {
  describeInvoice, describeRelease, describeText, humanize, outcomeNeedsReview,
  type ProcedureVisit, type VisitItem, type VisitTarget,
} from "./visit-model";

interface ProcedureVisitPanelProps {
  appointmentId: string;
  petId: string;
  clientId?: string;
  encounterId?: string;
  disabled?: boolean;
}

const time = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Denver" });
const action = "inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4";

function statusLabel(state: string, text: string | null) {
  return state + (text ? " · Text " + describeText(text).toLowerCase() : "");
}

function ProcedureRow({ visit, item, actor, readonly }: { visit: ProcedureVisit; item: VisitItem; actor: string; readonly: boolean }) {
  const current = item.history.find(h => h.current);
  const needsReview = outcomeNeedsReview(item);
  const consent = item.consent === "unconfigured" ? "No form configured" : item.consent === "needed" ? "Form required" : humanize(item.consent);
  return <li className="min-w-0 space-y-2 border-b py-3 last:border-0">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h5 className="break-words font-semibold">{item.name}</h5>
      <span className="rounded-md bg-muted px-2 py-1 text-xs">{current ? humanize(current.outcome) : "Planned"}</span>
    </div>
    {needsReview && <p role="alert" className="text-destructive">The linked care record or authorization changed. Review this outcome.</p>}
    <dl className="grid gap-2 md:grid-cols-3">
      <div><dt className="text-xs text-muted-foreground">Clinical consent</dt><dd>{statusLabel(consent, item.consent_text)}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Estimate</dt>
        <dd>{statusLabel(item.estimate ? humanize(item.estimate) : "No linked estimate", item.estimate_text)}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Invoice</dt><dd>{statusLabel(describeInvoice(item), item.payment_text)}</dd></div>
    </dl>
    {item.evidence.filter(s => s.kind === "lab").map(lab =>
      <p key={lab.id}>{lab.label} · {humanize(lab.status)}</p>)}
    {current && <details>
      <summary className="cursor-pointer py-2">Outcome history ({item.history.length})</summary>
      <ul className="space-y-2">{item.history.map(h => <li key={h.id} className="border-l-2 pl-3">
        <p>{humanize(h.outcome)} · {h.operator || "Clinical team"} · {time.format(new Date(h.recorded_at))} MT</p>
        <p className="whitespace-pre-wrap break-words">{h.note}</p>
        <p className="text-xs text-muted-foreground">{h.source_type === "chart" ? "Encounter chart" :
          item.evidence.find(s => s.id === h.source_id && s.kind === h.source_type)?.label ?? "Linked record changed"}</p>
      </li>)}</ul>
    </details>}
    {visit.can_record && !readonly && <ProcedureOutcomeReview actor={actor} visit={visit} item={item} />}
  </li>;
}

function Followup({ visit }: { visit: ProcedureVisit }) {
  const next = visit.followup;
  const context = visit.encounter_id ? "&visit_encounter=" + visit.encounter_id + "&visit_appointment=" + visit.appointment_id : "";
  const prescriptions = patientHref(visit.pet_id, "medical", "prescriptions") + (visit.matching_plan && visit.encounter_id &&
    ["SCHEDULED", "CONFIRMED", "COMPLETED"].includes(visit.status) ?
      "&rx_appointment=" + visit.appointment_id + "&rx_encounter=" + visit.encounter_id : "");
  const documents = patientHref(visit.pet_id, "documents", "documents") + context;
  return <section className="space-y-2 border-t pt-3" aria-label="Visit follow-up">
    <h5 className="font-medium">Reminders and next visit</h5>
    {!visit.reminders.length && <p className="text-muted-foreground">No reminders for this appointment revision.</p>}
    {visit.reminders.map(r => <p key={r.id}>
      {time.format(new Date(r.remind_at))} MT · {r.channel} · {r.delivery ? describeText(r.delivery) : humanize(r.status)}
      {r.eligibility !== "eligible" && (!r.delivery || ["pending", "claimed"].includes(r.delivery)) && " · " + humanize(r.eligibility)}
    </p>)}
    {next && <p>{next.kind === "later" ? "Follow up " + (next.followup_on ?? "later") :
      next.kind === "declined" ? "Next visit declined" :
      next.kind === "booked" && next.booked_at ? <>Next appointment · {time.format(new Date(next.booked_at))} MT <StatusChip status={next.booked_status} /></> :
      "Review the next visit"}</p>}
    {visit.vaccines.map((v, i) => <p key={i}>{v.product} · {humanize(v.status)} {v.due} · Reminders {v.reminders ? "on" : "off"}</p>)}
    {visit.encounter_id && <>
      <h5 className="pt-2 font-medium">External prescriptions and instructions</h5>
      {visit.prescriptions.length === 0 && <p className="text-muted-foreground">No external prescription for this encounter.</p>}
      {visit.prescriptions.map(rx => <p key={rx.id} className="flex flex-wrap items-center gap-x-3">
        <span>{rx.medication} · {humanize(rx.status)} · {describeRelease(rx.release)}</span>
        {rx.authorization_id &&
          <Link className={action} to={pharmacyPath(rx.authorization_id, visit.pet_id, visit.client_id)}>
            Review pharmacy order<span className="sr-only"> for {rx.medication}</span>
          </Link>}
      </p>)}
      {visit.encounter_release && <p>Encounter · {describeRelease(visit.encounter_release)}</p>}
      {visit.documents.map(doc => <p key={doc.id} className="break-words">
        {doc.file} · {doc.visibility === "internal" ? "Internal only" : describeRelease(doc.release)}
      </p>)}
      <p className="text-muted-foreground">Attach approved preparation or discharge instructions to the encounter, then review the selected files and recipient in Record releases.</p>
    </>}
    <nav aria-label="Follow-up actions" className="flex flex-wrap gap-x-4">
      <Link className={action} to={patientHref(visit.pet_id, "schedule")}>Next visit</Link>
      {visit.encounter_id && <>
        <Link className={action} to={prescriptions}>Prescriptions</Link>
        <Link className={action} to={documents}>Attach instructions</Link>
        <Link className={action} to={patientHref(visit.pet_id, "documents", "releases") + context}>Record releases</Link>
        <Link className={action} to={patientHref(visit.pet_id, "medical", "vaccine-plans")}>Vaccine due plans</Link>
      </>}
      <Link className={action} to={householdHref(visit.client_id, "communication", "messages")}>Household messages</Link>
      <Link className={action} to={householdHref(visit.client_id, "communication", "consent")}>SMS consent</Link>
      <Link className={action} to={householdHref(visit.client_id, "billing", "invoices")}>Invoices and payments</Link>
    </nav>
  </section>;
}

function VisitReview(target: VisitTarget & {disabled?: boolean}) {
  const { actorId, appointmentId, petId, encounterId, disabled } = target;
  const query = useProcedureVisit(target);
  if (query.isPending) return <p role="status">Reviewing this visit…</p>;
  if (query.isError) return <div role="alert">We couldn’t match this review to the saved visit.{" "}
    <Button type="button" variant="link" onClick={() => void query.refetch()}>Check again</Button></div>;
  const visit = query.data;
  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2"><StatusChip status={visit.status} />
        <span className="text-muted-foreground">Saved visit · revision {visit.appointment_version}</span></div>
      <Button type="button" variant="link" onClick={() => void query.refetch()} disabled={query.isFetching}>Refresh visit</Button>
    </div>
    {disabled && <p role="status">Save or discard pending changes to use this visit’s actions.</p>}
    {!visit.matching_plan && <p role="alert">The booking and the encounter now have different procedure lists. Check the latest booking in Schedule.</p>}
    <ul>{visit.procedures.map(item =>
      <ProcedureRow key={item.id} visit={visit} item={item} actor={actorId} readonly={Boolean(disabled)} />)}</ul>
    {!disabled && (!encounterId || visit.matching_plan) && <VisitFormDelivery appointmentId={appointmentId} petId={petId} clientId={visit.client_id} />}
    <Followup visit={visit} />
  </div>;
}

export function ProcedureVisitPanel(props: ProcedureVisitPanelProps) {
  const { session } = useAuth();
  const [open, setOpen] = useState(false);
  const actor = session?.user.id;
  if (!actor) return null;
  return <details className="min-w-0 space-y-3 rounded-lg border bg-card p-3 text-sm"
    onToggle={(event) => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }}>
    <summary className="min-h-11 cursor-pointer py-3 font-medium">Visit review, consent and follow-up</summary>
    {open && <VisitReview key={[actor, props.appointmentId, props.petId, props.clientId, props.encounterId].join("/")} {...props} actorId={actor} />}
  </details>;
}
