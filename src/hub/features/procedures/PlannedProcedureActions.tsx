import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { listProcedures } from "./api";
import { ProcedureCareHandoff } from "./ProcedureCareHandoff";
import { ProcedureFinanceHandoff } from "./ProcedureFinanceHandoff";

interface PlannedProcedureActionsProps {
  petId: string;
  clientId?: string;
  appointmentId: string;
  encounterId: string;
  procedures: { id: string; name: string; version: number }[];
}

export function PlannedProcedureActions({
  petId,
  clientId,
  appointmentId,
  encounterId,
  procedures,
}: PlannedProcedureActionsProps) {
  const { user } = useAuth();
  const catalog = useQuery({
    queryKey: ["procedures"],
    queryFn: listProcedures,
    enabled: Boolean(user && procedures.length),
    retry: false,
  });
  const actions = procedures.flatMap((procedure) => {
    const entry = catalog.data?.find((candidate) => candidate.id === procedure.id);
    const isVaccine = entry?.category === "vaccines";
    const isLab = entry?.category === "diagnostics" && entry.subcategory === "laboratory";
    if (!isVaccine && !isLab) return [];
    const query = new URLSearchParams({
      tab: "medical",
      section: isVaccine ? "treatments" : "labs",
      [isVaccine ? "usage_appointment" : "planned_appointment"]: appointmentId,
      planned_encounter: encounterId,
      planned_procedure: procedure.id,
    });
    return [{
      id: procedure.id,
      label: isVaccine ? `Open treatment for ${procedure.name}` : `Open lab work for ${procedure.name}`,
      to: `/hub/patient/${petId}?${query}`,
    }];
  });

  return (
    <div className="space-y-3">
      {catalog.isError && <p role="alert" className="text-sm text-destructive">Lab and vaccine shortcuts could not load.</p>}
      {actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => (
            <Button key={action.id} asChild variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal break-words text-left">
              <Link to={action.to}>{action.label}</Link>
            </Button>
          ))}
        </div>
      )}
      <ProcedureCareHandoff petId={petId} appointmentId={appointmentId} encounterId={encounterId} />
      {clientId && (
        <details className="space-y-2">
          <summary className="cursor-pointer py-2 text-sm font-medium">Estimates and payment</summary>
          <ul className="space-y-2">
            {procedures.map((procedure) => (
              <li key={procedure.id} className="space-y-1 rounded-md border p-2">
                <p className="text-sm font-medium">{procedure.name}</p>
                <ProcedureFinanceHandoff
                  clientId={clientId}
                  petId={petId}
                  appointmentId={appointmentId}
                  encounterId={encounterId}
                  procedureId={procedure.id}
                  procedureName={procedure.name}
                />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
