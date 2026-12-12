import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { householdHref } from "../patient-360/model";

interface ProcedureFinanceHandoffProps {
  clientId: string;
  petId: string;
  appointmentId: string;
  encounterId: string;
  procedureId: string;
  procedureName: string;
}

export function ProcedureFinanceHandoff({
  clientId,
  petId,
  appointmentId,
  encounterId,
  procedureId,
  procedureName,
}: ProcedureFinanceHandoffProps) {
  const context = new URLSearchParams({
    planned_pet: petId,
    planned_appointment: appointmentId,
    planned_encounter: encounterId,
    planned_procedure: procedureId,
  });
  return (
    <div className="flex flex-wrap gap-2">
      <Button asChild variant="outline" className="min-h-11">
        <Link aria-label={`Prepare estimate for ${procedureName}`} to={`${householdHref(clientId, "billing", "estimates")}&${context}`}>
          Prepare estimate
        </Link>
      </Button>
      <Button asChild variant="outline" className="min-h-11">
        <Link aria-label={`Find issued invoice for the patient’s ${procedureName} visit`} to={`${householdHref(clientId, "billing", "invoices")}&${context}`}>
          Find issued invoice
        </Link>
      </Button>
    </div>
  );
}
