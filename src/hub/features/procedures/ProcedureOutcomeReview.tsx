import { patientRecordChanged } from "../patient-360/patient-record-changed";
import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { canRecordCare, currentEvidence, type ProcedureVisit, type VisitItem } from "./visit-model";

interface Props {
  actor: string;
  visit: ProcedureVisit;
  item: VisitItem;
}

const client = supabase as unknown as SupabaseClient;
const control = "block min-h-11 w-full rounded-md border border-input bg-background px-2";

export function ProcedureOutcomeReview({ actor, visit, item }: Props) {
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState("");
  const [note, setNote] = useState("");
  const [source, setSource] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const replay = useRef<{ key: string; id: string } | null>(null);
  const current = item.history.find(h => h.current);
  const context = [actor, visit.appointment_id, visit.appointment_version, visit.encounter_id, visit.encounter_version,
    item.id, item.version, item.authorization_id, item.consent, current?.id].join("/");
  const [reviewed, setReviewed] = useState("");
  const choices = currentEvidence(item);
  const selected = choices.find(s => s.kind + "/" + s.id === source);
  const permitted = outcome !== "performed" || (canRecordCare(item) && (!source || selected));
  const unchanged = reviewed === context;
  const ready = confirmed && note.trim() && outcome && permitted && unchanged;

  const save = useMutation({
    retry: false,
    mutationFn: async () => {
      if (!ready || actor !== visit.actor_id || !visit.can_record) throw new Error("Review this visit again.");
      const request = {
        p_actor_id: actor, p_appointment_id: visit.appointment_id, p_appointment_version: visit.appointment_version,
        p_encounter_id: visit.encounter_id, p_encounter_version: visit.encounter_version,
        p_pet_id: visit.pet_id, p_client_id: visit.client_id, p_procedure_id: item.id, p_procedure_version: item.version,
        p_previous_id: current?.id ?? null, p_source_type: selected?.kind ?? "chart", p_source_id: selected?.id ?? null,
        p_outcome: outcome, p_note: note.trim(), p_confirm: confirmed,
        p_authorization_id: outcome === "performed" ? item.authorization_id : null,
      };
      const key = JSON.stringify(request);
      if (replay.current?.key !== key) replay.current = {key, id: crypto.randomUUID()};
      const id = replay.current.id;
      const {data, error} = await client.rpc("record_procedure_visit_outcome", {p_id: id, ...request});
      if (error) throw error;
      if (data !== id) throw new Error("Could not confirm the review.");
    },
    onSuccess: () => {
      void patientRecordChanged(cache, visit.pet_id);
      setOpen(false);
      replay.current = null;
    },
    onSettled: () => cache.invalidateQueries({queryKey: ["procedure-visit", actor, visit.appointment_id]}),
  });

  function changeOpen(next: boolean) {
    if (save.isPending) return;
    if (!next && (note || outcome) && !window.confirm("Discard this unsaved procedure review?")) return;
    if (next) {
      setOutcome(""); setNote(""); setSource(""); setConfirmed(false);
      setReviewed(context);
      save.reset();
    }
    setOpen(next);
  }

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild>
      <Button type="button" variant="outline" className="min-h-11" disabled={save.isPending}>
        {current ? "Correct outcome" : "Record outcome"}
      </Button>
    </DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{item.name}</DialogTitle>
        <DialogDescription>Review what happened at this visit. Record clinical details in the patient chart. Billing and treatment records stay separate.</DialogDescription>
      </DialogHeader>
      <fieldset disabled={save.isPending || !unchanged} className="min-w-0 space-y-3 text-sm">
        <label className="block space-y-1">Outcome
          <select value={outcome} className={control} onChange={(e) => {
            setOutcome(e.target.value); setSource(""); setConfirmed(false);
          }}>
            <option value="">Choose an outcome</option>
            <option disabled={!canRecordCare(item)} value="performed">Performed</option>
            <option value="deferred">Deferred</option>
            <option value="skipped">Skipped</option>
          </select>
        </label>
        {!canRecordCare(item) && <p>Review the required clinical authorization before confirming performed care.</p>}
        {outcome === "performed" && <label className="block space-y-1">Clinical record
          <select className={control} value={source} onChange={(e) => {setSource(e.target.value); setConfirmed(false);}}>
            <option value="">Encounter chart</option>
            {choices.map(s => <option key={s.kind + s.id} value={s.kind + "/" + s.id}>{s.label} · {s.status}</option>)}
          </select>
        </label>}
        <label className="block space-y-1">{current ? "Reason for correction" : "Review note"}
          <Textarea maxLength={1000} value={note} onChange={(e) => {setNote(e.target.value); setConfirmed(false);}} />
        </label>
        <label className="flex min-h-11 items-start gap-2">
          <input className="mt-1" type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          I verified the patient, procedure and outcome against the visit record.
        </label>
      </fieldset>
      {!unchanged && <p role="alert">This visit changed. Close the review and check the latest outcome.</p>}
      {save.isError && <p role="alert">The outcome could not be confirmed. Check current consent and visit history before retrying.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!ready || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save outcome"}</Button>
        <Button type="button" variant="outline" disabled={save.isPending} onClick={() => changeOpen(false)}>Cancel</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
