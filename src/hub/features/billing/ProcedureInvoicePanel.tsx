import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Tables } from "@/integrations/supabase/types";
import { ProcedureServicePicker } from "./ProcedureServicePicker";
import { ProcedureBillingOverview } from "./ProcedureBillingOverview";
import { billingRpc } from "./use-procedure-billing";
import {
  billingAmount, invoiceSchema, procedureBillingHref, procedureInvoiceLive, procedureSource, serviceTotalCents,
  type ProcedureBilling, type ProcedureBillingItem, type ReviewedService,
} from "./procedure-billing";

interface ProcedureInvoicePanelProps {
  actor: string;
  visit: ProcedureBilling;
  item: ProcedureBillingItem;
  drafts: Tables<"billing_invoices">[];
  disabled: boolean;
  onOpen: (id: string) => void;
  onPending: (value: boolean) => void;
}
interface ChargeReview {
  rpc: "link_procedure_treatment_charge" | "add_procedure_invoice_service";
  args: Record<string, unknown>;
  invoice: string;
  item: string;
  label: string;
  amount: string;
  fingerprint: string;
}
const selectClass = "block min-h-11 w-full rounded-md border border-input bg-background px-2";
const knownRejection = (error: unknown) =>
  error && typeof error === "object" && "code" in error &&
    ["PT409", "23514", "23503", "42501", "22P02", "22003", "23505"].includes(String(error.code));

export function ProcedureInvoicePanel({
  actor, visit, item, drafts, disabled, onOpen, onPending,
}: ProcedureInvoicePanelProps) {
  const cache = useQueryClient();
  const [caseService, setCaseService] = useState<ReviewedService | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [target, setTarget] = useState("");
  const [treatmentId, setTreatmentId] = useState("");
  const [review, setReview] = useState<ChargeReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const lock = useRef(false);
  const { pricing, invoice, estimate } = item;
  const source = procedureSource(visit, item);
  const active = procedureInvoiceLive(invoice);
  const fromTreatment = pricing?.decision === "treatment";
  const treatments = visit.treatments.filter(t => t.procedure_ids.includes(item.procedure_id));
  const treatment = treatments.find(t => t.id === treatmentId);
  const accepted = estimate?.status === "accepted";
  const needsReview = estimate && (!accepted || estimate.source.review_id !== source?.review_id);
  const service = accepted ? estimate.service : pricing?.decision === "case_specific" ? caseService : pricing?.service;
  const units = accepted ? estimate.quantity : quantity;
  const amount = service && serviceTotalCents(service, units);
  const draft = drafts.find(row => row.id === target);
  const fingerprint = JSON.stringify([
    actor, source, estimate?.estimate_id, estimate?.publication_id, estimate?.draft_version,
    estimate?.status, service, units, treatment, target, draft?.version,
  ]);
  const changed = Boolean(review && fingerprint !== review.fingerprint);
  const canPrepare = source && !needsReview && !active && pricing?.decision !== "included" &&
    (fromTreatment ? treatment : service && amount && (!target || draft));

  useEffect(() => {
    onPending(busy || uncertain);
    return () => onPending(false);
  }, [onPending, busy, uncertain]);

  function prepare() {
    if (!canPrepare || disabled || lock.current || review) return;
    setError("");
    setNotice("");
    const shared = { p_actor_id: actor, p_client_id: visit.client_id, p_pet_id: visit.pet_id, p_source: source };
    if (fromTreatment && treatment) {
      setReview({
        rpc: "link_procedure_treatment_charge", fingerprint,
        item: treatment.id, invoice: treatment.invoice_id, label: treatment.description, amount: treatment.amount_cents,
        args: {
          ...shared, p_treatment_id: treatment.id, p_event_version: treatment.event_version,
          p_invoice_id: treatment.invoice_id, p_expected_version: treatment.invoice_version,
        },
      });
    } else if (service && amount) {
      const id = crypto.randomUUID();
      const invoiceId = draft?.id ?? crypto.randomUUID();
      setReview({
        rpc: "add_procedure_invoice_service", fingerprint, item: id, invoice: invoiceId,
        label: service.name + " · " + units + " × " + billingAmount(service.unit_price_cents) + " / " + service.unit,
        amount,
        args: {
          ...shared, p_item_id: id, p_invoice_id: invoiceId, p_expected_version: draft?.version ?? null,
          p_product_id: service.id, p_product_version: service.version, p_quantity: units,
          p_estimate_id: estimate?.estimate_id ?? null, p_draft_version: estimate?.draft_version ?? null,
          p_publication_id: estimate?.publication_id ?? null,
        },
      });
    }
  }

  async function submit() {
    if (!review || lock.current || (!uncertain && (disabled || changed || !canPrepare))) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = invoiceSchema.parse(await billingRpc(review.rpc, review.args));
      if (saved.item_id !== review.item || saved.invoice_id !== review.invoice || saved.amount_cents !== review.amount ||
          saved.review_id !== pricing?.id || (saved.treatment_id !== null) !== fromTreatment ||
          saved.publication_id !== (estimate?.publication_id ?? null)) throw new Error("Invoice evidence differs.");
      setReview(null);
      setUncertain(false);
      setNotice(fromTreatment ? "Existing treatment charge linked. No new line was added." : "Service proposed on the draft. It will post only when you issue the invoice.");
      onOpen(saved.invoice_id);
    } catch (failure) {
      if (knownRejection(failure)) {
        setReview(null);
        setUncertain(false);
        setError("The server rejected this entry. Review the latest visit, patient and invoice before trying again.");
      } else {
        setUncertain(true);
        setError("The result is uncertain. Retry this same request to recover the saved line.");
      }
    } finally {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["procedure-billing", actor, visit.pet_id, visit.encounter_id] }),
        cache.invalidateQueries({ queryKey: ["procedure-visit", actor, visit.appointment_id] }),
        cache.invalidateQueries({ queryKey: ["procedure-billing-origins", actor, visit.client_id] }),
        cache.invalidateQueries({ queryKey: ["household-invoices", visit.client_id] }),
        cache.invalidateQueries({ queryKey: ["billing", "drafts", visit.client_id] }),
        cache.invalidateQueries({ queryKey: ["invoice", review.invoice] }),
        cache.invalidateQueries({ queryKey: ["invoice-details", review.invoice] }),
      ]);
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 text-sm">
      <ProcedureBillingOverview item={item} petId={visit.pet_id} appointmentId={visit.appointment_id} />
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {active && !uncertain && (
        <Button className="min-h-11" variant="outline" disabled={disabled || busy} onClick={() => onOpen(invoice.invoice_id)}>
          {invoice.status === "issued" ? "Review linked invoice and payment" : "Open linked draft invoice"}
        </Button>
      )}
      {!active && !review && needsReview && (
        <p>
          {fromTreatment || pricing?.decision === "included"
            ? "The fee coverage changed. Withdraw any active publication and retire the earlier proposal before continuing."
            : "Confirm a current, accepted estimate for the reviewed service first."}{" "}
          <Link className="text-primary underline" to={procedureBillingHref(visit.client_id, "estimates", { ...visit, procedure_id: item.procedure_id })}>
            Review linked estimate
          </Link>
        </p>
      )}
      {source && !active && !review && !needsReview && pricing.decision !== "included" && (
        <fieldset disabled={disabled || busy} className="grid min-w-0 max-w-xl gap-3">
          {fromTreatment ? (
            <>
              <p>Choose the existing charge for an uncorrected treatment recorded on this appointment. Linking it adds no service or stock movement.</p>
              <label>
                Recorded treatment charge
                <select className={selectClass} value={treatmentId} onChange={e => setTreatmentId(e.target.value)}>
                  <option value="">Select a charge on a draft invoice</option>
                  {treatments.map(t => (
                    <option key={t.id} value={t.id}>
                      {t.description} · {billingAmount(t.amount_cents)} · {t.invoice_id.slice(0, 8)} · {new Date(t.administered_at).toLocaleString("en-US", { timeZone: "America/Denver" })} MT
                    </option>
                  ))}
                </select>
              </label>
              {!treatments.length && <p>No matching unlinked treatment charges on draft invoices for this visit.</p>}
            </>
          ) : (
            <>
              {accepted ? (
                <p>Only the accepted procedure line will be added. Review the other estimate lines and any recorded treatments separately.</p>
              ) : (
                <>
                  {pricing.decision === "case_specific" && <ProcedureServicePicker selected={caseService} onSelect={setCaseService} />}
                  <label>
                    Procedure quantity
                    <Input value={quantity} onChange={e => setQuantity(e.target.value)} inputMode="decimal" />
                  </label>
                </>
              )}
              {service && <p>{service.name} · {units} × {billingAmount(service.unit_price_cents)} / {service.unit} · {amount ? billingAmount(amount) : "Enter a positive quantity with up to three decimals."}</p>}
              <label>
                Destination invoice
                <select className={selectClass} value={target} onChange={e => setTarget(e.target.value)}>
                  <option value="">New draft invoice</option>
                  {drafts.map(i => (
                    <option key={i.id} value={i.id}>Draft {i.id.slice(0, 8)} · revision {i.version} · {new Date(i.created_at).toLocaleDateString("en-US", { timeZone: "America/Denver" })}</option>
                  ))}
                </select>
              </label>
              {drafts.length > 0 && <p className="text-muted-foreground">Draft options follow the current invoice page.</p>}
            </>
          )}
          <Button className="min-h-11 justify-self-start" variant="outline" disabled={!canPrepare} onClick={prepare}>
            {fromTreatment ? "Review treatment link" : "Review procedure charge"}
          </Button>
        </fieldset>
      )}
      {review && (
        <div className="space-y-2 rounded-md border bg-muted p-3">
          <p className="font-medium">{review.label} · {billingAmount(review.amount)}</p>
          <p>{fromTreatment || draft ? "Draft " + review.invoice.slice(0, 8) : "New draft invoice"}. No payment, message or invoice issuance occurs here.</p>
          {changed && !uncertain && <p role="alert">Visit or invoice details changed. Review again.</p>}
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11" disabled={busy || (!uncertain && (disabled || changed || !canPrepare))} onClick={() => void submit()}>
              {busy ? "Saving…" : uncertain ? "Retry same request" : fromTreatment ? "Link existing treatment charge" : "Save reviewed charge to draft"}
            </Button>
            {!uncertain && <Button className="min-h-11" variant="outline" disabled={busy} onClick={() => setReview(null)}>Edit review</Button>}
          </div>
        </div>
      )}
    </div>
  );
}
