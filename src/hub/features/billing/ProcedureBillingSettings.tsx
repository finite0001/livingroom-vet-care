import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hub/contexts/auth-context";
import { PriceLockedNote } from "@/hub/features/clinic-settings/PriceLockedNote";
import { usePriceLocked } from "@/hub/features/clinic-settings/use-price-permission";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { Procedure } from "../procedures/api";
import {
  billingAmount, billingDecisionLabels, pricingSchema,
  type ProcedurePricing, type ReviewedService,
} from "./procedure-billing";
import { billingRpc, useBillingReviews } from "./use-procedure-billing";
import { ProcedureServicePicker } from "./ProcedureServicePicker";

interface ProcedureBillingSettingsProps {
  procedures: Procedure[];
}
interface BillingReviewProps {
  actor: string;
  item: Procedure;
  current?: ProcedurePricing;
  onSaved: (message: string) => void;
  onBusy: (value: boolean) => void;
}

function BillingReview({ actor, item, current, onSaved, onBusy }: BillingReviewProps) {
  const [decision, setDecision] = useState<ProcedurePricing["decision"] | "">("");
  const [service, setService] = useState<ReviewedService | null>(null);
  const [note, setNote] = useState("");
  const [review, setReview] = useState<string | null>(null);
  const cache = useQueryClient();
  const priceLocked = usePriceLocked();
  const save = useMutation({
    retry: false,
    mutationFn: async (id: string) => {
      const saved = pricingSchema.parse(await billingRpc("save_procedure_billing_review", {
        p_actor_id: actor, p_id: id, p_procedure_id: item.id, p_procedure_version: item.version,
        p_expected_version: current?.version ?? null, p_decision: decision,
        p_product_id: service?.id ?? null, p_product_version: service?.version ?? null,
        p_review_note: note.trim(),
      }));
      if (saved.id !== id || saved.actor_id !== actor || saved.procedure_id !== item.id ||
          saved.procedure_version !== item.version || saved.version !== (current?.version ?? 0) + 1 ||
          saved.decision !== decision || saved.service?.id !== service?.id ||
          saved.service?.version !== service?.version || saved.service?.unit_price_cents !== service?.unit_price_cents ||
          saved.review_note !== note.trim()) throw new Error("Review receipt mismatch");
      return saved;
    },
    onMutate: () => onBusy(true),
    onSuccess: () => onSaved("Billing decision saved for " + item.name + "."),
    onSettled: async () => {
      await Promise.all(["procedure-billing-reviews", "procedure-billing", "procedure-service-catalog", "procedure-visit"].map(key =>
        cache.invalidateQueries({ queryKey: [key, actor] })));
      onBusy(false);
    },
  });
  const treatmentEligible = item.category === "vaccines" || item.category === "urgent_care";
  const ready = decision && (decision !== "service" || service) &&
    (decision !== "treatment" || treatmentEligible) && note.trim();
  return (
    <div className="space-y-3 border-t pt-3">
      {item.name === "Technician Appointment" && item.category === "wellness" && (
        <p className="rounded-md border bg-muted p-3 text-sm">
          The budget suggests $50 per technician appointment for planning only. No fee is preset.
          Confirm the approved price in the service catalog before linking it.
        </p>
      )}
      {current && (
        <div className="space-y-1 text-sm">
          <p className="font-medium">
            {current.current && current.procedure_version === item.version ? "Current decision" : "Needs review"}
            {" · "}{billingDecisionLabels[current.decision]} · revision {current.version}
          </p>
          {current.service && <p>{current.service.name} · {billingAmount(current.service.unit_price_cents)} / {current.service.unit}</p>}
          <p className="break-words text-muted-foreground">{current.review_note}</p>
        </div>
      )}
      {priceLocked && <PriceLockedNote />}
      <fieldset disabled={priceLocked || save.isPending || Boolean(review)} className="grid min-w-0 gap-3">
        <label className="text-sm">
          Billing decision
          <select className="block min-h-11 w-full rounded-md border border-input bg-background px-2"
            value={decision} onChange={e => {
              setDecision(e.target.value as typeof decision);
              setService(null);
            }}>
            <option value="">Choose how to bill this procedure</option>
            {Object.entries(billingDecisionLabels).filter(([value]) => value !== "treatment" || treatmentEligible)
              .map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select>
        </label>
        {decision === "service" && <ProcedureServicePicker selected={service} onSelect={setService} />}
        {decision === "treatment" && <p className="text-sm">Link the recorded {item.category === "vaccines" ? "vaccine" : "medication"} charge on the visit without adding a second service.</p>}
        {decision === "included" && <p className="text-sm">Describe the fee or bundle that covers this procedure. No separate line will be suggested.</p>}
        {decision === "case_specific" && <p className="text-sm">Staff select the priced service and quantity when reviewing each visit.</p>}
        <label className="text-sm">
          Staff review note
          <Textarea maxLength={1000} placeholder="Record the approved unit, covered components or exceptions."
            value={note} onChange={e => setNote(e.target.value)} />
        </label>
      </fieldset>
      {save.isError && <p role="alert" className="text-sm text-destructive">
        Could not confirm this decision. Check the current procedure and catalog. Retry the same review if unchanged.
      </p>}
      {review && decision ? (
        <div className="space-y-2 rounded-md border bg-muted p-3 text-sm">
          <p>{item.name} · {billingDecisionLabels[decision]}</p>
          {service && <p>{service.name} · {billingAmount(service.unit_price_cents)} / {service.unit} · catalog revision {service.version}</p>}
          <p>Saved amounts stay in history. Review open proposals and estimates again before issuing an invoice.</p>
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11" disabled={save.isPending} onClick={() => save.mutate(review)}>
              {save.isPending ? "Saving…" : "Save reviewed billing decision"}
            </Button>
            <Button variant="outline" className="min-h-11" disabled={save.isPending} onClick={() => { save.reset(); setReview(null); }}>Edit review</Button>
          </div>
        </div>
      ) : (
        <Button className="min-h-11" disabled={priceLocked || !ready} onClick={() => setReview(crypto.randomUUID())}>Review billing decision</Button>
      )}
    </div>
  );
}

export function ProcedureBillingSettings({ procedures }: ProcedureBillingSettingsProps) {
  const { session } = useAuth();
  const actor = session?.user.id;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const reviews = useBillingReviews(actor, open);
  const provided = procedures.filter(p => p.provided);
  const item = provided.find(p => p.id === selected);
  const current = reviews.data?.find(r => r.procedure_id === selected);
  const reviewed = provided.filter(p => reviews.data?.some(r => r.procedure_id === p.id &&
    r.current && r.procedure_version === p.version)).length;
  return (
    <details className="rounded-lg border bg-card p-4" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer py-2 font-medium">Procedure billing</summary>
      <div className="max-w-2xl space-y-3 pt-2">
        <p className="text-sm text-muted-foreground">
          Choose how each offered procedure is billed. Saving a booking never adds a charge or sends a request.
        </p>
        {reviews.isError ? (
          <p role="alert" className="text-sm">Billing decisions unavailable. <Button variant="outline" onClick={() => void reviews.refetch()}>Refresh billing</Button></p>
        ) : reviews.data && actor ? (
          <>
            <p className="text-sm">{reviewed} of {provided.length} offered procedures have a current decision.</p>
            <label className="block text-sm">
              Procedure to review
              <select className="block min-h-11 w-full rounded-md border border-input bg-background px-2"
                value={item?.id ?? ""} disabled={busy}
                onChange={e => { setSelected(e.target.value); setNotice(""); }}>
                <option value="">Select an offered procedure</option>
                {provided.map(p => {
                  const review = reviews.data.find(r => r.procedure_id === p.id);
                  const status = review?.current && review.procedure_version === p.version
                    ? billingDecisionLabels[review.decision] : "Needs review";
                  return <option key={p.id} value={p.id}>{p.name} · {status}</option>;
                })}
              </select>
            </label>
            {notice && <p role="status" className="text-sm">{notice}</p>}
            {item && <BillingReview key={[actor, item.id, item.version, current?.id].join(":")}
              actor={actor} item={item} current={current} onSaved={setNotice} onBusy={setBusy} />}
          </>
        ) : <p role="status">Loading billing decisions…</p>}
      </div>
    </details>
  );
}
