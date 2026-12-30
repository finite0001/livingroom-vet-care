import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money, shortDay } from "../model";
import { recordOutsidePayment, undoOutsidePayment } from "./api";
import { todayInDenver, type Payments, otherYear, suggestedDay } from "./model";
import { DayProblem } from "./PaidDay";
import { Card, Refused, useSave } from "./shared";

type Owed = NonNullable<Payments["outstanding"]>[number];

type Recorded = NonNullable<Payments["outside_payments"]>[number];

/** Money sent in another currency is kept in that currency's smallest unit. */
function amount(r: Recorded) {
  if (r.amount_cents != null) return money(r.amount_cents);
  if (!r.currency || r.amount_minor_units == null) return "";
  const format = new Intl.NumberFormat("en-US", { style: "currency", currency: r.currency });
  return `${format.format(r.amount_minor_units / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2))} ${r.currency}`;
}

/** Contractors paid by card, app or transfer abroad are in no file: they count as paid only once it is recorded here. */
interface OutsidePaymentsProps {
  runId: string;
  payments: Payments;
  payday: string | null;
  onChange: () => void;
}

export function OutsidePayments({ runId, payments, payday, onChange }: OutsidePaymentsProps) {
  const owed = payments.approval ? (payments.outstanding?.filter((o) => o.payee_kind === "CONTRACTOR" && o.problem === "NOT_RECORDED" && o.payment_id) ?? []) : [];
  const recorded = payments.outside_payments ?? [];
  if (!owed.length && !recorded.length) return null;
  return (
    <Card title="Paid another way">
      {owed.length > 0 && <p className="text-sm">Pay these yourself, by card, payment app or transfer abroad. Then record each one here.</p>}
      {owed.map((o) => (
        <OutsidePayment key={o.payment_id} runId={runId} owed={o} payday={payday} onDone={onChange} />
      ))}
      {recorded.length > 0 && (
        <ul aria-label="Recorded payments" className="space-y-2">
          {recorded.map((r) => (
            <RecordedPayment key={r.id} runId={runId} record={r} onDone={onChange} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function RecordedPayment({ runId, record: r, onDone }: { runId: string; record: Recorded; onDone: () => void }) {
  const save = useSave();
  const [reason, setReason] = useState("");
  const who = r.payee_name ?? "Contractor";
  return (
    <li className="space-y-2 rounded-lg border p-3 text-sm">
      <p className="font-medium">{[who, amount(r)].filter(Boolean).join(", ")}</p>
      <p>
        Recorded as paid on {shortDay(r.paid_on)} by {r.recorded_by ?? "a pay manager"}
        {r.reference ? `. Reference: ${r.reference}` : "."}
      </p>
      {r.undone_at ? (
        <p className="text-muted-foreground">
          {r.undone_reason ? `Undone by ${r.undone_by ?? "a pay manager"}: ${r.undone_reason}` : "Replaced by a later record."}
        </p>
      ) : (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center underline">Undo this record</summary>
          <form
            aria-label={`Undo the record for ${who}`}
            className="mt-2 flex flex-wrap items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await save.run((id) => undoOutsidePayment(id, runId, r.payment_id, reason.trim()))) onDone();
            }}
          >
            <label className="min-w-0 flex-1 basis-56 space-y-1">
              <span>Why is this record wrong? No account numbers.</span>
              <Input required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
            <Button type="submit" variant="outline" disabled={save.busy || !reason.trim()}>
              Undo: it is owed again
            </Button>
            <div className="basis-full">
              <Refused error={save.error} />
            </div>
          </form>
        </details>
      )}
    </li>
  );
}

interface OutsidePaymentProps {
  runId: string;
  owed: Owed;
  payday: string | null;
  onDone: () => void;
}

function OutsidePayment({ runId, owed, payday, onDone }: OutsidePaymentProps) {
  const save = useSave();
  const today = todayInDenver();
  const [paidOn, setPaidOn] = useState(() => suggestedDay(payday, today));
  const [reference, setReference] = useState("");
  const [asking, setAsking] = useState(false);
  const who = owed.name ?? "Contractor";
  const what = owed.amount_cents == null ? who : `${who}, ${money(owed.amount_cents)}`;
  return (
    <form
      aria-label={`Record ${who} as paid`}
      className="space-y-2 rounded-lg border p-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (!otherYear(paidOn, payday)) setAsking(true);
      }}
    >
      <p className="font-medium">{what}</p>
      <div className="grid gap-2 md:grid-cols-2">
        <label className="space-y-1">
          <span>Day paid</span>
          <Input type="date" required max={today} value={paidOn} onChange={(e) => (setPaidOn(e.target.value), setAsking(false))} />
        </label>
        <label className="space-y-1">
          <span>Confirmation or reference (optional, no account numbers)</span>
          <Input maxLength={100} value={reference} onChange={(e) => (setReference(e.target.value), setAsking(false))} />
        </label>
      </div>
      <DayProblem runId={runId} payday={payday} today={today} day={paidOn} />
      {asking ? (
        <div role="group" aria-label="Confirm the payment" className="space-y-2 rounded-lg border border-warning p-3">
          <p>
            Was {what} paid on {shortDay(paidOn)}?
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={save.busy}
              onClick={async () => {
                if (await save.run((id) => recordOutsidePayment(id, runId, owed.payment_id!, paidOn, reference.trim()))) onDone();
              }}
            >
              Yes, record it
            </Button>
            <Button type="button" variant="outline" onClick={() => setAsking(false)}>
              Not yet
            </Button>
          </div>
        </div>
      ) : (
        <Button type="submit" variant="outline" disabled={otherYear(paidOn, payday)}>
          Record as paid
        </Button>
      )}
      <Refused error={save.error} />
    </form>
  );
}
