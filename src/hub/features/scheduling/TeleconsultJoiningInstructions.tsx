import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { joiningDetails, type JoiningDraft, type SavedAppointmentContext } from "./appointment-review-api";

interface TeleconsultJoiningInstructionsProps {
  visit: SavedAppointmentContext;
  disabled: boolean;
  onEditing: (editing: boolean) => void;
}

export function TeleconsultJoiningInstructions({ visit, disabled, onEditing }: TeleconsultJoiningInstructionsProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<JoiningDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const client = useQueryClient();
  const queryKey = ["teleconsult-joining", visit.actor, visit.appointmentId, visit.petId, visit.version];
  const details = useQuery({
    queryKey, enabled: open && !disabled && !draft, retry: false, gcTime: 0,
    queryFn: () => joiningDetails(visit),
  });
  const saved = details.data;
  function finish() {
    setDraft(null);
    setError(false);
    onEditing(false);
  }
  async function save() {
    if (!draft || busy || disabled) return;
    setBusy(true);
    try {
      const result = await joiningDetails(visit, draft);
      client.setQueryData(queryKey, result);
      finish();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  if (!open || disabled) return <Button type="button" disabled={disabled} variant="outline" onClick={() => setOpen(true)}>
    Private joining instructions
  </Button>;
  return <section aria-label="Private joining instructions" className="space-y-3 rounded-lg border bg-card p-4 text-sm">
    <h3 className="font-medium">Private joining instructions</h3>
    <p className="text-muted-foreground">
      Staff only. Verify the owner by phone before sharing these details. Appointment reminders omit them.
    </p>
    {draft ? <>
      <fieldset disabled={busy} className="space-y-2">
        <Label htmlFor="teleconsult-method">Connection method</Label>
        <select id="teleconsult-method" className="min-h-11 w-full rounded-md border bg-background px-3"
          value={draft.connection_method}
          onChange={(e) => setDraft({ ...draft, connection_method: e.target.value as JoiningDraft["connection_method"] })}>
          <option value="phone">Phone call</option>
          <option value="secure_video">Secure video</option>
        </select>
        <Label htmlFor="teleconsult-instructions">Joining instructions for staff</Label>
        <Textarea id="teleconsult-instructions" value={draft.instructions} maxLength={2000}
          onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!draft.instructions.trim()} onClick={() => void save()}>
            {busy ? "Saving…" : "Save private instructions"}
          </Button>
          <Button type="button" variant="outline" onClick={finish}>Discard changes</Button>
        </div>
      </fieldset>
      {error && <p role="alert">Save unconfirmed. Retry unchanged or discard and refresh before editing.</p>}
    </> : <>
      {details.isFetching ? <p role="status">Checking joining instructions…</p>
        : details.isError ? <p role="alert">Instructions unavailable. Refresh or reopen this visit.</p>
        : saved ? <>
          {saved.appointment_version !== visit.version && <p role="alert">The appointment changed. Review these earlier instructions before sharing.</p>}
          <p className="font-medium">{saved.connection_method === "phone" ? "Phone call" : "Secure video"} · revision {saved.revision}</p>
          <p className="whitespace-pre-wrap break-words">{saved.instructions}</p>
        </> : <p>No joining instructions recorded.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={details.isFetching || !details.isSuccess} onClick={() => {
          setDraft({ revision: saved?.revision ?? 0, instructions: saved?.instructions ?? "",
            connection_method: saved?.connection_method ?? "phone" });
          onEditing(true);
        }}>Edit instructions</Button>
        <Button type="button" variant="outline" disabled={details.isFetching} onClick={() => void details.refetch()}>Refresh</Button>
        <Button type="button" variant="outline" onClick={() => {
          setOpen(false);
          client.removeQueries({ queryKey, exact: true });
        }}>Hide private details</Button>
      </div>
    </>}
  </section>;
}
