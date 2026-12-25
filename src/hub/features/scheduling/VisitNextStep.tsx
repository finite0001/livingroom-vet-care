import { Button } from "@/components/ui/button";
import type { Tables } from "@/integrations/supabase/types";
import type { useAppointmentStatus } from "./use-appointment-status";
import type { useCompletionCheck } from "./use-completion-check";
import { visitActions } from "./visit-status";

interface VisitNextStepProps {
  visit: Tables<"appointments">;
  /** Given where visits sit close together, so each button says whose it is. */
  petName?: string;
  update: ReturnType<typeof useAppointmentStatus>;
  completion: ReturnType<typeof useCompletionCheck>;
  /** Where the visit's consents are handled: an action here, or a link to it. */
  reviewConsent: (() => void) | string;
  /** The visit has a card of its own, so its button can say more. */
  full?: boolean;
}

/** A visit's one next step: check in, then complete. Completing always runs the note and consent check. */
export function VisitNextStep({ visit, petName, update, completion, reviewConsent, full }: VisitNextStepProps) {
  if (visit.status !== "SCHEDULED" && visit.status !== "CONFIRMED") return null;
  const next = visit.status === "SCHEDULED" ? "CONFIRMED" : "COMPLETED";
  const save = () => update.mutate({ appointment: visit, status: next });
  const label = visitActions[next][full ? "fullLabel" : "label"];
  return (
    <Button
      size={full ? "default" : "sm"}
      variant={next === "CONFIRMED" && !full ? "outline" : "default"}
      className="guided-touch min-h-11"
      aria-label={petName ? `${label} ${petName}` : undefined}
      disabled={update.isPending || completion.checking}
      onClick={() =>
        next === "CONFIRMED"
          ? save()
          : void completion.check({
              saved: visit.pet_id ? { id: visit.id, petId: visit.pet_id, clientId: visit.client_id } : null,
              reviewConsent,
              proceed: save,
            })
      }
    >
      {label}
    </Button>
  );
}
