import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { SectionCard } from "@/hub/components/shared/SectionCard";
import type { RecordsSignoff, RecordsSignoffAction } from "@/shared/clinic-settings-schemas";
import {
  clinicSettingsKey, errorCode, notInstalled, readRecordsSignoff, refreshClinicSettings, saveRecordsSignoff,
} from "@/shared/clinic-settings-api";
import { RecordsSigners } from "./RecordsSigners";
import { firstSigner, recordsSignoffId, signedAt, signoffState, signoffStatement } from "./records-signoff";

interface RecordsReleaseSignoffProps { actor: string }

/** The practice's sign-off that lets staff confirm and send records packages. */
export function RecordsReleaseSignoff({ actor }: RecordsReleaseSignoffProps) {
  const { hash } = useLocation();
  const section = useRef<HTMLDivElement>(null);
  const [action, setAction] = useState<RecordsSignoffAction | null>(null);
  const signoff = useQuery({
    queryKey: [...clinicSettingsKey, "records-signoff", actor],
    queryFn: () => readRecordsSignoff(actor),
    enabled: Boolean(actor),
    retry: (count, error) => !notInstalled(error) && count < 2,
  });
  const settled = !signoff.isPending;
  useEffect(() => {
    if (settled && hash === `#${recordsSignoffId}`) section.current?.scrollIntoView();
  }, [settled, hash]);
  const data = signoff.data;
  return (
    <div id={recordsSignoffId} ref={section} className="scroll-mt-24">
      <SectionCard title="Records release sign-off" description="A named veterinarian signs this once. Until then, staff can preview a records package but not confirm or send it.">
        {data ? <Signoff actor={actor} data={data} onChoose={setAction} />
          : notInstalled(signoff.error) ? <p className="text-sm">This can be signed here after the next database update.</p>
          : signoff.isError ? <LoadErrorState compact label="Records release sign-off" onRetry={() => void signoff.refetch()} />
          : <LoadingState compact label="Loading sign-off…" />}
      </SectionCard>
      {data && action && <SignoffDialog actor={actor} data={data} action={action} onClose={() => setAction(null)} />}
    </div>
  );
}

interface SignoffProps { actor: string; data: RecordsSignoff; onChoose: (action: RecordsSignoffAction) => void }
function Signoff({ actor, data, onChoose }: SignoffProps) {
  const signed = data.state === "signed";
  return (
    <div className="space-y-4 text-sm">
      <div className="space-y-1">
        <p className="text-base font-medium">{signoffState[data.state]}</p>
        {data.signed_by && data.signed_at && (
          <p className="break-words text-muted-foreground">
            {data.state === "withdrawn" ? "Last signed" : "Signed"} by {data.signed_by} · {signedAt(data.signed_at)} · form version {data.signed_form_version}
          </p>
        )}
        {signed && <p className="whitespace-pre-wrap break-words text-muted-foreground">Reviewed: {data.note}</p>}
        {signed && data.signer_current === false && (
          <p>{data.signed_by} can no longer sign, but this sign-off still counts. It stops only when it is withdrawn or the package form changes.</p>
        )}
      </div>
      <div className="space-y-1">
        <h3 className="font-medium">What is signed off</h3>
        <blockquote className="border-l-2 pl-3">{signoffStatement(data.form_version)}</blockquote>
        <p className="text-muted-foreground">It covers this form version and every earlier one. A newer version needs a new sign-off. Sending records to anyone other than the client needs a separate review.</p>
      </div>
      {!signed && !data.can_sign && (data.signers.length > 0 || !data.staff) && (
        <p className="break-words">
          {data.signers.length ? `Ask one of these people to sign it here: ${data.signers.join(", ")}.`
            : `Nobody can sign this yet. Ask an administrator to name ${firstSigner} here.`}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {!signed && data.can_sign && <Button className="min-h-11" onClick={() => onChoose("signed")}>Review and sign off</Button>}
        {data.state !== "never" && data.state !== "withdrawn" && data.can_withdraw && (
          <Button variant="outline" className="min-h-11" onClick={() => onChoose("withdrawn")}>Withdraw sign-off</Button>
        )}
      </div>
      {data.staff && <RecordsSigners actor={actor} staff={data.staff} />}
      {data.history.length > 0 && (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center font-medium">Sign-off history</summary>
          <ol className="space-y-3">
            {data.history.map((item) => (
              <li key={item.id}>
                <p className="font-medium">{item.action === "signed" ? "Signed" : "Withdrawn"} by {item.actor_name} · {signedAt(item.created_at)}</p>
                <p className="whitespace-pre-wrap break-words text-muted-foreground">Form version {item.form_version}. {item.note}</p>
              </li>
            ))}
          </ol>
          {data.history.length === 20 && <p className="mt-3 text-muted-foreground">Showing the 20 latest.</p>}
        </details>
      )}
    </div>
  );
}

interface SignoffDialogProps { actor: string; data: RecordsSignoff; action: RecordsSignoffAction; onClose: () => void }
function SignoffDialog({ actor, data, action, onClose }: SignoffDialogProps) {
  const cache = useQueryClient();
  const [note, setNote] = useState("");
  const signing = action === "signed";
  // What was on screen when this opened is what gets signed, even if a refresh arrives meanwhile.
  const [shown] = useState({ expectedVersion: data.version, formVersion: data.form_version });
  // The same save keeps its id, so trying again after a lost reply cannot save twice.
  const attempt = useRef({ id: "", note: "" });
  const save = useMutation({
    retry: false,
    mutationFn: () => {
      if (attempt.current.note !== note.trim()) attempt.current = { id: crypto.randomUUID(), note: note.trim() };
      return saveRecordsSignoff(actor, { ...attempt.current, ...shown, action });
    },
    onSuccess: async () => {
      toast.success(signing ? "Records release signed off" : "Records release sign-off withdrawn");
      onClose();
      // The patient chart keeps its own copy of whether packages can be confirmed.
      await Promise.all([refreshClinicSettings(cache), cache.invalidateQueries({ queryKey: ["release-candidates-v13"] })]);
    },
    onError: (error) => { if (errorCode(error) === "PT409") void refreshClinicSettings(cache); },
  });
  const code = errorCode(save.error);
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{signing ? "Sign off records release?" : "Withdraw the records release sign-off?"}</DialogTitle>
          <DialogDescription>
            {signing ? "First open a patient chart and preview a complete records package. Previews work without this sign-off."
              : "Staff will not be able to confirm or send records packages, and links already texted for them stop opening. Emails already sent cannot be recalled. Only a named veterinarian can sign again."}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
          {signing && <blockquote className="border-l-2 pl-3 text-sm">{signoffStatement(shown.formVersion)}</blockquote>}
          <div className="space-y-2">
            <Label htmlFor="records-signoff-note">{signing ? "What did you review, and where is that kept?" : "Reason"}</Label>
            <Textarea id="records-signoff-note" required maxLength={2000} value={note} disabled={save.isPending} onChange={(event) => setNote(event.target.value)} />
          </div>
          {save.isError && (
            <p role="alert" className="text-sm text-destructive">
              {code === "PT409" ? "Someone else just changed this. Close this and check the sign-off again."
                : code === "23514" || code === "42501" ? (save.error as { message?: string }).message
                : "We could not confirm the save. Try again; it will not be saved twice."}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" variant={signing ? "default" : "destructive"} disabled={save.isPending || !note.trim() || code === "PT409"}>
              {save.isPending ? "Saving…" : signing ? "Sign off" : "Withdraw sign-off"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
