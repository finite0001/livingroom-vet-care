import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { PlannedProcedureActions } from "../../procedures/PlannedProcedureActions";
import { ProcedureVisitPanel } from "../../procedures/ProcedureVisitPanel";
import { readEncounterAppointmentPlan } from "./api";

interface EncounterAppointmentPlanProps {
  petId: string;
  clientId?: string;
  encounterId: string;
  showActions: boolean;
  blocked: boolean;
}

export function EncounterAppointmentPlan({ petId, clientId, encounterId, showActions, blocked }: EncounterAppointmentPlanProps) {
  const { session } = useAuth();
  const actorId = session?.user.id ?? "";
  const query = useQuery({
    queryKey: ["encounter-appointment-plan", actorId, petId, encounterId],
    queryFn: () => readEncounterAppointmentPlan(actorId, petId, encounterId),
    enabled: Boolean(actorId),
    retry: false,
  });

  if (!actorId) return null;
  if (query.isPending) return <p role="status" className="text-sm">Checking for planned procedures…</p>;
  if (query.isError) return <p role="alert" className="text-sm text-destructive">
    Could not load planned procedures. {" "}
    <Button variant="link" onClick={() => void query.refetch()}>Retry</Button>
  </p>;
  const plan = query.data;
  if (!plan) return null;

  return <section aria-label="Planned procedures" className="space-y-2 rounded-md border p-4">
    <h4 className="font-semibold">Planned procedures</h4>
    <p className="text-sm text-muted-foreground">From appointment revision {plan.appointment_version}. Record completed care in the appropriate clinical workflow.</p>
    <ul className="list-disc space-y-1 pl-5 text-sm">
      {plan.planned_procedures.map((procedure) => <li key={procedure.id}>{procedure.name}</li>)}
    </ul>
    <ProcedureVisitPanel
      appointmentId={plan.appointment_id}
      petId={petId}
      clientId={clientId}
      encounterId={encounterId}
      disabled={blocked}
    />
    {!blocked && (plan.actionable || !showActions) && <PlannedProcedureActions
      clinical={showActions && plan.actionable}
      petId={petId}
      clientId={clientId}
      encounterId={encounterId}
      appointmentId={plan.appointment_id}
      procedures={plan.planned_procedures}
    />}
  </section>;
}
