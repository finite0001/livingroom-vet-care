import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/hub/contexts/auth-context";
import { isAdministrator } from "@/hub/lib/roles";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dollarsToCents } from "../billing/money";
import { InvoiceSection } from "../billing/InvoiceSection";
import { refreshMoney } from "../billing/refresh-money";
import { paymentDb as db, sendInPersonIntent } from "./api";
import { inPersonIntentSaved, inPersonSavedMessage, restoreInPersonIntent, type InPersonIntent } from "./in-person";
import { PaymentHistory, RecordPaymentForm } from "./RecordPayment";
import {
  cents,
  checkoutUrl,
  formatCents,
  parsePaymentState,
  requiresReconciliation,
  parseProfile,
  validateIntent,
  verifyPrepared,
  type PaymentState,
  type PendingIntent,
  type ProviderProfile,
} from "./state";
interface Props {
  invoiceId: string;
  clientId: string;
  invoiceTotalCents: number;
  canPrepare: boolean;
  disabled?: boolean;
  onDirtyChange: (dirty: boolean) => void;
}
export function InvoicePayments(props: Props) {
  const { session, hasRole } = useAuth();
  return session ? (
    <PaymentSession
      key={`${session.user.id}:${props.invoiceId}:${props.clientId}`}
      {...props}
      actor={session.user.id}
      isAdmin={isAdministrator(hasRole)}
    />
  ) : null;
}
function PaymentSession({
  invoiceId,
  clientId,
  invoiceTotalCents,
  canPrepare,
  disabled,
  onDirtyChange,
  actor,
  isAdmin,
}: Props & { actor: string; isAdmin: boolean }) {
  const queryCache = useQueryClient();
  const [financeStale, setFinanceStale] = useState(false);
  const dirtyState = useRef(false);
  const [state, setState] = useState<PaymentState | null>(null),
    [profile, setProfile] = useState<ProviderProfile | null>(null),
    [configReady, setConfigReady] = useState(false),
    [readError, setReadError] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [draft, setDraft] = useState(false);
  const [selected, setSelected] = useState<{
      family: "checkout" | "refund";
      id: string;
    } | null>(null),
    [url, setUrl] = useState<{ id: string; value: string } | null>(null),
    [attest, setAttest] = useState(false),
    [refundPayment, setRefundPayment] = useState(""),
    [refundAmount, setRefundAmount] = useState(""),
    [refundReason, setRefundReason] = useState("");
  const [review, setReview] = useState<"checkout" | "refund" | null>(null);
  const [formDraft, setFormDraft] = useState(false),
    [historyDraft, setHistoryDraft] = useState(false),
    [unconfirmed, setUnconfirmed] = useState<InPersonIntent | null>(null),
    [saves, setSaves] = useState(0);
  const inPerson = useRef<InPersonIntent | null>(null);
  const inPersonKey = `invoice-payment-intent:${actor}:${invoiceId}:${clientId}:in-person`;
  const clearInPerson = useCallback(() => {
    inPerson.current = null;
    sessionStorage.removeItem(inPersonKey);
    setUnconfirmed(null);
  }, [inPersonKey]);
  const pending = useRef<PendingIntent | null>(null),
    active = useRef(true),
    lock = useRef(false),
    initialized = useRef(false);
  const storageKey = `invoice-payment-intent:${actor}:${invoiceId}:${clientId}`;
  const clearPending = useCallback(() => {
    pending.current = null;
    sessionStorage.removeItem(storageKey);
    setUncertain(false);
  }, [storageKey]);
  const hydratePending = () => {
    const saved = sessionStorage.getItem(inPersonKey);
    if (!inPerson.current && saved) {
      inPerson.current = restoreInPersonIntent(saved, invoiceId, clientId);
      setUnconfirmed(inPerson.current);
    }
    if (pending.current) return;
    const raw = sessionStorage.getItem(storageKey);
    if (raw)
      pending.current = validateIntent(JSON.parse(raw), invoiceId, clientId);
  };
  const read = useCallback(async () => {
    const r = await db.rpc("read_invoice_payment_state", {
      p_invoice_id: invoiceId,
      p_client_id: clientId,
    });
    if (r.error) {
      if (active.current) setReadError(true);
      throw r.error;
    }
    let fresh: PaymentState;
    try {
      fresh = parsePaymentState(r.data, invoiceId, clientId);
    } catch (e) {
      if (active.current) setReadError(true);
      throw e;
    }
    if (!active.current) return fresh;
    setState(fresh);
    setFinanceStale(false);
    setReadError(false);
    if (inPerson.current && inPersonIntentSaved(fresh, inPerson.current, actor)) {
      setNotice(inPersonSavedMessage(fresh, inPerson.current));
      clearInPerson();
      setSaves((count) => count + 1);
    }
    if (pending.current) {
      const intent = pending.current;
      const row =
        intent.family === "checkout"
          ? fresh.attempts.find((a) => a.id === intent.args.p_request_id)
          : fresh.refund_requests.find(
              (a) => a.id === intent.args.p_request_id,
            );
      if (row) {
        if (
          row.actor_id !== actor ||
          cents(row.amount_cents) !== BigInt(intent.args.p_amount_cents)
        )
          throw new Error(
            "Saved payment history does not match the original request.",
          );
        setSelected({ family: intent.family, id: row.id });
        clearPending();
        setDraft(false);
        setReview(null);
        setAttest(false);
      }
    }
    return fresh;
  }, [invoiceId, clientId, actor, clearPending, clearInPerson]);
  const readProfile = async () => {
    const r = await db
      .from("payment_provider_profiles")
      .select("account_id,livemode,return_origin")
      .limit(2);
    if (r.error) {
      if (active.current) setConfigReady(false);
      throw r.error;
    }
    const p = parseProfile(r.data);
    if (active.current) {
      setProfile(p);
      setConfigReady(true);
    }
    return p;
  };
  useEffect(() => {
    active.current = true;
    if (initialized.current)
      return () => {
        active.current = false;
      };
    initialized.current = true;
    lock.current = true;
    setBusy(true);
    void (async () => {
      try {
        hydratePending();
        await read();
        await readProfile();
        if (active.current) {
          setReady(true);
          if (pending.current) setUncertain(true);
        }
      } catch {
        if (active.current)
          setError(
            "Payments could not be loaded. Refresh payments before taking a payment.",
          );
      } finally {
        lock.current = false;
        if (active.current) setBusy(false);
      }
    })();
    return () => {
      active.current = false;
    }; // Stable identity mount; no provider request is made on initial recovery.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const inPersonDraft = formDraft || historyDraft || Boolean(unconfirmed);
  const dirty = busy || uncertain || draft || inPersonDraft;
  dirtyState.current = dirty;
  useEffect(() => queryCache.getQueryCache().subscribe(event => {
    if (event.type !== "updated" || event.action.type !== "invalidate") return;
    const key = event.query.queryKey;
    if (!["invoice", "invoice-details", "native-dispense-finance"].includes(String(key[0])) || key[1] !== invoiceId) return;
    setFinanceStale(true);
    if (!ready || dirtyState.current || lock.current || pending.current || inPerson.current) return;
    lock.current = true;
    setBusy(true);
    void read().catch(() => { if (active.current) setError("This invoice changed, but payments could not be refreshed. Refresh payments before continuing."); }).finally(() => { lock.current = false; if (active.current) setBusy(false); });
  }), [queryCache, invoiceId, ready, read]);

  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  const run = async (action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      if (active.current)
        setError(
          e instanceof Error
            ? e.message
            : "Action not confirmed. Recover recorded state and retry the same request; do not create a replacement payment or refund.",
        );
    } finally {
      lock.current = false;
      if (active.current) setBusy(false);
    }
  };
  /** Save, then let the server's own history decide whether it was recorded. A retry sends the same request. */
  const submitInPerson = (intent: InPersonIntent) =>
    run(async () => {
      sessionStorage.setItem(inPersonKey, JSON.stringify(intent));
      inPerson.current = intent;
      setUnconfirmed(intent);
      const failure = await sendInPersonIntent(intent);
      if (failure && ["23514", "23503", "42501", "PT409", "22P02", "22003"].includes(failure.code)) {
        clearInPerson();
        await read();
        throw new Error(failure.message);
      }
      void refreshMoney(queryCache, { invoiceId, clientId });
      await read().catch(() => undefined);
      if (inPerson.current && active.current)
        throw new Error("We could not confirm that this was saved. Try again; it will not be recorded twice.");
    });
  const blocked = Boolean(state && requiresReconciliation(state));
  const unresolved = Boolean(
    state &&
      (state.attempts.some((a) => !["paid", "expired"].includes(a.state)) ||
        cents(state.balance.pending_refund_cents) > 0n),
  );
  const selectedCheckout =
    selected?.family === "checkout"
      ? state?.attempts.find((a) => a.id === selected.id)
      : null;
  const selectedRefund =
    selected?.family === "refund"
      ? state?.refund_requests.find((a) => a.id === selected.id)
      : null;
  const selectedRow = selectedCheckout ?? selectedRefund;
  const ownRow = selectedRow?.actor_id === actor;
  const finished = ["paid", "expired", "succeeded", "failed", "reconciliation"].includes(selectedRow?.state ?? "");
  // An administrator can close anyone's open page, but only its creator can open or resume it.
  const canCancelOnly = !ownRow && isAdmin && selectedCheckout?.state === "open";
  // Only an administrator refunds a card, including one they set up before losing that role.
  const canContinue = ownRow && (isAdmin || selected?.family === "checkout");
  const select = (family: "checkout" | "refund", id: string) => {
    setSelected({ family, id });
    setUrl(null);
    setAttest(false);
    setNotice("");
  };
  const prepare = (family: "checkout" | "refund") =>
    run(async () => {
      if (!pending.current) {
        if (!state || !profile || review !== family)
          throw new Error(
            "Review the current amount and payment request first.",
          );
        const snapshot = state;
        const fresh = await read();
        if (!active.current) return;
        if (snapshot.source_hash !== fresh.source_hash) {
          setReview(null);
          throw new Error(
            "Invoice credits or cash changed. Review the refreshed balance before preparing a request.",
          );
        }
        if (family === "checkout") {
          const amount = cents(snapshot.balance.outstanding_cents);
          if (amount < 50n || amount > 99999999n)
            throw new Error(
              "Checkout requires an outstanding amount between $0.50 and $999,999.99.",
            );
          pending.current = {
            family,
            args: {
              p_request_id: crypto.randomUUID(),
              p_invoice_id: invoiceId,
              p_client_id: clientId,
              p_source_hash: snapshot.source_hash,
              p_amount_cents: Number(amount),
              p_account_id: profile.account_id,
              p_livemode: profile.livemode,
              p_success_url: profile.return_origin + "/payment/return",
              p_cancel_url: profile.return_origin + "/payment/cancel",
            },
          };
        } else {
          const amount = dollarsToCents(refundAmount),
            payment = snapshot.payments.find((p) => p.id === refundPayment);
          if (
            !payment ||
            !refundReason.trim() ||
            BigInt(amount) > cents(snapshot.balance.refundable_cents) ||
            BigInt(amount) > cents(payment.amount_cents)
          )
            throw new Error(
              "Choose a captured payment, enter a reason, and keep the refund within credited excess cash.",
            );
          pending.current = {
            family,
            args: {
              p_request_id: crypto.randomUUID(),
              p_invoice_id: invoiceId,
              p_payment_id: refundPayment,
              p_amount_cents: amount,
              p_reason: refundReason.trim(),
            },
          };
        }
        validateIntent(pending.current, invoiceId, clientId);
      }
      const intent = pending.current;
      sessionStorage.setItem(storageKey, JSON.stringify(intent));
      setUncertain(true);
      setUrl(null);
      const result =
        intent.family === "checkout"
          ? await db.rpc("prepare_invoice_checkout", intent.args)
          : await db.rpc("prepare_invoice_refund", intent.args);
      if (!active.current) return;
      if (result.error) {
        const fresh = await read();
        const found =
          intent.family === "checkout"
            ? fresh.attempts.some((a) => a.id === intent.args.p_request_id)
            : fresh.refund_requests.some(
                (a) => a.id === intent.args.p_request_id,
              );
        if (
          !found &&
          ["23514", "23505", "42501", "PT409"].includes(result.error.code)
        ) {
          clearPending();
          setReview(null);
          setDraft(true);
          throw new Error(
            "Preparation was rejected without a saved request. Review the current balance and request details.",
          );
        }
        if (!found) throw result.error;
      } else verifyPrepared(result.data, intent, actor);
      await read();
      if (pending.current)
        throw new Error(
          "Preparation receipt remains unconfirmed. Recover or retry this same saved intent.",
        );
      setNotice(
        "Request prepared. Review the saved amount below before contacting Stripe.",
      );
    });
  const provider = (action: "create" | "recover" | "expire") =>
    run(async () => {
      if (!selected || !selectedRow || !(ownRow || (action === "expire" && canCancelOnly)))
        throw new Error(
          "Only the originating active staff member can retry this provider request.",
        );
      if (!attest)
        throw new Error(
          "Confirm the saved amount and the selected Stripe action first.",
        );
      const selection = selected;
      setUrl(null);
      setUncertain(true);
      setAttest(false);
      const response = await supabase.functions.invoke(
        selection.family === "checkout" ? "invoice-checkout" : "invoice-refund",
        { body: { p_request_id: selection.id, action } },
      );
      if (!active.current) return;
      let value = response.data as {
        state?: string;
        client_url?: unknown;
        error?: string;
      } | null;
      if (response.error) {
        try {
          value = await (response.error.context as Response).clone().json();
        } catch {
          value = null;
        }
      }
      void refreshMoney(queryCache, { invoiceId, clientId });
      await read();
      if (!active.current) return;
      if (value?.error === "payments_disabled") {
        setUncertain(false);
        throw new Error(
          "Stripe payments are not enabled. The saved request is retained; setup is required before provider operations.",
        );
      }
      if (
        value?.state === "collection_paused" ||
        value?.state === "refunds_paused"
      ) {
        setUncertain(false);
        throw new Error(
          "New Stripe operations are paused. The saved request remains available for recovery.",
        );
      }
      if (value?.state === "reconciliation") {
        setUncertain(false);
        throw new Error(
          "This request needs payment reconciliation. No automatic resolution or replacement request is available.",
        );
      }
      if (
        !value ||
        ![
          "session_open",
          "session_expired",
          "payment_succeeded",
          "paid",
          "expired",
          "pending",
          "succeeded",
          "failed",
        ].includes(value.state ?? "")
      )
        throw new Error(
          "Stripe response is uncertain. Recover or retry this same saved request before proceeding.",
        );
      if (
        selection.family === "checkout" &&
        value.state === "session_open" &&
        action !== "expire"
      ) {
        const safe = checkoutUrl(value.client_url);
        if (safe) setUrl({ id: selection.id, value: safe });
      }
      setUncertain(false);
      setNotice(
        "Recorded payment state refreshed from the server. Checkout completion in the browser alone does not prove payment.",
      );
    });
  const balance = state?.balance;
  const credits =
    balance &&
    Number.isSafeInteger(invoiceTotalCents) &&
    BigInt(invoiceTotalCents) >= cents(balance.obligation_cents)
      ? String(BigInt(invoiceTotalCents) - cents(balance.obligation_cents))
      : null;
  const due = balance ? cents(balance.outstanding_cents) : 0n;
  const rows: [string, string][] = balance
    ? [
        ["Invoice credits", credits ?? "0"],
        ["Amount owed after credits", cents(credits ?? "0") > 0n ? balance.obligation_cents : "0"],
        ["Confirmed payments", balance.paid_cents],
        ["Confirmed refunds", balance.refunded_cents],
        ["Net cash received", cents(balance.refunded_cents) > 0n ? balance.net_cash_cents : "0"],
        ["Refunds in progress", balance.pending_refund_cents],
        ["Available to refund to a card", balance.refundable_cents],
      ]
    : [];
  const formOff = busy || disabled || !ready || readError || !canPrepare || blocked || unresolved || Boolean(unconfirmed);
  const refundWork = Boolean(
    pending.current?.family === "refund" || review === "refund" || refundPayment || refundAmount || refundReason ||
      state?.refund_requests.some((row) => ["pending", "reconciliation"].includes(row.state)),
  );
  const when = (value: string) => `${new Date(value).toLocaleString("en-US", { timeZone: "America/Denver" })} Mountain`;
  return (
    <section
      aria-label="Invoice payments"
      className="space-y-4 rounded-md border p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        {balance && canPrepare ? (
          <dl>
            <dt className="text-sm text-muted-foreground">Amount due</dt>
            <dd className="text-2xl font-semibold">{formatCents(balance.outstanding_cents)}</dd>
          </dl>
        ) : (
          <h4 className="font-semibold">Payments</h4>
        )}
        <Button
          variant="outline"
          disabled={busy || draft}
          onClick={() =>
            void run(async () => {
              hydratePending();
              await read();
              await readProfile();
              setReady(true);
              setUncertain(Boolean(pending.current));
              setUrl(null);
              setAttest(false);
            })
          }
        >
          Refresh payments
        </Button>
      </div>
      {financeStale && <p role="status">This invoice changed. Your unfinished work is kept; refresh payments before continuing.</p>}
      {!ready && busy && <p role="status">Checking recorded payments…</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {readError && (
        <p role="alert">
          The current balance is unavailable. The history below may be out of
          date, and payments are turned off until it loads.
        </p>
      )}
      {rows.some(([, value]) => cents(value) > 0n) && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          {rows.filter(([, value]) => cents(value) > 0n).map(([label, value]) => (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd>{formatCents(value)}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {blocked && (
        <p role="alert">
          Payment reconciliation is required. An administrator must review it
          under Payment problems before more money can be taken, credited or refunded.
        </p>
      )}
      {!!state?.reconciliation_observations.length && (
        <ul className="text-sm">
          {state.reconciliation_observations.map((o) => (
            <li key={o.id}>
              {o.family === "refund" ? "Refund" : "Card payment"}{" "}
              {o.resolved === true ? "review resolved (history)" : "review required"}{" "}
              · {when(o.created_at)}
            </li>
          ))}
        </ul>
      )}
      {unconfirmed && (
        <div className="space-y-2 rounded-md border p-3">
          <p>We could not confirm that your last entry was saved. Trying again will not record it twice.</p>
          <Button disabled={busy || disabled} onClick={() => void submitInPerson(unconfirmed)}>Try again</Button>
        </div>
      )}
      {pending.current && (
        <Button
          disabled={busy || disabled}
          onClick={() => void prepare(pending.current!.family)}
        >
          Retry same payment preparation
        </Button>
      )}
      {selectedRow && (
        <div className="space-y-2 rounded-md border p-3">
          <p>
            Saved {selected?.family === "checkout" ? "card payment" : "refund"}:{" "}
            {formatCents(selectedRow.amount_cents)} · {selectedRow.state}
          </p>
          {selectedRefund && <p>Refund reason: {selectedRefund.reason}</p>}
          {selectedCheckout?.cancel_requested_by && (
            <p>Cancellation requested by {selectedCheckout.cancel_requested_by}.</p>
          )}
          {ownRow && !canContinue && !finished && (
            <p>Only an administrator can refund a card, so you cannot send this one.</p>
          )}
          {!ownRow && (
            <p>
              {canCancelOnly
                ? "Another staff member set this up. As an administrator, you can cancel it."
                : selectedCheckout?.state === "open"
                  ? "Only the staff member who set this up can continue it. Ask an administrator to cancel it."
                  : "Only the staff member who set this up can continue it. Its status stays visible here."}
            </p>
          )}
          {(canContinue || canCancelOnly) && !finished && (
              <>
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={attest}
                    disabled={busy || disabled || readError}
                    onChange={(e) => setAttest(e.target.checked)}
                  />
                  <span>
                    I reviewed this saved{" "}
                    {formatCents(selectedRow.amount_cents)}{" "}
                    {selected?.family === "refund"
                      ? "refund and reason. The next action may return money through Stripe."
                      : canCancelOnly
                        ? "card payment. The next action cancels its Stripe payment page."
                        : "card payment. The next action opens or cancels its Stripe payment page."}
                  </span>
                </label>
                <div className="flex flex-wrap gap-2">
                  {canContinue && (
                    <Button
                      disabled={busy || disabled || readError || !attest}
                      onClick={() => void provider("recover")}
                    >
                      {selected?.family === "refund"
                        ? "Send this refund through Stripe"
                        : "Get payment page"}
                    </Button>
                  )}
                  {selected?.family === "checkout" && (
                    <Button
                      variant="outline"
                      disabled={busy || disabled || readError || !attest}
                      onClick={() => void provider("expire")}
                    >
                      Cancel this payment page
                    </Button>
                  )}
                </div>
              </>
            )}
          {url &&
            url.id === selectedRow.id &&
            selectedCheckout?.state === "open" &&
            !readError && (
              <Button asChild>
                <a
                  href={url.value}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                >
                  Open Stripe Checkout
                </a>
              </Button>
            )}
          <Button
            variant="outline"
            disabled={busy || uncertain}
            onClick={() => {
              setSelected(null);
              setAttest(false);
              setUrl(null);
            }}
          >
            Close
          </Button>
        </div>
      )}
      {state && canPrepare && unresolved && !selected && !pending.current && (
        <p role="status" className="text-sm">
          A card payment or refund is still open. Choose it below to finish or
          cancel it before taking another payment.
        </p>
      )}
      {state && canPrepare && due === 0n && (
        <p className="text-sm text-muted-foreground">
          {cents(state.balance.paid_cents) > 0n ? "Paid. Nothing more is due." : "Nothing is due."}
        </p>
      )}
      {state && canPrepare && !selected && !pending.current && due > 0n && (
        <div className="grid gap-6 md:grid-cols-2">
          <div className="space-y-3">
            <h5 className="font-medium">Card payment</h5>
            {configReady && !profile && (
              <p role="status" className="text-sm">
                Stripe setup is required. No practice payment account is configured.
              </p>
            )}
            {profile && !profile.livemode && (
              <p className="text-sm">Stripe test mode — simulated money</p>
            )}
            <fieldset disabled={formOff || !configReady || !profile || inPersonDraft} className="space-y-3">
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={review === "checkout"}
                  onChange={(e) => {
                    setReview(e.target.checked ? "checkout" : null);
                    setDraft(e.target.checked || Boolean(refundPayment || refundAmount || refundReason));
                  }}
                />
                <span>I reviewed the charges, credits and amount due.</span>
              </label>
              <Button
                disabled={review !== "checkout" || due < 50n}
                onClick={() => void prepare("checkout")}
              >
                Set up {formatCents(state.balance.outstanding_cents)} card payment
              </Button>
            </fieldset>
          </div>
          {!!state.payment_methods.length && (
            <RecordPaymentForm
              key={saves}
              state={state}
              disabled={formOff || uncertain || draft || historyDraft}
              onDraftChange={setFormDraft}
              onSubmit={(intent) => void submitInPerson(intent)}
            />
          )}
        </div>
      )}
      {state && (
        <PaymentHistory
          key={`history:${saves}`}
          state={state}
          isAdmin={isAdmin}
          disabled={formOff || uncertain || draft || formDraft}
          onDraftChange={setHistoryDraft}
          onSubmit={(intent) => void submitInPerson(intent)}
        />
      )}
      {!pending.current && !!state?.attempts.length && (
        <div className="space-y-2">
          <h5 className="font-medium">Card payment pages</h5>
          <div className="flex flex-wrap gap-2">
            {[...state.attempts].reverse().map((a) => (
              <Button
                key={a.id}
                variant="outline"
                className="h-auto whitespace-normal text-left"
                disabled={dirty}
                onClick={() => select("checkout", a.id)}
              >
                {formatCents(a.amount_cents)} · {a.state} · {when(a.created_at)}
              </Button>
            ))}
          </div>
        </div>
      )}
      {state && (!!state.payments.length || !!state.refund_requests.length) && (
        <InvoiceSection title="Refunds" needsAttention={refundWork}>
          {!pending.current && !!state.refund_requests.length && (
            <div className="flex flex-wrap gap-2">
              {[...state.refund_requests].reverse().map((r) => (
                <Button
                  key={r.id}
                  variant="outline"
                  className="h-auto whitespace-normal text-left"
                  disabled={dirty}
                  onClick={() => select("refund", r.id)}
                >
                  {formatCents(r.amount_cents)} refund · {r.state} · {when(r.created_at)}
                </Button>
              ))}
            </div>
          )}
          {!isAdmin && !!state.payments.length && (
            <p className="text-sm text-muted-foreground">Ask an administrator to refund a card.</p>
          )}
          {isAdmin && !selected && !pending.current && !!state.payments.length && (
            <fieldset disabled={formOff || !configReady || !profile || inPersonDraft} className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Record a credit first. A card can only be refunded what was paid
                by card and is no longer owed. Money taken in person is given
                back from its entry above.
              </p>
              <label className="block">
                Captured payment for refund
                <select
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  value={refundPayment}
                  onChange={(e) => {
                    setRefundPayment(e.target.value);
                    setDraft(true);
                    setReview(null);
                  }}
                >
                  <option value="">Choose a confirmed payment</option>
                  {state.payments.map((p) => (
                    <option key={p.id} value={p.id}>
                      {formatCents(p.amount_cents)} · {when(p.created_at)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                Refund amount in dollars
                <Input
                  inputMode="decimal"
                  value={refundAmount}
                  onChange={(e) => {
                    setRefundAmount(e.target.value);
                    setDraft(true);
                    setReview(null);
                  }}
                />
              </label>
              <label className="block">
                Refund reason
                <Input
                  maxLength={2000}
                  value={refundReason}
                  onChange={(e) => {
                    setRefundReason(e.target.value);
                    setDraft(true);
                    setReview(null);
                  }}
                />
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={review === "refund"}
                  onChange={(e) => {
                    setReview(e.target.checked ? "refund" : null);
                    setDraft(true);
                  }}
                />
                <span>I reviewed the credit, the payment and the refund amount.</span>
              </label>
              <Button
                disabled={
                  review !== "refund" ||
                  !refundPayment ||
                  !refundReason.trim() ||
                  cents(state.balance.refundable_cents) === 0n
                }
                onClick={() => void prepare("refund")}
              >
                Set up this card refund
              </Button>
            </fieldset>
          )}
        </InvoiceSection>
      )}
      {draft && !pending.current && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setDraft(false);
            setReview(null);
            setRefundAmount("");
            setRefundReason("");
            setRefundPayment("");
          }}
        >
          Discard unsent payment draft
        </Button>
      )}
    </section>
  );
}
