import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { money, shortDay } from "../model";
import type { StubRow } from "../stubs/model";
import { readPayments } from "./api";
import { plain } from "../words";
import { CorrectSent } from "./CorrectSent";
import { Field, Pick } from "./fields";
import { liveFile, ROUTES, takeable, todayInDenver } from "./model";
import { readPaymentSetup } from "../setup/api";
import { earliestPayday, rulesDate, mistakeOptions } from "./requests";
import { ReadyFirst, UnpaidReversal } from "./Reversal";
import { resendPayment, returnPayment, reverseRun } from "./more-api";
import { Card, Refused, useSave } from "./shared";

interface FixMistakeProps {
  stubs: StubRow[];
  names: Map<string, string>;
  /** Opens the make-up pay form for this paycheck. */
  onUnderpaid: (stub: StubRow) => void;
}

/** Pick the person and the paycheck, then what went wrong. */
export function FixMistake({ stubs, names, onUnderpaid }: FixMistakeProps) {
  const [staffId, setStaffId] = useState("");
  const [stubId, setStubId] = useState("");
  const [mistake, setMistake] = useState("");
  const live = stubs.filter((s) => !s.superseded && s.correction_role !== "REVERSAL");
  const theirs = live.filter((s) => s.staff_id === staffId);
  const stub = theirs.find((s) => s.id === stubId);
  const runId = stub?.run_id ?? "";
  const payments = useQuery({ queryKey: ["workforce", "finish", runId, "payments"], queryFn: () => readPayments(runId), enabled: !!runId });
  const sent = !!payments.data?.payment_started;
  const waitingPaymentCount = sent ? takeable(payments.data!).length : undefined;
  const options = mistakeOptions({ unsentApprovedRunCount: sent ? 0 : 1, sentRunCount: sent ? 1 : 0, waitingPaymentCount, today: rulesDate() });
  return (
    <Card title="Which paycheck?">
      <Pick
        label="Who is it about?"
        value={staffId}
        onChange={(v) => {
          setStaffId(v);
          setStubId("");
          setMistake("");
        }}
        options={[...new Set(live.map((s) => s.staff_id))].map((id) => [id, names.get(id) ?? "Staff"])}
      />
      {staffId && (
        <Pick
          label="Which paycheck?"
          value={stubId}
          onChange={(v) => {
            setStubId(v);
            setMistake("");
          }}
          options={theirs.map((s) => [s.id, `Payday ${shortDay(s.payday)}, ${s.payday.slice(0, 4)} · ${money(s.content.netCents)} take-home`])}
        />
      )}
      <Refused error={payments.error} onRetry={() => void payments.refetch()} />
      {runId && !payments.data && !payments.error && <LoadingState compact label="Checking whether it was sent…" />}
      {runId && payments.data && (
        <>
          <ul className="space-y-2">
            {options.map((o) => (
              <li key={o.mistake}>
                <button
                  type="button"
                  disabled={!o.available}
                  aria-pressed={mistake === o.mistake}
                  onClick={() => setMistake(o.mistake)}
                  className="w-full rounded-lg border p-3 text-left text-sm aria-pressed:border-primary disabled:text-muted-foreground"
                >
                  <span className="block font-medium">{plain(o.title)}</span>
                  <span className="block">{plain(o.available ? o.description : `${o.blockedReason} ${o.fix}`)}</span>
                </button>
              </li>
            ))}
          </ul>
          {mistake === "UNDERPAID" && stub && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => onUnderpaid(stub)}>Pay it now on an extra payday</Button>
              <Button asChild variant="outline">
                <Link to={`${ROUTES.periods}?adjust=1#adjustments`}>Add it to the next regular paycheck</Link>
              </Button>
            </div>
          )}
          {(mistake === "OVERPAID" || mistake === "REVERSE_SENT") && <CorrectSent key={`${stubId}-${mistake}`} runId={runId} mistake={mistake} stub={stub} />}
          {mistake === "CANCEL_UNSENT" && <Cancel runId={runId} />}
          {mistake === "REVERSE_UNPAID" && stub && (
            <ReadyFirst runId={runId} payday={stub.payday}>
              <UnpaidReversal runId={runId} payments={payments.data} onChange={() => void payments.refetch()} />
            </ReadyFirst>
          )}
          {mistake === "WRONG_PAYMENT_DETAILS" && <Resend runId={runId} payments={payments.data} names={names} />}
        </>
      )}
    </Card>
  );
}

export function Cancel({ runId, contractor }: { runId: string; contractor?: boolean }) {
  const save = useSave();
  const [reason, setReason] = useState("");
  const [done, setDone] = useState(false);
  if (done)
    return (
      <p role="status" className="text-sm">
        Cancelled. Nothing will be paid from it.{" "}
        <Link className="underline" to={contractor ? ROUTES.more : ROUTES.periods}>{contractor ? "Make the payment again" : "Save the hours again"}</Link> when it is right.
      </p>
    );
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await save.run((id) => reverseRun(id, runId, reason.trim()))) setDone(true);
      }}
    >
      <Field label="Why is this run being cancelled?" help="A short note kept with the payroll records.">
        <Input required maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <Refused error={save.error} />
      <Button type="submit" disabled={save.busy}>
        Cancel this run
      </Button>
    </form>
  );
}

function Resend({ runId, payments, names }: { runId: string; payments: Awaited<ReturnType<typeof readPayments>>; names: Map<string, string> }) {
  const save = useSave();
  const [item, setItem] = useState("");
  const [reason, setReason] = useState("");
  const [picked, setSendOn] = useState("");
  const setup = useQuery({ queryKey: ["workforce", "more-pay", "payment-setup"], queryFn: readPaymentSetup });
  const sendOn = picked || earliestPayday("ACH", todayInDenver(), setup.data?.in_use?.bank_lead_days ?? null);
  const [done, setDone] = useState(false);
  const items = payments.files.filter(liveFile).flatMap((f) => f.items.filter((i) => i.payee_kind !== "AGENCY" && !i.void));
  if (done)
    return (
      <p role="status" className="text-sm">
        Recorded. <Link className="font-medium underline" to={ROUTES.run(runId)}>Approve the payment and make the new file</Link>
      </p>
    );
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await save.run(async (id) => {
          if (!items.find((i) => i.id === item)?.returned) await returnPayment(item, reason.trim());
          await resendPayment(id, item, sendOn);
        });
        if (ok) setDone(true);
      }}
    >
      <p className="text-sm">Only send again if the person did not get the money. Fix their bank account under People first; with no account they are paid by check.</p>
      <Pick
        label="Which payment did not arrive?"
        value={item}
        onChange={setItem}
        options={items.map((i) => [i.id, `${names.get(i.payee_id) ?? "Contractor"} · ${money(i.amount_cents)}${i.account_last_four ? ` · account ending ${i.account_last_four}` : ""}`])}
      />
      <Field label="What happened?">
        <Input required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <Field label="Send it again on" help={setup.data && setup.data.in_use?.bank_lead_days == null ? "Needs setup in payroll setup: how many business days the bank needs. Choose the day yourself." : undefined}>
        <Input type="date" required value={sendOn} onChange={(e) => setSendOn(e.target.value)} />
      </Field>
      <Refused error={save.error} />
      <Button type="submit" disabled={save.busy || !item}>
        Record it and send again
      </Button>
    </form>
  );
}
