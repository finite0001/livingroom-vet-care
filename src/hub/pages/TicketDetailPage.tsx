import { useState, useRef } from "react";
import { Link, useParams, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CalendarPlus, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { usePageTitle } from "@/hooks/use-page-title";
import { supabase } from "@/integrations/supabase/client";
import { useProfiles } from "@/hub/hooks/use-profiles";
import {
  useTicket, useUpdateTicket, TICKET_STATUSES, statusLabel, formTypeLabel, type Ticket, type TicketFields, type TicketStatus, type PetSex,
} from "@/hub/hooks/use-tickets";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { useUnsavedChanges } from "@/hub/features/clinical/use-unsaved-changes";
import { conflictingFields, dropSaved, setEdit, ticketFieldLabels, ticketForm, type TicketEdits } from "@/hub/features/tickets/ticket-edits";
import { SendToClientDialog } from "@/hub/components/shared/SendToClientDialog";
import { householdHref } from "@/hub/features/patient-360/model";

const UNASSIGNED = "__unassigned__";

const CHECKLIST = [
  "dvm_review_needed", "vaccine_status_reviewed", "rdvm_records_requested", "new_client", "form_contract_sent",
  "estimate_sent", "consent_form_sent", "confirm_with_jane", "health_cert_form_sent",
] as const;

/**
 * Tickets store client_name/client_contact as free text (no client_id), so
 * resolve the client record via the linked conversation when there is one,
 * otherwise by matching client_contact against clients' email/phone.
 */
function useTicketClientId(ticket: Ticket | null | undefined) {
  return useQuery<string | null>({
    queryKey: ["ticket-client", ticket?.id],
    enabled: !!ticket,
    staleTime: 60 * 1000,
    queryFn: async () => {
      if (!ticket) return null;
      if (ticket.conversation_id) {
        const { data, error } = await supabase
          .from("conversations")
          .select("client_id")
          .eq("id", ticket.conversation_id)
          .maybeSingle();
        if (error) throw error;
        if (data?.client_id) return data.client_id;
      }
      const contact = ticket.client_contact?.trim() ?? "";
      if (!contact) return null;
      if (contact.includes("@")) {
        const { data, error } = await supabase
          .from("clients")
          .select("id")
          .ilike("primary_email", contact)
          .limit(1)
          .maybeSingle();
        if (error) throw error;
        return data?.id ?? null;
      }
      const digits = contact.replace(/\D/g, "");
      if (digits.length < 10) return null;
      const { data, error } = await supabase
        .from("clients")
        .select("id, primary_phone")
        .not("primary_phone", "is", null);
      if (error) throw error;
      const match = (data ?? []).find((c) => {
        const p = (c.primary_phone ?? "").replace(/\D/g, "");
        return p.length >= 10 && p.slice(-10) === digits.slice(-10);
      });
      return match?.id ?? null;
    },
  });
}

export default function TicketDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <TicketDetail key={id} id={id} />;
}

interface TicketDetailProps {
  id: string | undefined;
}

function TicketDetail({ id }: TicketDetailProps) {
  const navigate = useNavigate();
  const { data: ticket, isLoading, isError, refetch } = useTicket(id);
  const { data: staff } = useProfiles();
  const update = useUpdateTicket();
  const { data: linkedClientId, isFetched: clientLookupFetched } = useTicketClientId(ticket);
  usePageTitle(ticket ? `Ticket — ${ticket.pet_name}` : "Ticket");

  // Only what this person typed. Everything else always shows the latest saved ticket.
  const [edits, setEdits] = useState<TicketEdits>({});
  const [saving, setSaving] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const form = ticket ? ticketForm(ticket, edits) : null;
  const dirty = Object.keys(edits).length > 0;
  const conflictPanel = useRef<HTMLDivElement>(null);
  const conflicts = ticket ? conflictingFields(ticket, edits) : [];
  const guard = useUnsavedChanges(dirty, "You have unsaved changes to this ticket.");

  const set = <K extends keyof TicketFields>(key: K, value: TicketFields[K]) => {
    if (ticket) setEdits((current) => setEdit(ticket, current, key, value));
  };

  const handleSave = async () => {
    if (!id || !dirty || saving) return;
    setSaving(true);
    try {
      const latest = await refetch();
      if (latest.isError || !latest.data) {
        toast.error("Couldn't check this ticket. Your changes are still here. Please try again.");
        return;
      }
      if (conflictingFields(latest.data, edits).length) {
        // The question is at the top of the page; Save is also at the bottom.
        requestAnimationFrame(() => conflictPanel.current?.scrollIntoView({ block: "center" }));
        toast.error("Someone else changed this ticket. Choose which version to keep, then save.");
        return;
      }
      const changes = Object.fromEntries(Object.entries(edits).map(([key, edit]) => [key, edit.value]));
      const saved = await update.mutateAsync({ id, expectedUpdatedAt: latest.data.updated_at, changes });
      if (!saved) {
        void refetch();
        toast.error("This ticket just changed. Your changes are still here. Review them and save again.");
        return;
      }
      setEdits((current) => dropSaved(current, edits));
      toast.success("Ticket saved");
    } catch (e) {
      toast.error((e as { message?: string })?.message ?? "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  if (isError && !ticket) return <LoadErrorState label="This ticket" onRetry={() => void refetch()} />;
  if (!isLoading && !ticket) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <p className="text-sm text-muted-foreground">Ticket not found</p>
        <Button variant="outline" size="sm" onClick={() => navigate("/hub/tickets")}>Back to tickets</Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {guard}
      <header className="sticky top-0 z-40 flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-card px-3 py-2">
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => navigate("/hub/tickets")} aria-label="Back"><ArrowLeft className="h-4 w-4" /></Button>
        <div className="min-w-0 flex-1 basis-3/4 sm:basis-0">
          <p className="truncate text-sm font-semibold">{ticket?.pet_name ?? "Ticket"}</p>
          <p className="truncate text-xs text-muted-foreground">
            {linkedClientId && ticket?.client_name ? (
              <Link className="underline-offset-2 hover:text-foreground hover:underline" to={householdHref(linkedClientId)}>{ticket.client_name}</Link>
            ) : ticket?.client_name}
            {ticket && ` · ${formTypeLabel(ticket.form_type)}`}
          </p>
        </div>
        {ticket && <Button asChild variant="outline" size="sm"><Link to={`/hub/tools/record-requests?ticket_id=${ticket.id}`}>Records requests</Link></Button>}
        {ticket?.status === "READY_FOR_SCHEDULING" && linkedClientId && (
          <Button asChild variant="outline" size="sm" className="shrink-0 gap-1.5">
            <Link to={`/hub/schedule?book=1&client=${linkedClientId}`}>
              <CalendarPlus className="h-4 w-4" aria-hidden="true" />
              Book visit
            </Link>
          </Button>
        )}
        {ticket?.conversation_id && (
          <Button asChild variant="outline" size="sm" className="shrink-0 gap-1.5">
            <Link to={`/hub/conversation/${ticket.conversation_id}`}>
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Conversation</span>
              <span className="sr-only sm:hidden">Open conversation</span>
            </Link>
          </Button>
        )}
        <Button size="sm" disabled={saving || !dirty} onClick={() => void handleSave()}>{saving ? "Saving…" : "Save"}</Button>
      </header>

      <div className="mx-auto w-full max-w-2xl space-y-4 p-4">
        {isLoading || !form ? (
          <>{[...Array(3)].map((_, i) => <Skeleton key={i} className="h-40 w-full rounded-lg" />)}</>
        ) : (
          <>
            {conflicts.length > 0 && (
              <div ref={conflictPanel} role="alert" className="space-y-3 rounded-lg border border-warning bg-card p-4 text-sm">
                <p className="font-semibold">Someone else changed this ticket while you were editing.</p>
                {conflicts.map((key) => (
                  <div key={key} className="space-y-2">
                    <p className="whitespace-pre-wrap break-words">
                      {ticketFieldLabels[key]} is now: {savedValue(key, ticket![key], staff)}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" className="min-h-11" onClick={() => set(key, ticket![key])}>Use theirs</Button>
                      <Button size="sm" variant="outline" className="min-h-11"
                        onClick={() => setEdits((current) => ({ ...current, [key]: { value: current[key]!.value, original: ticket![key] } }))}>
                        Keep mine
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Status & assignment */}
            <Card>
              <CardContent className="grid grid-cols-2 gap-3 p-4">
                <div className="space-y-1.5">
                  <Label className="text-xs">Status</Label>
                  <Select value={form.status} onValueChange={(v) => set("status", v as TicketStatus)}>
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>{TICKET_STATUSES.map((s) => <SelectItem key={s} value={s}>{statusLabel(s)}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Assigned to</Label>
                  <Select value={form.assigned_to_id ?? UNASSIGNED} onValueChange={(v) => set("assigned_to_id", v === UNASSIGNED ? null : v)}>
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>
                      {(staff ?? []).map((p) => <SelectItem key={p.id} value={p.id}>{p.full_name} ({p.role})</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </CardContent>
            </Card>

            {/* Pet & client */}
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Pet &amp; client</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <Field label={ticketFieldLabels.pet_name}><Input value={form.pet_name} onChange={(e) => set("pet_name", e.target.value)} /></Field>
                  <Field label={ticketFieldLabels.species_breed}><Input value={form.species_breed ?? ""} onChange={(e) => set("species_breed", e.target.value || null)} /></Field>
                  <Field label={ticketFieldLabels.dob_age}><Input value={form.dob_age ?? ""} onChange={(e) => set("dob_age", e.target.value || null)} /></Field>
                  <Field label={ticketFieldLabels.sex}>
                    <Select value={form.sex} onValueChange={(v) => set("sex", v as PetSex)}>
                      <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                      <SelectContent>{(["MALE", "FEMALE", "UNKNOWN"] as PetSex[]).map((s) => <SelectItem key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</SelectItem>)}</SelectContent>
                    </Select>
                  </Field>
                  <Field label={ticketFieldLabels.client_name}><Input value={form.client_name} onChange={(e) => set("client_name", e.target.value)} /></Field>
                  <Field label={ticketFieldLabels.client_contact}><Input value={form.client_contact} onChange={(e) => set("client_contact", e.target.value)} /></Field>
                  <Field label={ticketFieldLabels.rdvm}><Input value={form.rdvm ?? ""} onChange={(e) => set("rdvm", e.target.value || null)} /></Field>
                </div>
                {ticket?.form_type === "HEALTH_CERTIFICATE" && (
                  <div className="grid grid-cols-2 gap-3 border-t pt-3">
                    <Field label={ticketFieldLabels.destination_country}><Input value={form.destination_country ?? ""} onChange={(e) => set("destination_country", e.target.value || null)} /></Field>
                    <Field label={ticketFieldLabels.travel_date}><Input type="date" value={form.travel_date ?? ""} onChange={(e) => set("travel_date", e.target.value || null)} /></Field>
                  </div>
                )}
                <Field label={ticketFieldLabels.symptom_summary}><Textarea value={form.symptom_summary ?? ""} onChange={(e) => set("symptom_summary", e.target.value || null)} rows={3} /></Field>
              </CardContent>
            </Card>

            {/* Workflow checklist */}
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Workflow</CardTitle></CardHeader>
              <CardContent className="space-y-1">
                <p className="mb-2 text-sm text-muted-foreground">
                  Check the signed decision in the visit. Marking a form sent here only tracks the task.{" "}
                  <Link target="_blank" rel="noopener noreferrer" to="/hub/tools/form-library" className="text-primary underline">Forms &amp; waivers</Link>
                </p>
                {CHECKLIST.map((key) => (
                  <div key={key} className="flex items-center justify-between py-1.5">
                    <span className="text-sm">{ticketFieldLabels[key]}</span>
                    <Switch checked={form[key]} onCheckedChange={(c) => set(key, c)} aria-label={ticketFieldLabels[key]} />
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Notes */}
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Notes</CardTitle></CardHeader>
              <CardContent>
                <Textarea value={form.notes ?? ""} onChange={(e) => set("notes", e.target.value || null)} rows={4} placeholder="Internal notes…" />
              </CardContent>
            </Card>

            <Button variant="outline" className="w-full gap-1.5" disabled={!linkedClientId} onClick={() => setSendOpen(true)}>
              <MessageSquare className="h-4 w-4" /> Send to client
            </Button>
            {clientLookupFetched && !linkedClientId && (
              <p className="text-center text-xs text-muted-foreground">
                No client record matches this ticket's contact, so it can't be messaged or booked from here.
              </p>
            )}

            <Button className="w-full" disabled={saving || !dirty} onClick={() => void handleSave()}>{saving ? "Saving…" : "Save ticket"}</Button>

            {linkedClientId && (
              <SendToClientDialog
                clientId={linkedClientId}
                defaultSubject="Update from your vet visit"
                defaultBody={ticketMessageSeed(form)}
                open={sendOpen}
                onOpenChange={setSendOpen}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

function savedValue(key: keyof TicketFields, value: TicketFields[keyof TicketFields], staff: { id: string; full_name: string }[] | undefined): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (!value) return key === "assigned_to_id" ? "Unassigned" : "Empty";
  if (key === "status") return statusLabel(value);
  if (key === "assigned_to_id") return staff?.find((person) => person.id === value)?.full_name ?? "Another staff member";
  return value;
}

// Seed only client-facing fields — ticket notes are internal and stay out.
function ticketMessageSeed(form: TicketFields): string {
  const lines = [
    `Hi ${form.client_name},`,
    "",
    `Here's an update from your vet visit for ${form.pet_name}.`,
  ];
  if (form.symptom_summary?.trim()) lines.push("", form.symptom_summary.trim());
  return lines.join("\n");
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}
