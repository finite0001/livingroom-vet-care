import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { RecordsSigner } from "@/shared/clinic-settings-schemas";
import { errorCode, refreshClinicSettings, saveRecordsSigner } from "@/shared/clinic-settings-api";
import { firstSigner, signedAt } from "./records-signoff";

interface RecordsSignersProps { actor: string; staff: RecordsSigner[] }

/** Lets an administrator choose which veterinarians may sign off records release. */
export function RecordsSigners({ actor, staff }: RecordsSignersProps) {
  const [choice, setChoice] = useState<RecordsSigner | null>(null);
  const changes = staff.flatMap((person) => person.history.map((item) => ({ ...item, person: person.name })))
    .sort((a, b) => b.changed_at.localeCompare(a.changed_at));
  // Someone removed who is no longer an active veterinarian has nothing left to choose.
  const people = staff.filter((person) => person.named || (person.active && person.veterinarian));
  return (
    <div className="space-y-2">
      <h3 className="font-medium">Who can sign</h3>
      <p className="text-muted-foreground">Only a veterinarian you name here. Being an administrator does not allow signing.</p>
      {!staff.some((person) => person.named) && <p className="font-medium">Nobody is named. Name {firstSigner} so the sign-off can be given.</p>}
      {people.length === 0 ? <p>No one on staff has the veterinarian role yet. Set {firstSigner}'s role in Staff accounts first.</p> : (
        <ul className="divide-y">
          {people.map((person) => (
            <li key={person.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-[1_1_12rem]">
                <p className="break-words font-medium">{person.name}</p>
                <p className="break-words text-muted-foreground">
                  {!person.named ? "Not named"
                    : !person.active ? "Named, but cannot sign while access is off"
                    : !person.veterinarian ? "Named, but cannot sign without the veterinarian role"
                    : `Can sign. Named by ${person.history[0]?.changed_by}`}
                </p>
              </div>
              <Button variant="outline" className="min-h-11" onClick={() => setChoice(person)}
                aria-label={person.named ? `Remove ${person.name} from records signers` : `Name ${person.name} to sign records release`}>
                {person.named ? "Remove" : "Name"}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {changes.length > 0 && (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center font-medium">Who was named, and when</summary>
          <ol className="space-y-3">
            {changes.map((item) => (
              <li key={item.id}>
                <p className="font-medium">{item.person} {item.named ? "named" : "removed"} by {item.changed_by} · {signedAt(item.changed_at)}</p>
                <p className="break-words text-muted-foreground">{item.reason}</p>
              </li>
            ))}
          </ol>
        </details>
      )}
      {choice && <SignerChoice key={choice.id} actor={actor} person={choice} onClose={() => setChoice(null)} />}
    </div>
  );
}

interface SignerChoiceProps { actor: string; person: RecordsSigner; onClose: () => void }
function SignerChoice({ actor, person, onClose }: SignerChoiceProps) {
  const cache = useQueryClient();
  const [reason, setReason] = useState("");
  const named = !person.named;
  // The same save keeps its id, so trying again after a lost reply cannot save twice.
  const attempt = useRef({ id: "", reason: "" });
  const save = useMutation({
    retry: false,
    mutationFn: () => {
      if (attempt.current.reason !== reason.trim()) attempt.current = { id: crypto.randomUUID(), reason: reason.trim() };
      return saveRecordsSigner(actor, { ...attempt.current, staffId: person.id, expectedVersion: person.version, named });
    },
    onSuccess: async () => {
      toast.success(named ? `${person.name} can sign off records release` : `${person.name} can no longer sign off records release`);
      onClose();
      await refreshClinicSettings(cache);
    },
    onError: (error) => { if (errorCode(error) === "PT409") void refreshClinicSettings(cache); },
  });
  const code = errorCode(save.error);
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{named ? `Let ${person.name} sign off records release?` : `Stop ${person.name} signing off records release?`}</DialogTitle>
          <DialogDescription>
            {named ? "They sign it themselves, from their own account. Naming them does not sign anything."
              : "They will not be able to sign again. A sign-off they already gave still counts until it is withdrawn."}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
          <div className="space-y-2">
            <Label htmlFor="records-signer-reason">Reason</Label>
            <Input id="records-signer-reason" required maxLength={500} value={reason} disabled={save.isPending} onChange={(event) => setReason(event.target.value)} />
          </div>
          {save.isError && (
            <p role="alert" className="text-sm text-destructive">
              {code === "PT409" ? "Someone else just changed this. Close this and check the list again."
                : code === "23514" || code === "42501" ? (save.error as { message?: string }).message
                : "We could not confirm the save. Try again; it will not be saved twice."}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending || !reason.trim() || code === "PT409"}>
              {save.isPending ? "Saving…" : named ? "Name as signer" : "Remove"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
