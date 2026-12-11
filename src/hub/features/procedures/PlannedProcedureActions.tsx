import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { listProcedures } from "./api";

interface PlannedProcedureActionsProps {
  petId: string;
  appointmentId: string;
  encounterId: string;
  procedures: { id: string; name: string; version: number }[];
}

export function PlannedProcedureActions({
  petId,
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

  if (catalog.isError) {
    return <p role="alert" className="text-sm text-destructive">Procedure shortcuts could not load.</p>;
  }
  if (!actions.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {actions.map((action) => (
        <Button key={action.id} asChild variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal break-words text-left">
          <Link to={action.to}>{action.label}</Link>
        </Button>
      ))}
    </div>
  );
}
