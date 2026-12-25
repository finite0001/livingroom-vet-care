import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { dollarsToCents } from "../billing/money";
import { denverDate, formatDay } from "../patient-360/model";
import type { InPersonIntent } from "./in-person";
import { cents, formatCents, type InPersonEntry, type PaymentMethod, type PaymentState } from "./state";

const dollars = (value: string) => `${cents(value) / 100n}.${String(cents(value) % 100n).padStart(2, "0")}`;
function readAmount(value: string): number | null {
  try {
    return dollarsToCents(value);
  } catch {
    return null;
  }
}

interface MethodPickerProps {
  legend: string;
  methods: PaymentMethod[];
  value: string;
  onChange: (code: string) => void;
}
function MethodPicker({ legend, methods, value, onChange }: MethodPickerProps) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {methods.map((method) => (
          <label key={method.code} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-secondary">
            <input type="radio" name={name} value={method.code} checked={value === method.code} onChange={() => onChange(method.code)} />
            {method.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

interface RecordPaymentFormProps {
  state: PaymentState;
  disabled: boolean;
  onDraftChange: (draft: boolean) => void;
  onSubmit: (intent: InPersonIntent) => void;
}
export function RecordPaymentForm({ state, disabled, onDraftChange, onSubmit }: RecordPaymentFormProps) {
  const id = useId();
  const [method, setMethod] = useState("");
  // null follows the amount due until someone types a different amount.
  const [typed, setTyped] = useState<string | null>(null);
  const [date, setDate] = useState(() => denverDate(new Date()));
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const chosen = state.payment_methods.find((row) => row.code === method);
  const draft = Boolean(method || typed !== null || reference || note);
  useEffect(() => {
    onDraftChange(draft);
    return () => onDraftChange(false);
  }, [draft, onDraftChange]);
  const amount = readAmount(typed ?? dollars(state.balance.outstanding_cents));
  const tooMuch = amount !== null && BigInt(amount) > cents(state.balance.outstanding_cents);
  const ready = chosen && amount !== null && !tooMuch && date && (!chosen.note_required || note.trim());
  return (
    <form
      aria-label="Record payment"
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || disabled) return;
        onSubmit({
          action: "record_invoice_payment",
          args: {
            p_request_id: crypto.randomUUID(), p_invoice_id: state.invoice_id, p_client_id: state.client_id,
            p_source_hash: state.source_hash, p_method: chosen.code, p_amount_cents: amount, p_received_on: date,
            p_reference: chosen.reference_label ? reference.trim() || null : null, p_note: chosen.note_required ? note.trim() : null,
          },
        });
      }}
    >
      <h5 className="font-medium">Record payment</h5>
      <fieldset disabled={disabled} className="space-y-3">
        <MethodPicker legend="How was it paid?" methods={state.payment_methods} value={method} onChange={setMethod} />
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${id}-amount`}>Amount</Label>
            <Input id={`${id}-amount`} inputMode="decimal" value={typed ?? dollars(state.balance.outstanding_cents)}
              aria-invalid={tooMuch || amount === null} aria-describedby={tooMuch ? `${id}-too-much` : undefined}
              onChange={(event) => setTyped(event.target.value)} />
            {tooMuch && <p id={`${id}-too-much`} className="text-sm text-destructive">More than the {formatCents(state.balance.outstanding_cents)} due.</p>}
          </div>
          <div>
            <Label htmlFor={`${id}-date`}>Date received</Label>
            <Input id={`${id}-date`} type="date" max={denverDate(new Date())} value={date} onChange={(event) => setDate(event.target.value)} />
          </div>
          {chosen?.reference_label && (
            <div>
              <Label htmlFor={`${id}-reference`}>{chosen.reference_label} (optional)</Label>
              <Input id={`${id}-reference`} maxLength={40} autoComplete="off" value={reference} onChange={(event) => setReference(event.target.value)} />
            </div>
          )}
          {chosen?.note_required && (
            <div>
              <Label htmlFor={`${id}-note`}>Note</Label>
              <Input id={`${id}-note`} maxLength={500} placeholder="What was it?" value={note} onChange={(event) => setNote(event.target.value)} />
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!ready}>
            {chosen && amount !== null
              ? `Record ${formatCents(String(amount))} ${chosen.label.toLowerCase()} payment`
              : "Record payment"}
          </Button>
          {draft && (
            <Button type="button" variant="ghost" onClick={() => { setMethod(""); setTyped(null); setReference(""); setNote(""); }}>
              Clear
            </Button>
          )}
        </div>
      </fieldset>
    </form>
  );
}

interface EntryActionProps {
  entry: InPersonEntry;
  state: PaymentState;
  disabled: boolean;
  onCancel: () => void;
  onSubmit: (intent: InPersonIntent) => void;
}
function UndoEntry({ entry, disabled, onCancel, onSubmit }: EntryActionProps) {
  const id = useId();
  const [reason, setReason] = useState("");
  return (
    <fieldset disabled={disabled} className="space-y-2 pt-2">
      <Label htmlFor={id}>Why is this entry being undone?</Label>
      <Input id={id} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
      <p className="text-sm text-muted-foreground">Use this for a mistake. The entry stays in the history.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" disabled={!reason.trim()} onClick={() => onSubmit({
          action: "undo_invoice_in_person_entry",
          args: { p_request_id: crypto.randomUUID(), p_entry_id: entry.id, p_reason: reason.trim() },
        })}>
          Undo {formatCents(entry.amount_cents)} {entry.kind}
        </Button>
        <Button variant="ghost" onClick={onCancel}>Keep entry</Button>
      </div>
    </fieldset>
  );
}
function GiveBack({ entry, state, disabled, onCancel, onSubmit }: EntryActionProps) {
  const id = useId();
  const available = entry.refundable_cents ?? "0";
  const [method, setMethod] = useState(state.payment_methods.some((row) => row.code === entry.method) ? entry.method : "");
  const [typed, setTyped] = useState(dollars(available));
  const [reason, setReason] = useState("");
  const amount = readAmount(typed);
  const chosen = state.payment_methods.find((row) => row.code === method);
  const ready = chosen && amount !== null && BigInt(amount) <= cents(available) && reason.trim();
  return (
    <fieldset disabled={disabled} className="space-y-3 pt-2">
      <MethodPicker legend="How is it being given back?" methods={state.payment_methods} value={method} onChange={setMethod} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${id}-amount`}>Amount to give back (up to {formatCents(available)})</Label>
          <Input id={`${id}-amount`} inputMode="decimal" value={typed} onChange={(event) => setTyped(event.target.value)} />
        </div>
        <div>
          <Label htmlFor={`${id}-reason`}>Reason</Label>
          <Input id={`${id}-reason`} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!ready} onClick={() => ready && onSubmit({
          action: "record_invoice_in_person_refund",
          args: {
            p_request_id: crypto.randomUUID(), p_invoice_id: state.invoice_id, p_client_id: state.client_id,
            p_source_hash: state.source_hash, p_payment_id: entry.id, p_method: chosen.code, p_amount_cents: amount,
            p_refunded_on: denverDate(new Date()), p_reference: null, p_reason: reason.trim(),
          },
        })}>
          {chosen && amount !== null ? `Record ${formatCents(String(amount))} ${chosen.label.toLowerCase()} refund` : "Record refund"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </fieldset>
  );
}

interface PaymentHistoryProps {
  state: PaymentState;
  /** Only decides what is offered; the database refuses everyone else. */
  isAdmin: boolean;
  disabled: boolean;
  onDraftChange: (draft: boolean) => void;
  onSubmit: (intent: InPersonIntent) => void;
}
/** Everything received or given back, whichever way it was paid. */
export function PaymentHistory({ state, isAdmin, disabled, onDraftChange, onSubmit }: PaymentHistoryProps) {
  const [open, setOpen] = useState<{ id: string; action: "undo" | "refund" } | null>(null);
  useEffect(() => {
    onDraftChange(Boolean(open));
    return () => onDraftChange(false);
  }, [open, onDraftChange]);
  const online = [
    ...state.payments.map((row) => ({ ...row, title: "payment" })),
    ...state.refund_requests.filter((row) => row.state === "succeeded").map((row) => ({ ...row, title: "refund" })),
  ];
  if (!online.length && !state.in_person.length) return null;
  const close = () => setOpen(null);
  return (
    <div>
      <h5 className="font-medium">Payments received</h5>
      <ul aria-label="Payments received" className="divide-y">
        {online.map((row) => (
          <li key={row.id} className="py-3 text-sm">
            <span className="font-medium">{formatCents(row.amount_cents)} {row.title}</span> · {state.online_method_label} · {formatDay(row.created_at)}
          </li>
        ))}
        {state.in_person.map((entry) => {
          const refunded = state.in_person.some((row) => row.payment_id === entry.id && !row.undone);
          return (
            <li key={entry.id} className="py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className={entry.undone ? "text-muted-foreground" : undefined}>
                  <span className={entry.undone ? "line-through" : "font-medium"}>{formatCents(entry.amount_cents)} {entry.kind}</span>{" "}
                  · {entry.method_label}{entry.reference && ` ${entry.reference}`} · {formatDay(entry.occurred_on)}
                  {" "}· Recorded by {entry.recorded_by || "staff"}
                  {entry.note && <span className="block text-muted-foreground">{entry.note}</span>}
                  {entry.undone && <span className="block">Undone by {entry.undone.undone_by || "staff"}: {entry.undone.reason}</span>}
                </p>
                {isAdmin && !entry.undone && open?.id !== entry.id && (
                  <div className="flex flex-wrap gap-2">
                    {cents(entry.refundable_cents ?? "0") > 0n && (
                      <Button size="sm" variant="outline" disabled={disabled} onClick={() => setOpen({ id: entry.id, action: "refund" })}>Give money back</Button>
                    )}
                    {!refunded && (
                      <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setOpen({ id: entry.id, action: "undo" })}>Undo this entry</Button>
                    )}
                  </div>
                )}
              </div>
              {isAdmin && !entry.undone && open?.id === entry.id && (open.action === "undo"
                ? <UndoEntry entry={entry} state={state} disabled={disabled} onCancel={close} onSubmit={onSubmit} />
                : <GiveBack entry={entry} state={state} disabled={disabled} onCancel={close} onSubmit={onSubmit} />)}
            </li>
          );
        })}
      </ul>
      {!isAdmin && state.in_person.some((entry) => !entry.undone) && (
        <p className="text-sm text-muted-foreground">Ask an administrator to undo a payment or give money back.</p>
      )}
    </div>
  );
}
