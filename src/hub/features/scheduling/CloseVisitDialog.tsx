import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { Tables } from "@/integrations/supabase/types";
import { formatDenverTime } from "./time";
import { useAppointmentStatus } from "./use-appointment-status";
import { visitActions } from "./visit-status";

interface CloseVisitDialogProps {
  visit: Tables<"appointments">;
  petName: string;
  status: "CANCELLED" | "NO_SHOW";
  close: () => void;
}

/** Cancel or no-show, asked once because neither can be undone. */
export function CloseVisitDialog({ visit, petName, status, close }: CloseVisitDialogProps) {
  const update = useAppointmentStatus();
  const name = `${petName}'s ${formatDenverTime(visit.scheduled_at)} visit`;
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !update.isPending) close(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {status === "CANCELLED" ? `Cancel ${name}?` : `Mark ${name} as a no-show?`}
          </AlertDialogTitle>
          <AlertDialogDescription>This can't be undone.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-11" disabled={update.isPending}>Keep visit</AlertDialogCancel>
          <Button variant="destructive" className="min-h-11" disabled={update.isPending}
            onClick={() => update.mutate({ appointment: visit, status }, { onSuccess: close })}>
            {update.isPending ? "Saving…" : visitActions[status].label}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
