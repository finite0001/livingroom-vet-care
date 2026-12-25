import { refreshPatientReleases } from "../record-releases/refresh";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hub/contexts/auth-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { createPrescriptionApi, prescriptionFieldsSchema } from "./prescription-api";
import type { PrescriptionAuthorization, PrescriptionCursor, PrescriptionDraft, PrescriptionFields, PrescriptionSignPreview, PrescriberEntry } from "./prescription-api";
import { PrescriptionEditor } from "./PrescriptionEditor";
import type { PrescriptionDraftFields } from "./PrescriptionEditor";
import { emptyPrescriptionDraft } from "./prescription-draft";
import { usePrescriptionOperation } from "./usePrescriptionOperation";
import { PrescriptionOperationControls } from "./PrescriptionOperationControls";
import { PrescriptionAuthorizationReview } from "./PrescriptionAuthorizationReview";
import { PrescriptionFulfillment } from "./PrescriptionFulfillment";
import { PrescriptionSettings } from "./PrescriptionSettings";
import { readEncounterAppointmentPlan } from "../clinical/appointment-dictation/api";
import { encounterVisitMode } from "../scheduling/visit-mode";
import { pharmacyPath } from "../pharmacy/model";
import { editClientHref, formatDateTime } from "../patient-360/model";
import { missingClientAddress } from "./sign-problem";
interface AppointmentContext { appointmentId: string | null; encounterId: string | null }
interface LinkedAppointmentContext { appointmentId: string; encounterId: string }
interface LinkedAuthorization { id: string; clear: () => void }
interface Props { petId: string; clientId: string; inactive: boolean; disabled: boolean; onDirtyChange: (dirty: boolean) => void; appointmentContext?: AppointmentContext; linkedAuthorization?: LinkedAuthorization }
const appointmentContextError = "The linked appointment and encounter could not be verified for this patient. Reopen the encounter to try again.";
function editorFields(f: PrescriptionFields): PrescriptionDraftFields { return { medicationName: f.medication.name, strength: f.medication.strength, form: f.medication.form, directions: f.medication.directions, route: f.medication.route, quantity: f.quantity_per_fill, stockUnit: f.unit, refills: String(f.refills_authorized), startsOn: f.starts_on, expiresOn: f.expires_on, fulfillmentMode: f.fulfillment_mode, productId: f.product_id ?? "", encounterId: f.encounter_id ?? "" }; }
export function PatientPrescriptions(props: Props) {
  const { user, hasRole } = useAuth();
  return user ? <PrescriptionWorkspace key={`${user.id}:${props.petId}`} {...props} actor={user.id} isAdmin={hasRole("ADMIN")} isDvm={hasRole("DVM")} /> : null;
}
interface WorkspaceProps extends Props { actor: string; isAdmin: boolean; isDvm: boolean }
function PrescriptionWorkspace({ petId, clientId, actor, isAdmin, isDvm, inactive, disabled, onDirtyChange, appointmentContext, linkedAuthorization }: WorkspaceProps) {
  const releaseCache = useQueryClient();
  const api = useMemo(() => createPrescriptionApi(supabase, actor, petId), [actor, petId]);
  const alive = useRef(true), sequence = useRef(0), readLock = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [drafts, setDrafts] = useState<PrescriptionDraft[]>([]), [cursor, setCursor] = useState<PrescriptionCursor | null>(null), [loaded, setLoaded] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [needsAddress, setNeedsAddress] = useState(false);
  const [prescribers, setPrescribers] = useState<PrescriberEntry[]>([]), [prescriberAfter, setPrescriberAfter] = useState<string | null>(null);
  const [selected, setSelected] = useState<PrescriptionDraft | null>(null), [draftId, setDraftId] = useState(""), [editing, setEditing] = useState(false), [values, setValues] = useState(emptyPrescriptionDraft), [modified, setModified] = useState(false);
  const [appointmentDraft, setAppointmentDraft] = useState<LinkedAppointmentContext | null>(null);
  const currentAppointment = useRef({ context: appointmentContext, available: !disabled && !inactive });
  currentAppointment.current = { context: appointmentContext, available: !disabled && !inactive };
  const [preview, setPreview] = useState<PrescriptionSignPreview | null>(null), [selectedOrder, setSelectedOrder] = useState<PrescriptionAuthorization | null>(null), [ack, setAck] = useState(false), [settingsDirty, setSettingsDirty] = useState(false), [authorizationDirty, setAuthorizationDirty] = useState(false), [fulfillmentDirty, setFulfillmentDirty] = useState(false), [evidenceRevision, setEvidenceRevision] = useState(0), [search, setSearch] = useState("");
  const operation = usePrescriptionOperation({ actor, patientId: petId, execute: api.execute, recover: api.recover, onConfirmed: receipt => {
    if (receipt.operation === "save_draft") { setSelected(receipt.result); setValues(editorFields(receipt.result.fields)); setDrafts(previous => previous.some(d => d.id === receipt.result.id) ? previous.map(d => d.id === receipt.result.id ? receipt.result : d) : [receipt.result, ...previous]); }
    else if (receipt.operation === "sign") { void refreshPatientReleases(releaseCache, petId); setSelectedOrder(receipt.result); setEditing(false); setSelected(null); setDrafts(previous => previous.map(d => d.id === receipt.result.draft_id ? { ...d, status: "signed", authorization_id: receipt.result.id, updated_at: receipt.result.signed_at } : d)); }
    else throw new Error("Wrong patient operation receipt");
    setModified(false); setPreview(null); setAck(false);
  } });
  const draftDirty = modified || operation.dirty, dirty = draftDirty || settingsDirty || authorizationDirty || fulfillmentDirty;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  // A same-patient link can arrive during an edit. Keep the current workspace
  // mounted until every pending review has finished, including recovery.
  const linkedId = linkedAuthorization?.id;
  const differentOrder = linkedId !== undefined && linkedId !== selectedOrder?.id;
  const opening = differentOrder && !dirty && !disabled;
  const linked = useQuery({
    queryKey: ["linked-prescription", actor, petId, linkedId],
    enabled: opening && !busy,
    gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async () => {
      if (!linkedId) throw new Error("Missing or ambiguous prescription ID");
      const order = await api.readAuthorization(linkedId);
      if (!order) throw new Error("Linked prescription unavailable");
      return order;
    },
  });
  useEffect(() => {
    if (!opening || busy || !linked.data) return;
    setEditing(false);
    setSelected(null);
    setSelectedOrder(linked.data);
  }, [opening, busy, linked.data]);
  const history = opening ? null : selectedOrder;
  const blocked = dirty || disabled || busy || opening;
  // Someone else may dispense, cancel or forfeit against the open order. Notice it, then let
  // the fulfillment and review sections reload themselves when they are idle.
  const allowance = useQuery({
    queryKey: ["prescription-allowance", actor, petId, history?.id],
    enabled: !!history && !blocked, refetchInterval: 60_000, retry: false,
    queryFn: async () => { const now = await api.readStatus(history!); return JSON.stringify([history!.id, now?.head_version, now?.status.state, now?.usage]); },
  });
  const seenAllowance = useRef<string | null>(null);
  useEffect(() => {
    if (!allowance.data) return;
    const previous = seenAllowance.current; seenAllowance.current = allowance.data;
    if (previous && previous !== allowance.data && JSON.parse(previous)[0] === JSON.parse(allowance.data)[0]) setEvidenceRevision(value => value + 1);
  }, [allowance.data]);
  async function read(action: () => Promise<void>, failureMessage = "Prescription evidence could not be loaded. Existing drafts and uncertain operations have been retained. Retry when ready.") {
    if (readLock.current) return; readLock.current = true; setBusy(true); setError(""); setNeedsAddress(false);
    try { await action(); } catch (failure) { if (alive.current) { setNeedsAddress(missingClientAddress(failure)); setError(failureMessage); } }
    finally { readLock.current = false; if (alive.current) setBusy(false); }
  }
  async function refresh() {
    await read(async () => { const generation = ++sequence.current; const [page, staff] = await Promise.all([api.listDrafts(), api.listPrescribers()]); if (!alive.current || sequence.current !== generation) return; setDrafts(page.drafts); setCursor(page.next_cursor); setPrescribers(staff.entries); setPrescriberAfter(staff.next_after_id); setLoaded(true); });
  }
  useEffect(() => { void read(async () => { const generation = ++sequence.current; const [page, staff] = await Promise.all([api.listDrafts(), api.listPrescribers()]); if (!alive.current || sequence.current !== generation) return; setDrafts(page.drafts); setCursor(page.next_cursor); setPrescribers(staff.entries); setPrescriberAfter(staff.next_after_id); setLoaded(true); }); }, [api]); // Identity-keyed workspace; never background-refetch an active review.
  const products = useQuery({ queryKey: ["prescription-products", actor, search], enabled: editing && !appointmentDraft && !operation.dirty && !settingsDirty, refetchOnWindowFocus: false, refetchOnReconnect: false, queryFn: async () => {
    let query = supabase.from("catalog_products").select("id,name,unit").eq("kind", "medication").eq("active", true).order("name").order("id").limit(101);
    if (search.trim()) query = query.ilike("name", `%${search.trim().replace(/[%_\\]/g, "\\$&")}%`);
    const { data, error } = await query; if (error) throw error; return data;
  } });
  const encounters = useQuery({ queryKey: ["prescription-encounters", actor, petId], enabled: editing, refetchOnWindowFocus: false, refetchOnReconnect: false, queryFn: async () => {
    const { data, error } = await supabase.from("clinical_encounters").select("id,visit_at,visit_type,location")
      .eq("pet_id", petId).order("visit_at", { ascending: false }).order("id").limit(101);
    if (error) throw error;
    return data.map((e) => ({ id: e.id, visit_at: e.visit_at, visit_type: encounterVisitMode(e.visit_type, e.location) }));
  } });
  const me = prescribers.find(p => p.user_id === actor);
  function begin(draft: PrescriptionDraft | null, linked: LinkedAppointmentContext | null = null) {
    linkedAuthorization?.clear();
    const fields = draft ? editorFields(draft.fields) : emptyPrescriptionDraft();
    operation.discard(); setSelected(draft); setAppointmentDraft(linked); setDraftId(draft?.id ?? crypto.randomUUID());
    setValues(linked ? { ...fields, encounterId: linked.encounterId, fulfillmentMode: "external_pharmacy" } : fields);
    setEditing(true); setModified(!draft); setSelectedOrder(null); setPreview(null); setAck(false); setError("");
  }
  async function openSaved(draft: PrescriptionDraft) {
    await read(async () => {
      const current = await api.readDraft(draft.id);
      if (!alive.current) return;
      if (!current || (draft.authorization_id && current.authorization_id !== draft.authorization_id)) {
        throw new Error("Draft unavailable or signed order changed");
      }
      if (current.status === "draft") return begin(current);
      const saved = await api.readAuthorization(current.authorization_id!);
      if (!alive.current) return;
      if (!saved || saved.draft_id !== current.id) throw new Error("Authorization unavailable");
      if (saved.id !== linkedId) linkedAuthorization?.clear();
      setEditing(false);
      setSelected(null);
      setSelectedOrder(saved);
    });
  }
  async function verifyAppointmentContext(link: LinkedAppointmentContext) {
    const plan = await readEncounterAppointmentPlan(actor, petId, link.encounterId);
    if (!plan?.actionable || plan.appointment_id !== link.appointmentId) throw new Error(appointmentContextError);
  }
  async function beginFromAppointment() {
    if (blocked || inactive || !loaded) return;
    const { appointmentId, encounterId } = appointmentContext ?? {};
    if (!appointmentId || !encounterId) { setError(appointmentContextError); return; }
    const linked = { appointmentId, encounterId };
    await read(async () => {
      await verifyAppointmentContext(linked);
      const current = currentAppointment.current;
      if (alive.current && current.available && current.context?.appointmentId === appointmentId && current.context.encounterId === encounterId) begin(null, linked);
    }, appointmentContextError);
  }
  async function reviewSave() {
    setError("");
    if (!/^\d+$/.test(values.refills)) { setError("Enter an explicit whole number of additional refills, including zero when appropriate."); return; }
    const result = prescriptionFieldsSchema.safeParse({ encounter_id: values.encounterId || null, medication: { name: values.medicationName, strength: values.strength, form: values.form, directions: values.directions, route: values.route }, quantity_per_fill: values.quantity, unit: values.stockUnit, refills_authorized: Number(values.refills), fulfillment_mode: values.fulfillmentMode, product_id: values.productId || null, starts_on: values.startsOn, expires_on: values.expiresOn });
    if (!result.success) { setError("Complete every prescription field with explicit values. Use a positive quantity with at most three decimal places, a whole number of refills, and an expiry on or after the start date."); return; }
    const review = () => {
      setAck(false); operation.review({ id: crypto.randomUUID(), kind: "save_draft", payload: { draft_id: draftId, pet_id: petId, client_id: selected?.client_id ?? clientId, expected_version: selected?.version ?? null, fields: result.data } });
    };
    if (!appointmentDraft) { review(); return; }
    await read(async () => {
      await verifyAppointmentContext(appointmentDraft);
      if (alive.current && currentAppointment.current.available) review();
    }, appointmentContextError);
  }
  async function reviewSign() { if (!selected) return; await read(async () => { const result = await api.preview(selected); if (!alive.current) return; setPreview(result); setAck(false); operation.review({ id: crypto.randomUUID(), kind: "sign", payload: { draft_id: selected.id, pet_id: petId, expected_version: selected.version, expected_context_hash: result.context_hash, signature_name: result.context.prescriber.name, attest_review: true } }); }); }
  const controls = <PrescriptionOperationControls state={operation.state} error={operation.error} notice={operation.notice} commitLabel={operation.state.operation?.kind === "sign" ? "Sign reviewed prescription" : "Save reviewed draft"} reviewConfirmed={ack && !disabled && !settingsDirty && !inactive && (operation.state.operation?.kind !== "sign" || isDvm)} onCommit={operation.commit} onRecover={operation.recoverOriginal} onDiscard={() => { operation.discard(); setPreview(null); setAck(false); }} />;
  return <Card><CardHeader><CardTitle>Practice prescriptions</CardTitle></CardHeader><CardContent className="space-y-5">
    <div className="grid gap-3 text-sm md:grid-cols-2">
      <div><h3 className="font-medium">External pharmacy</h3><p className="text-muted-foreground">After signing, choose the pharmacy and review the handoff. Nothing is sent automatically.</p></div>
      <div><h3 className="font-medium">Practice stock</h3><p className="text-muted-foreground">After signing, review lots and billing, then record dispensing and pickup separately.</p></div>
    </div>
    <p className="text-sm">Your prescribing configuration: {me?.eligible ? "eligible" : me?.configuration ? "configured, not currently eligible" : "not confirmed / not configured"}. {isDvm ? "The server checks current eligibility again before signing." : "A DVM role is required to sign."}</p>
    <div className="flex flex-wrap gap-2">{appointmentContext && <Button disabled={blocked || inactive || !loaded} onClick={() => void beginFromAppointment()}>Start external pharmacy draft</Button>}<Button variant={appointmentContext ? "outline" : "default"} disabled={blocked || inactive || !loaded} onClick={() => begin(null)}>New prescription draft</Button><Button variant="outline" disabled={blocked} onClick={() => void refresh()}>Refresh prescription history</Button></div>
    {busy && <p role="status">Loading prescription evidence…</p>}{error && (needsAddress
      ? <div role="alert" className="space-y-2 rounded-md border border-warning p-3 text-sm"><p>This client has no address saved. A prescription needs the client's name and address before a veterinarian can sign it. Your draft is saved.</p><Button asChild variant="outline"><Link to={editClientHref(selected?.client_id ?? clientId)}>Add the client's address</Link></Button></div>
      : <p role="alert">{error}</p>)}
    {differentOrder && !opening && <p role="status">Finish or discard the current review before opening the linked prescription.</p>}
    {opening && (linked.isError ? (
      <div className="space-y-2 rounded-md border p-3">
        <p role="alert">We couldn’t verify this signed prescription for this patient. Check the patient and order in Whogot or try again.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void linked.refetch()}>Retry linked prescription</Button>
          <Button variant="ghost" onClick={linkedAuthorization.clear}>Show patient history</Button>
        </div>
      </div>
    ) : <div className="flex flex-wrap items-center gap-2">
      <p role="status">{linked.isPaused ? "Reconnect to load the linked prescription." : "Loading the linked prescription…"}</p>
      <Button variant="ghost" onClick={linkedAuthorization.clear}>Show patient history</Button>
    </div>)}
    {editing && !opening && <section className="space-y-4 rounded-md border p-4" aria-label="Native prescription editor"><p className="break-all text-xs text-muted-foreground">Patient {petId} · household {selected?.client_id ?? clientId} · draft {draftId}{selected ? ` · revision ${selected.version}` : " · unsaved"}</p>
      {!appointmentDraft && <><fieldset disabled={operation.dirty || disabled || settingsDirty || busy}><Label htmlFor="prescription-product-search">Find a stocked medication by name</Label><Input id="prescription-product-search" value={search} onChange={e => setSearch(e.target.value)} /></fieldset>
      {products.isError && <p role="alert">Stocked products could not be loaded. Retry the search before selecting a stocked product.</p>}{products.data && products.data.length > 100 && <p role="status">Showing the first 100 matching products. Refine the search to select another medication.</p>}</>}
      {encounters.isError && <p role="alert">Encounters could not be loaded. An encounter link is optional; no encounter will be inferred.</p>}{encounters.data && encounters.data.length > 100 && <p role="status">Showing the 100 most recent encounters. Older encounter selection is not available here.</p>}
      <PrescriptionEditor identity={`rx-${petId}`} values={values} onChange={next => { setValues(next); setModified(true); setAck(false); setPreview(null); }} products={products.data?.slice(0, 100) ?? []} encounters={encounters.data?.slice(0, 100).map(e => ({ id: e.id, label: `${e.visit_at} · ${e.visit_type}` })) ?? []} appointmentLinked={Boolean(appointmentDraft)} disabled={operation.dirty || disabled || settingsDirty || busy || inactive} />
      {!operation.dirty && <div className="flex flex-wrap gap-2"><Button disabled={disabled || settingsDirty || busy || inactive || !modified} onClick={() => void reviewSave()}>Review draft save</Button><Button disabled={disabled || settingsDirty || busy || inactive || modified || !selected || !isDvm} onClick={() => void reviewSign()}>Review for signature</Button><Button variant="outline" disabled={disabled || settingsDirty || busy} onClick={() => { setEditing(false); setModified(false); setAppointmentDraft(null); setPreview(null); setAck(false); }}>Discard local edits / close draft</Button></div>}
      {preview && operation.state.operation?.kind === "sign" && <section className="space-y-3 rounded-md border p-4" aria-label="Prescription signing review"><h3 className="font-semibold">Review frozen signing evidence</h3><p>{preview.context.patient.name} · {preview.context.patient.species} · household {preview.context.household.name}</p><p className="whitespace-pre-wrap text-sm">{preview.context.household.address}</p><p className="text-sm">Prescriber: {preview.context.prescriber.name} · license {preview.context.prescriber.configuration.fields.license_number} ({preview.context.prescriber.configuration.fields.license_state}), expires {preview.context.prescriber.configuration.fields.license_expires_on}</p><p className="text-sm">{preview.context.product ? `Exact stock product: ${preview.context.product.name} · ${preview.context.product.id} · ${preview.context.product.unit}` : "External pharmacy order; no practice stock debit."}</p><h4 className="font-medium text-clinical-alert">Important patient alerts</h4>{preview.context.alerts.snapshot.important_problems.length ? preview.context.alerts.snapshot.important_problems.map(p => <div key={p.id} className="rounded border border-destructive p-2 text-clinical-alert"><p>{p.title} · {p.status}</p><p className="whitespace-pre-wrap text-sm">{p.notes}</p></div>) : <p className="text-sm">No structured high-importance problems in this reviewed snapshot.</p>}<p className="whitespace-pre-wrap text-sm">Existing allergy text: {preview.context.alerts.snapshot.legacy_allergies.text || "None recorded"}</p><p className="text-xs text-muted-foreground">{preview.context.alerts.snapshot.legacy_allergies.provenance}</p><p className="break-all text-xs text-muted-foreground">Context: {preview.context_hash}</p></section>}
      {operation.state.phase === "review" && <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={ack} disabled={disabled || settingsDirty} onChange={e => setAck(e.target.checked)} />{preview ? `I reviewed this prescription, patient identity, alerts and credentials, and authorize signing as ${preview.context.prescriber.name}.` : "I reviewed the draft values. Saving a draft does not authorize treatment."}</label>}
    </section>}
    {controls}
    <section className="space-y-2" aria-label="Saved prescription history">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Saved drafts and signed orders</h3>
        <Link className="text-sm text-primary underline underline-offset-4" to="/hub/whogot?report=prescriptions">Search all practice prescriptions in Whogot</Link>
      </div>
      {loaded && !drafts.length && <p className="text-sm">No native prescription drafts have been saved for this patient.</p>}
      {!!drafts.length && <details open={!history} className="space-y-2">
        <summary className="cursor-pointer py-1 text-sm font-medium">Compare prescription history ({drafts.length}{cursor ? "+" : ""})</summary>
        {drafts.map(d => <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
          <div className="min-w-0 break-words">
            <p className="font-medium">{d.fields.medication.name} · {d.fields.medication.strength} · {d.fields.medication.form}</p>
            <p className="text-sm">{d.fields.fulfillment_mode === "practice_stock" ? "Practice stock" : "External pharmacy"} · Up to {d.fields.quantity_per_fill} {d.fields.unit} per fill · {d.fields.refills_authorized} additional refills</p>
            <p className="text-sm text-muted-foreground">{d.status === "signed" ? "Signed" : "Draft updated"} <time dateTime={d.updated_at}>{formatDateTime(d.updated_at)}</time> · revision {d.version}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!blocked && d.status === "signed" && d.authorization_id && history?.id !== d.authorization_id && d.fields.fulfillment_mode === "external_pharmacy" &&
              <Button asChild variant="link"><Link to={pharmacyPath(d.authorization_id, d.pet_id, d.client_id)}>
                Review pharmacy order<span className="sr-only"> for {d.fields.medication.name}</span>
              </Link></Button>}
            <Button variant="outline" disabled={blocked} onClick={() => void openSaved(d)}>
              {d.status === "draft" ? "Open draft" : "View signed snapshot"}
            </Button>
          </div>
        </div>)}
        {cursor && <Button variant="outline" disabled={blocked} onClick={() => void read(async () => {
          const page = await api.listDrafts(cursor);
          if (!alive.current) return;
          setDrafts(previous => [...previous, ...page.drafts.filter(d => !previous.some(p => p.id === d.id))]);
          setCursor(page.next_cursor);
        })}>Load more prescriptions</Button>}
      </details>}
    </section>
    {history && <section className="space-y-2 rounded-md border p-4" aria-label="Signed prescription snapshot"><h3 className="font-medium">Signed prescription snapshot</h3><p>{history.artifact.patient.name} · household {history.artifact.household.name}</p><p>{history.artifact.medication.name} · {history.artifact.medication.strength} · {history.artifact.medication.form}</p><p className="whitespace-pre-wrap">{history.artifact.medication.directions}</p><p>{history.artifact.medication.route} · maximum {history.artifact.quantity_per_fill} {history.artifact.unit} per fill · {history.artifact.refills_authorized} additional refills</p><p>{history.artifact.starts_on} through {history.artifact.expires_on} · {history.artifact.fulfillment_mode === "practice_stock" ? "Practice stock" : "External pharmacy"}</p><p className="text-sm">Signed by {history.artifact.signature_name} on <time dateTime={history.signed_at}>{formatDateTime(history.signed_at)}</time></p><p className="break-all text-xs text-muted-foreground">Authorization {history.id}</p><p className="text-sm">Historical evidence only. This view does not confirm current dispensing permission, remaining fills or order delivery.</p>
      {!blocked && history.artifact.fulfillment_mode === "external_pharmacy" &&
        <Button asChild variant="outline"><Link to={pharmacyPath(history.id, history.pet_id, history.client_id)}>Review pharmacy order</Link></Button>}
    </section>}
    {history && <PrescriptionAuthorizationReview key={`${actor}:${history.id}`} api={api} actor={actor} petId={petId} authorization={history} evidenceRevision={evidenceRevision} onEvidenceChanged={() => setEvidenceRevision(value => value + 1)} drafts={drafts} isDvm={isDvm} inactive={inactive} disabled={draftDirty || settingsDirty || fulfillmentDirty || disabled || busy} onDirtyChange={setAuthorizationDirty} onReplacement={replacement => { linkedAuthorization?.clear(); setSelectedOrder(replacement); setDrafts(previous => previous.map(d => d.id === replacement.draft_id ? { ...d, status: "signed", authorization_id: replacement.id, updated_at: replacement.signed_at } : d)); }} />}
    {history && <PrescriptionFulfillment actor={actor} isAdmin={isAdmin} authorization={history} evidenceRevision={evidenceRevision} onEvidenceChanged={() => setEvidenceRevision(value => value + 1)} inactive={inactive} disabled={draftDirty || settingsDirty || authorizationDirty || disabled || busy} onDirtyChange={setFulfillmentDirty} />}
    <PrescriptionSettings api={api} actor={actor} patientId={petId} entries={prescribers} isAdmin={isAdmin} disabled={draftDirty || authorizationDirty || fulfillmentDirty || disabled || busy || opening} onDirtyChange={setSettingsDirty} onSaved={() => { void refresh(); }} />
    {prescriberAfter && <Button variant="outline" disabled={blocked} onClick={() => void read(async () => { const page = await api.listPrescribers(prescriberAfter); if (!alive.current) return; setPrescribers(previous => [...previous, ...page.entries]); setPrescriberAfter(page.next_after_id); })}>Load more prescribers</Button>}
  </CardContent></Card>;
}
