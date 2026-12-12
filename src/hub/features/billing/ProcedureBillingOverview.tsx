import { Link } from "react-router-dom";
import {
  billingAmount, billingDecisionLabels, invoiceLabel, visitTreatmentsHref, type ProcedureBillingItem,
} from "./procedure-billing";

interface ProcedureBillingOverviewProps {
  item: ProcedureBillingItem;
  petId: string;
  appointmentId: string;
  compact?: boolean;
}

export function ProcedureBillingOverview({ item, petId, appointmentId, compact }: ProcedureBillingOverviewProps) {
  const { pricing, estimate, invoice } = item;
  const current = pricing?.current && pricing.procedure_version === item.procedure_version;
  return (
    <div className="space-y-1 text-sm">
      {current ? (
        <>
          <p className="font-medium">{pricing.service
            ? pricing.service.name + " · " + billingAmount(pricing.service.unit_price_cents) + " / " + pricing.service.unit
            : billingDecisionLabels[pricing.decision]}</p>
          {!compact && <p className="break-words text-muted-foreground">Staff note · {pricing.review_note}</p>}
          {pricing.decision === "treatment" && (
            <Link className="inline-flex min-h-11 items-center text-primary underline" to={visitTreatmentsHref(petId, appointmentId)}>
              Review this visit’s recorded treatments
            </Link>
          )}
          {pricing.decision === "included" && <p>No separate fee for this item.</p>}
        </>
      ) : (
        <p>
          {pricing ? "The procedure or fee changed. " : "No billing decision yet. "}
          <Link className="text-primary underline" to="/hub/procedures">Review procedure billing</Link>
        </p>
      )}
      {estimate && (
        <p>
          Estimate revision {estimate.draft_version} · {billingAmount(estimate.total_cents)} · {estimate.status}
          {!compact && estimate.decided_at && " · " + new Date(estimate.decided_at).toLocaleString("en-US", { timeZone: "America/Denver" }) + " MT"}
        </p>
      )}
      {invoice && <p>{invoiceLabel(invoice)} · {invoice.invoice_id.slice(0, 8)} · {invoice.description} {billingAmount(invoice.amount_cents)}</p>}
    </div>
  );
}
