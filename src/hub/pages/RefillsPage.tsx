import { Pill } from "lucide-react";
import { pageName } from "@/hub/components/layout/nav-items";
import { EmptyState } from "@/hub/components/shared/EmptyState";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageShell } from "@/hub/components/shared/PageShell";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { useLegacyRefills, useRefills, useRefillIdentity } from "@/hub/hooks/use-refills";
import { NativeRefillEditor } from "@/hub/features/refills/NativeRefillEditor";
import type { NativeRefillRead } from "@/hub/features/refills/refill-api";
import { useUnsavedChanges } from "@/hub/features/clinical/use-unsaved-changes";
import { SendToClientDialog } from "@/hub/components/shared/SendToClientDialog";
import { patientRecordChanged } from "@/hub/features/patient-360/patient-record-changed";
import { householdHref, patientHref, recordStatusLabel } from "@/hub/features/patient-360/model";
import { refillChannelLabel } from "@/hub/features/refills/labels";
import { pharmacyPath } from "@/hub/features/pharmacy/model";
import { BoulderTime } from "@/hub/features/controlled-drugs/BoulderTime";
import { RecordDetails } from "@/hub/features/controlled-drugs/RecordDetails";
import { prescriptionStatus } from "@/hub/features/prescriptions/labels";
export default function RefillsPage() { const { user } = useAuth(); return user ? <RefillQueue key={user.id} actor={user.id} /> : null; }
function RefillQueue({ actor }: { actor: string }) {
  const [dirty, setDirty] = useState(false), [newSequence, setNewSequence] = useState(0), [selection, setSelection] = useState<NativeRefillRead | "new" | null>(null), [legacyOpen, setLegacyOpen] = useState(false), [notify, setNotify] = useState<NativeRefillRead | null>(null);
  const queue = useRefills(actor, !dirty), legacy = useLegacyRefills(actor, legacyOpen && !dirty), queryClient = useQueryClient();
  const navigationGuard = useUnsavedChanges(dirty), rows = queue.data?.pages.flatMap(page => page.refills) ?? [], oldRows = legacy.data?.pages.flatMap(page => page.records) ?? [];
  return <PageShell>
    {navigationGuard}
    <PageHeader path="/hub/tools/refills" description="Track requests separately from prescribing and dispensing." actions={
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={dirty || !!notify} onClick={() => { setNewSequence(n => n + 1); setSelection("new"); }}>New refill request</Button>
        <Button variant="link" asChild><Link to="/hub/tools/pharmacies">{pageName("/hub/tools/pharmacies")}</Link></Button>
      </div>
    } />
    {selection && <NativeRefillEditor key={selection === "new" ? `new-${newSequence}` : selection.refill.id} actor={actor} disabled={!!notify} initial={selection === "new" ? null : selection} onDirtyChange={setDirty} onSaved={() => { void patientRecordChanged(queryClient, selection === "new" ? undefined : selection.refill.pet_id); }} onClose={() => setSelection(null)} />}
    <section className="space-y-3" aria-label="Current refill queue"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold">Current refill requests</h2><Button variant="outline" disabled={dirty || queue.isFetching} onClick={() => void queue.refetch()}>Refresh current requests</Button></div>
      {queue.isLoading && <LoadingState label="Loading current requests…" />}{queue.isError && <LoadErrorState compact label="Current refill requests" detail="This is not an empty queue. Check the connection and try again." onRetry={dirty ? undefined : () => void queue.refetch()} />}{!queue.isLoading && !queue.isError && !rows.length && <EmptyState compact icon={Pill} title="No current refill requests recorded." />}
      {rows.map(row => <RefillQueueCard key={row.refill.id} actor={actor} row={row} disabled={dirty || !!notify} onOpen={() => setSelection(row)} onNotify={() => setNotify(row)} />)}
      {queue.hasNextPage && <Button variant="outline" disabled={dirty || queue.isFetching} onClick={() => void queue.fetchNextPage()}>Load more current requests</Button>}
    </section>
    <section className="space-y-3" aria-label="Earlier refill history"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold">Earlier refill history</h2><Button variant="outline" disabled={dirty || !!notify} onClick={() => setLegacyOpen(!legacyOpen)}>{legacyOpen ? "Hide earlier history" : "Show earlier history"}</Button></div><p className="text-sm text-muted-foreground">These old records are read-only and were never checked. An "approved", "ready" or "picked up" status here does not prove that a veterinarian approved it, that stock was used or that anyone received it.</p>
      {legacyOpen && <>{legacy.isLoading && <LoadingState compact label="Loading earlier history…" />}{legacy.isError && <LoadErrorState compact label="Earlier refill history" onRetry={dirty ? undefined : () => void legacy.refetch()} />}{!legacy.isLoading && !legacy.isError && !oldRows.length && <p>No earlier refill records.</p>}{oldRows.map(({ record, client_name, pet_name, assigned_to_name }) => <article key={record.id} className="space-y-2 rounded-md border p-4"><h3 className="font-medium">{record.medication_name || "Medication not recorded"}</h3><p className="text-sm">{record.client_id ? <Link className="text-primary underline" to={householdHref(record.client_id)}>{client_name || "Household record"}</Link> : (client_name || "Household not recorded")} · {record.pet_id ? <Link className="text-primary underline" to={patientHref(record.pet_id, "medical", "prescriptions")}>{pet_name || "Patient record"}</Link> : (pet_name || "Patient not recorded")}</p><p>Status in the old record: {recordStatusLabel(record.status.toLowerCase())} · not checked</p><p className="text-sm">Requested <BoulderTime at={record.requested_at} />{record.approved_at && <> · marked approved <BoulderTime at={record.approved_at} /></>}{record.ready_at && <> · marked ready <BoulderTime at={record.ready_at} /></>}{record.picked_up_at && <> · marked picked up <BoulderTime at={record.picked_up_at} /></>}</p>{assigned_to_name && <p className="text-sm">Assigned to: {assigned_to_name}</p>}{record.notes && <p className="whitespace-pre-wrap text-sm">{record.notes}</p>}{record.original_message && <p className="whitespace-pre-wrap text-sm">Original message: {record.original_message}</p>}<p className="text-sm text-muted-foreground">This was not turned into a signed prescription.</p><RecordDetails items={[{ label: "Old record ID", value: record.id }]} /></article>)}{legacy.hasNextPage && <Button variant="outline" disabled={dirty || legacy.isFetching} onClick={() => void legacy.fetchNextPage()}>Load more earlier records</Button>}</>}
    </section>
    {notify && <SendToClientDialog clientId={notify.refill.client_id} defaultSubject="Refill request follow-up" defaultBody="We are following up on your medication request. Please reply if you have additional information for the practice team." open onOpenChange={open => { if (!open) setNotify(null); }} />}
  </PageShell>;
}

const requestedDay = new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", month: "short", day: "numeric", year: "numeric" });
interface QueueCardProps { actor: string; row: NativeRefillRead; disabled: boolean; onOpen: () => void; onNotify: () => void }
function RefillQueueCard({ actor, row, disabled, onOpen, onNotify }: QueueCardProps) {
  const names = useRefillIdentity(actor, row.refill.pet_id, row.refill.client_id);
  return <article className="space-y-2 rounded-md border bg-card p-4"><div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-medium">{names.data?.patient || "Patient name unavailable"} · {names.data?.client || "Household name unavailable"}</h3><p>{row.refill.medication_requested}</p><p className="text-sm text-muted-foreground">{recordStatusLabel(row.refill.state)} · {refillChannelLabel(row.refill.channel)} · requested {requestedDay.format(new Date(row.refill.created_at))}</p></div><Button variant="outline" disabled={disabled} onClick={onOpen}>Open request</Button></div>{!row.household_matches && <p className="text-sm text-clinical-alert">Patient household has changed. Review before acting.</p>}{row.authorization_status ? <p className="text-sm">Signed prescription linked: {prescriptionStatus(row.authorization_status.state).toLowerCase()}. The link alone does not approve a refill.</p> : row.refill.state === "open" && <p className="text-sm">This request is not an approval. A veterinarian approves a refill by signing a prescription. Then open this request and link it.</p>}<div className="flex flex-wrap items-center gap-3">
    {!disabled && row.household_matches && row.authorization_status && row.authorization_usage?.version === 2 && row.authorization_usage.allowance_basis === "external_unknown" &&
      <Link className="inline-flex min-h-11 items-center text-sm text-primary underline" to={pharmacyPath(row.authorization_status.authorization_id, row.refill.pet_id, row.refill.client_id)}>
        Review pharmacy order
      </Link>}
    <Button asChild variant={row.authorization_status || row.refill.state !== "open" ? "outline" : "default"}><Link to={patientHref(row.refill.pet_id, "medical", "prescriptions")}>{row.authorization_status || row.refill.state !== "open" ? "Open prescriptions" : "Review and sign a prescription"}</Link></Button><Link className="text-sm text-primary underline" to={householdHref(row.refill.client_id)}>Household</Link><Button variant="outline" disabled={disabled || !row.household_matches} onClick={onNotify}>Message client</Button></div></article>;
}
