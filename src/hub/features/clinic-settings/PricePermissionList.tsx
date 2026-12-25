import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { SectionCard } from "@/hub/components/shared/SectionCard";
import type { PriceStaff } from "@/shared/clinic-settings-schemas";
import { errorCode, notInstalled, refreshClinicSettings, savePricePermission } from "@/shared/clinic-settings-api";
import { usePricePermissions } from "./use-price-permission";

interface PricePermissionListProps { actor: string }

/** Lets an administrator choose who else may change prices. */
export function PricePermissionList({ actor }: PricePermissionListProps) {
  const permissions = usePricePermissions();
  const [choice, setChoice] = useState<PriceStaff | null>(null);
  if (notInstalled(permissions.error)) return null;
  // An administrator always can, so only the people with a choice are listed.
  const people = permissions.data?.staff?.filter((person) => !person.admin && (person.active || person.granted)) ?? [];
  return (
    <SectionCard title="Who can change prices" description="Administrators always can. Approve anyone else here.">
      {permissions.isPending ? <LoadingState compact label="Loading price permissions…" />
        : permissions.isError ? <LoadErrorState compact label="Price permissions" onRetry={() => void permissions.refetch()} />
        : people.length === 0 ? <p className="text-sm text-muted-foreground">Everyone with access is an administrator.</p>
        : (
          <ul className="divide-y">
            {people.map((person) => (
              <li key={person.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-[1_1_12rem]">
                  <p className="break-words font-medium">{person.name}</p>
                  <p className="break-words text-sm text-muted-foreground">
                    {!person.granted ? "Can see prices only"
                      : `${person.active ? "Can change prices" : "Access is off; can change prices again if it is turned on"}${person.changed_by ? `. Approved by ${person.changed_by}` : ""}`}
                  </p>
                </div>
                <Button variant="outline" className="min-h-11" onClick={() => setChoice(person)}
                  aria-label={`${person.granted ? "Stop" : "Approve"} price changes for ${person.name}`}>
                  {person.granted ? "Stop price changes" : "Approve"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      {choice && <PriceChoice key={choice.id} actor={actor} person={choice} onClose={() => setChoice(null)} />}
    </SectionCard>
  );
}

interface PriceChoiceProps { actor: string; person: PriceStaff; onClose: () => void }
function PriceChoice({ actor, person, onClose }: PriceChoiceProps) {
  const cache = useQueryClient();
  const [reason, setReason] = useState("");
  const granted = !person.granted;
  // The same save keeps its id, so trying again after a lost reply cannot save twice.
  const attempt = useRef({ id: "", reason: "" });
  const save = useMutation({
    retry: false,
    mutationFn: () => {
      if (attempt.current.reason !== reason.trim()) attempt.current = { id: crypto.randomUUID(), reason: reason.trim() };
      return savePricePermission(actor, { ...attempt.current, staffId: person.id, expectedVersion: person.version, granted });
    },
    onSuccess: async () => {
      toast.success(granted ? `${person.name} can change prices` : `${person.name} can no longer change prices`);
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
          <DialogTitle>{granted ? `Let ${person.name} change prices?` : `Stop ${person.name} changing prices?`}</DialogTitle>
          <DialogDescription>
            {granted ? "They will be able to change product and service prices and how procedures are billed."
              : "They will still see every price. Prices they already set stay the same."}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
          <div className="space-y-2">
            <Label htmlFor="price-permission-reason">Reason</Label>
            <Input id="price-permission-reason" required maxLength={500} value={reason} disabled={save.isPending} onChange={(event) => setReason(event.target.value)} />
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
              {save.isPending ? "Saving…" : granted ? "Approve price changes" : "Stop price changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
