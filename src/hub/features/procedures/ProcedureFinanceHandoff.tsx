import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { ProcedureBillingOverview } from "../billing/ProcedureBillingOverview";
import { procedureBillingHref } from "../billing/procedure-billing";
import { useProcedureBilling } from "../billing/use-procedure-billing";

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
  const { session } = useAuth();
  const billing = useProcedureBilling(session?.user.id, petId, encounterId);
  const item = !billing.isError && billing.data?.client_id === clientId && billing.data.appointment_id === appointmentId
    ? billing.data.procedures.find(p => p.procedure_id === procedureId)
    : undefined;
  const source = {
    pet_id: petId, appointment_id: appointmentId, encounter_id: encounterId, procedure_id: procedureId,
  };
  if (item && !billing.data?.actionable) {
    return <ProcedureBillingOverview compact item={item} petId={petId} appointmentId={appointmentId} />;
  }
  const decision = item?.pricing?.current && item.pricing.decision;
  const canBill = decision === "service" || decision === "case_specific";
  const estimateLabel = item?.estimate ? "Review estimate" : "Prepare estimate";
  const invoiceLabel = item?.invoice?.status === "issued" ? "Review invoice and payment"
    : item?.invoice?.status === "draft" ? "Review draft invoice"
    : canBill ? "Prepare draft invoice" : decision === "treatment" ? "Review treatment charge" : "Find issued invoice";
  return (
    <div className="space-y-2">
      {item && <ProcedureBillingOverview compact item={item} petId={petId} appointmentId={appointmentId} />}
      {billing.isError && <p className="text-sm text-muted-foreground">Visit billing status unavailable.</p>}
      <div className="flex flex-wrap gap-2">
        {(item?.estimate || !decision || canBill) && (
          <Button asChild variant="outline" className="min-h-11">
            <Link aria-label={estimateLabel + " for " + procedureName} to={procedureBillingHref(clientId, "estimates", source)}>
              {estimateLabel}
            </Link>
          </Button>
        )}
        <Button asChild variant="outline" className="min-h-11">
          <Link aria-label={invoiceLabel + " for the patient’s " + procedureName + " visit"} to={procedureBillingHref(clientId, "invoices", source)}>
            {invoiceLabel}
          </Link>
        </Button>
      </div>
    </div>
  );
}
