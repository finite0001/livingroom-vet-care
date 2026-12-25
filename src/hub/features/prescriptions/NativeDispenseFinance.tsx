import { refreshMoney } from "../billing/refresh-money";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { NativeDispense } from "./fulfillment-api";
import {
  createNativeDispenseFinanceApi,
  financeDollarsToCents,
  formatFinanceCents,
  type FinanceRead,
  type FinancePreview,
  type FinanceIntent,
} from "./dispense-finance-api";
import { useDispenseFinanceOperation } from "./useDispenseFinanceOperation";
import { BoulderTime } from "../controlled-drugs/BoulderTime";
import { RecordDetails } from "../controlled-drugs/RecordDetails";
import { recordStatusLabel } from "../patient-360/model";
import { distinctLabels, quantityText, saveWords } from "./labels";
interface Props {
  actor: string;
  /** Only an administrator gives a credit or refund. The server decides. */
  isAdmin: boolean;
  dispense: NativeDispense;
  medicationName: string;
  evidenceRevision: number;
  disabled: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onClose: () => void;
}
const labels: Record<string, string> = {
  invoice_not_issued: "Issue the invoice first.",
  checkout_unresolved: "An online payment page for this invoice is still open. Finish or cancel it first.",
  payment_reconciliation: "A payment on this invoice still needs to be matched.",
  credit_capacity_exceeded:
    "That is more than can be credited for this dispense.",
  refund_capacity_exceeded:
    "That is more than the chosen credit or payment allows.",
};
export function NativeDispenseFinance(p: Props) {
  return <Workspace key={`${p.actor}:${p.dispense.id}`} {...p} />;
}
function Workspace({
  actor,
  isAdmin,
  dispense,
  medicationName,
  evidenceRevision,
  disabled,
  onDirtyChange,
  onClose,
}: Props) {
  const cache = useQueryClient(),
    target = useMemo(
      () => ({
        authorization_id: dispense.authorization_id,
        pet_id: dispense.pet_id,
        dispense_id: dispense.id,
      }),
      [dispense],
    );
  const api = useMemo(
    () =>
      createNativeDispenseFinanceApi(
        supabase,
        actor,
        target,
      ),
    [actor, target],
  );
  const [data, setData] = useState<FinanceRead | null>(null),
    [preview, setPreview] = useState<FinancePreview | null>(null),
    [action, setAction] = useState<"credit" | "refund">("credit"),
    [amount, setAmount] = useState(""),
    [reason, setReason] = useState(""),
    [credit, setCredit] = useState(""),
    [payment, setPayment] = useState(""),
    [attest, setAttest] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [stale, setStale] = useState(false);
  const alive = useRef(true),
    generation = useRef(0),
    draft = amount !== "" || reason !== "" || credit !== "" || payment !== "";
  const load = useCallback(async () => {
    const n = ++generation.current;
    setBusy(true);
    try {
      const next = await api.read();
      if (alive.current && n === generation.current) {
        if (next.snapshot.authorization_hash !== dispense.authorization_hash)
          throw new Error(
            "This record does not match the prescription. Refresh and try again.",
          );
        setData(next);
        setStale(false);
        setError("");
      }
    } catch (e) {
      if (alive.current && n === generation.current)
        setError(
          e instanceof Error
            ? e.message
            : "Credits and refunds could not load.",
        );
    } finally {
      if (alive.current && n === generation.current) setBusy(false);
    }
  }, [api, dispense.authorization_hash]);
  const op = useDispenseFinanceOperation({
    actor,
    target,
    parseOperation: api.parseOperation,
    execute: api.execute,
    recover: api.recover,
    close: api.close,
    onClosed: () => {
      setAttest(false);
      setPreview(null);
      void load();
    },
    onConfirmed: (receipt) => {
      setAmount("");
      setReason("");
      setCredit("");
      setPayment("");
      setAttest(false);
      setPreview(null);
      void load();
      void refreshMoney(cache, { invoiceId: receipt.result.invoice_id });
    },
  });
  useEffect(() => {
    if (op.state.phase === "editing" && op.error) {
      setPreview(null);
      setAttest(false);
    }
  }, [op.state.phase, op.error]);
  const dirty = draft || op.dirty;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]); // API is target scoped.
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (dirtyRef.current) setStale(true);
    else void load();
  }, [evidenceRevision, load]);
  const invoiceId = data?.snapshot.invoice.id;
  useEffect(
    () =>
      cache.getQueryCache().subscribe((event) => {
        if (
          event.type !== "updated" ||
          event.action.type !== "invalidate" ||
          !invoiceId
        )
          return;
        const key = event.query.queryKey;
        if (
          !["invoice", "invoice-details", "native-dispense-finance"].includes(
            String(key[0]),
          ) ||
          key[1] !== invoiceId
        )
          return;
        if (dirtyRef.current) setStale(true);
        else void load();
      }),
    [cache, invoiceId, load],
  );
  async function review() {
    if (busy || disabled || op.locked) return;
    setBusy(true);
    setError("");
    try {
      const intent: FinanceIntent = {
        target,
        action,
        amount_cents: financeDollarsToCents(amount),
        reason: reason.trim(),
        credit_id: action === "refund" ? credit : null,
        payment_id: action === "refund" ? payment : null,
      };
      const p = await api.preview(intent);
      if (!alive.current) return;
      setPreview(p);
      setStale(false);
      setAttest(false);
    } catch (e) {
      if (alive.current)
        setError(e instanceof Error ? e.message : "The review could not finish. Try again.");
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  function confirm() {
    if (!preview?.allowed || !attest || stale || disabled) return;
    op.review({
      id: crypto.randomUUID(),
      kind: "record_native_dispense_finance",
      payload: {
        intent: preview.context.intent,
        expected_context_hash: preview.context_hash,
        attest_review: true,
      },
    });
  }
  const pending = op.state.operation?.payload as
    | { intent?: FinanceIntent }
    | undefined;
  const frozen = op.locked || op.state.phase === "review";
  const editable = !disabled && !busy && !frozen;
  const creditNames = distinctLabels(data?.snapshot.credits ?? [], (c) => `${formatFinanceCents(c.amount_cents)} · ${c.reason}`);
  const paymentNames = distinctLabels(data?.snapshot.payments ?? [], (p) => `${formatFinanceCents(p.remaining_cents)} can still be refunded`);
  return (
    <section
      className="space-y-4 rounded-lg border p-4"
      aria-label="Credits and refunds"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold">
            Credits and refunds · {medicationName}
          </h3>
          <p className="text-sm">{quantityText(dispense.quantity, dispense.unit)}, dispensed <BoulderTime at={dispense.dispensed_at} /></p>
          <p className="text-sm text-muted-foreground">
            A credit lowers what the client owes. Setting a refund aside does not mean the money has been paid back. Neither one changes stock or how much can be dispensed.
          </p>
        </div>
        <Button
          variant="outline"
          disabled={busy || op.dirty}
          onClick={() => {
            if (
              !draft ||
              window.confirm("Discard what you entered? It has not been saved.")
            )
              onClose();
          }}
        >
          Close credits and refunds
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {op.error && (
        <p role="alert" className="text-destructive">
          {op.error}
        </p>
      )}
      {op.notice && <p role="status">{op.notice}</p>}
      {stale && (
        <p role="status">
          Something changed since you reviewed this. What you entered is kept. Review it again before saving.
        </p>
      )}
      {data && (
        <>
          <dl className="grid gap-2 text-sm md:grid-cols-3">
            <div>
              <dt>Invoice status</dt> <dd>{recordStatusLabel(data.snapshot.invoice.status)}</dd>
            </div>
            <div>
              <dt>Can be credited now</dt>
              <dd>
                {formatFinanceCents(
                  data.snapshot.capacity.credit_capacity_cents,
                )}
              </dd>
            </div>
            <div>
              <dt>Can be refunded now</dt>
              <dd>
                {data.snapshot.balance
                  ? formatFinanceCents(data.snapshot.balance.refundable_cents)
                  : "Nothing until the invoice is issued"}
              </dd>
            </div>
          </dl>
          <p className="text-xs text-muted-foreground">
            A credit or refund does not settle a difference in counted medicine.
          </p>
        </>
      )}
      {!isAdmin && (
        <p className="text-sm text-muted-foreground">
          Ask an administrator to give a credit or refund for this medication.
        </p>
      )}
      {isAdmin && !frozen && (
        <fieldset disabled={!editable} className="space-y-3">
          <label className="block text-sm">
            What do you want to do? <select
              className="mt-1 block w-full rounded-md border bg-background p-2"
              value={action}
              onChange={(e) => {
                setAction(e.target.value as typeof action);
                setPreview(null);
              }}
            >
              <option value="credit">Credit the invoice</option>
              <option value="refund">
                Set aside a refund for a saved credit
              </option>
            </select>
          </label>
          {action === "refund" && (
            <div className="grid gap-3 md:grid-cols-2">
              <label>
                Saved credit <select
                  aria-label="Saved credit"
                  className="block w-full rounded-md border bg-background p-2"
                  value={credit}
                  onChange={(e) => {
                    setCredit(e.target.value);
                    setPreview(null);
                  }}
                >
                  <option value="">Choose credit</option>
                  {data?.snapshot.credits
                    .filter((c) => c.dispense_id === dispense.id)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {creditNames.get(c.id)}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Payment to refund <select
                  aria-label="Payment to refund"
                  className="block w-full rounded-md border bg-background p-2"
                  value={payment}
                  onChange={(e) => {
                    setPayment(e.target.value);
                    setPreview(null);
                  }}
                >
                  <option value="">Choose payment</option>
                  {data?.snapshot.payments.map((p) => (
                    <option key={p.id} value={p.id}>
                      {paymentNames.get(p.id)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <label className="block">
            Amount in dollars
            <Input
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setPreview(null);
              }}
            />
          </label>
          <label className="block">
            Reason for the credit or refund
            <Textarea
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setPreview(null);
              }}
            />
          </label>
          <Button disabled={!data} onClick={() => void review()}>
            Review before saving
          </Button>
        </fieldset>
      )}
      {isAdmin && preview && !frozen && (
        <div className="space-y-3 rounded-md border p-3">
          <p>
            Reviewed{" "}
            {preview.context.intent.action === "credit"
              ? "credit"
              : "refund to set aside"}
            : {formatFinanceCents(preview.context.intent.amount_cents)}.
            The most allowed now:{" "}
            {formatFinanceCents(preview.context.eligible_amount_cents)}.
          </p>
          <p>{preview.context.intent.reason}</p>
          {preview.blockers.map((b) => (
            <p key={b} role="alert">
              {labels[b] ?? b}
            </p>
          ))}
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={attest}
              onChange={(e) => setAttest(e.target.checked)}
            />
            I reviewed this exact dispense, invoice, amount and reason
            {action === "refund"
              ? " and the linked credit and captured payment"
              : ""}
            .
          </label>
          <Button
            disabled={!preview.allowed || !attest || stale || disabled || busy}
            onClick={confirm}
          >
            Lock these details
          </Button>
        </div>
      )}
      {pending?.intent && (
        <div className="space-y-2 rounded-md border p-3">
          <p>
            Locked: {pending.intent.action === "credit" ? "credit" : "refund to set aside"} ·{" "}
            {formatFinanceCents(pending.intent.amount_cents)} ·{" "}
            {pending.intent.reason}
          </p>
          <RecordDetails items={[{ label: "Save reference", value: op.state.operation?.id }]} />
        </div>
      )}
      {op.state.phase === "review" && (
        <div className="flex gap-2">
          <Button disabled={disabled || stale} onClick={() => void op.commit()}>
            Save credit or refund
          </Button>
          <Button variant="outline" onClick={op.discard}>
            Go back and edit
          </Button>
        </div>
      )}
      {["uncertain", "retryable"].includes(op.state.phase) && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void op.recoverOriginal()}>
            {saveWords.checkSaved}
          </Button>
          <Button variant="outline" onClick={() => void op.closeOriginal()}>
            Finish or close this request
          </Button>
          {op.state.phase === "retryable" && (
            <Button
              variant="outline"
              disabled={disabled}
              onClick={() => void op.commit()}
            >
              {saveWords.sendAgain}
            </Button>
          )}
        </div>
      )}
      {["uncertain", "retryable"].includes(op.state.phase) && (
        <p className="text-sm text-muted-foreground">
          “Finish or close this request” shows the saved result if it went through. If it did not, it closes this request for good so you can review and start again. It never undoes a saved credit or refund.
        </p>
      )}
      {["committing", "recovering"].includes(op.state.phase) && (
        <p role="status">{op.state.phase === "committing" ? saveWords.saving : saveWords.checking}</p>
      )}
      <div className="space-y-2">
        <h4 className="font-medium">Credits and refunds so far</h4>
        <Button
          variant="outline"
          disabled={busy || op.dirty}
          onClick={() => {
            setPreview(null);
            setAttest(false);
            void load();
          }}
        >
          Refresh credits and refunds
        </Button>
        {data?.results.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No credits or refunds for this dispense.
          </p>
        )}
        {data?.results.map((r) => {
          const refund = data.snapshot.refunds.find(
            (f) => f.id === r.refund_request_id,
          );
          return (
            <article key={r.id} className="rounded-md border p-3 text-sm">
              <p>
                {r.action === "credit"
                  ? "Invoice credit"
                  : "Refund set aside"}{" "}
                · {formatFinanceCents(r.amount_cents)}
              </p>
              <p>{r.reason}</p>
              <p>
                <BoulderTime at={r.created_at} />
              </p>
              {refund && (
                <p>
                  Refund status:{" "} {refund.settled ? "paid back" : recordStatusLabel(refund.state).toLowerCase()}.{" "}
                  {refund.settled
                    ? ""
                    : "This does not prove the client has the money."}
                </p>
              )}
              <RecordDetails items={[{ label: "Record ID", value: r.id }, { label: "Staff ID", value: r.actor_id }]} />
            </article>
          );
        })}
      </div>
    </section>
  );
}
