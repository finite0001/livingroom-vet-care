import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money } from "../model";
import { plain } from "../words";
import { planCorrection, readPayments, reviewPayments, savePlan, type Correction } from "./api";
import { Field } from "./fields";
import { NoRulesYet } from "./NoRulesYet";
import { hasRunRules, rulesDate } from "./requests";
import { payeeOf, PayrollRefusal, pickOf, ROUTES, takeable, todayInDenver, type Owed, type Payments } from "./model";
import { VoidFile } from "./Payments";
import { Refused, useSave } from "./shared";

/**
 * Pay that someone could have collected in the old year belongs to that year, even if they picked it up later.
 * So once the payday's year is over, that is asked before any reversal is offered.
 */
export function ReadyFirst({ runId, payday, children }: { runId: string; payday: string | null; children: ReactNode }) {
  const [ready, setReady] = useState<boolean | null>(null);
  if (!payday || todayInDenver().slice(0, 4) <= payday.slice(0, 4)) return <>{children}</>;
  if (ready === false) return <>{children}</>;
  if (ready)
    return (
      <div className="space-y-1 text-sm">
        <p>
          Do not reverse it: it is {payday.slice(0, 4)} pay. Mark the checks as written with the day they were ready. If the check list was canceled, make a new one first.
        </p>
        <Link className="inline-flex min-h-11 items-center underline" to={ROUTES.run(runId)} onClick={() => setReady(null)}>
          Mark the checks as written
        </Link>
      </div>
    );
  return (
    <div role="group" aria-label="Was the check ready?" className="space-y-2 text-sm">
      <p>Was the check ready for them by December 31, {payday.slice(0, 4)}?</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => setReady(true)}>
          Yes
        </Button>
        <Button type="button" variant="outline" onClick={() => setReady(false)}>
          No
        </Button>
      </div>
    </div>
  );
}

interface UnpaidReversalProps {
  runId: string;
  payments: Payments;
  onChange: () => void;
}

/** Others were already paid, so only the pay that never went out is taken back. */
export function UnpaidReversal({ runId, payments, onChange }: UnpaidReversalProps) {
  const waiting = takeable(payments);
  const returned = (payments.outstanding ?? []).filter((o) => o.payee_kind !== "AGENCY" && o.problem === "RETURNED");
  const [left, setLeft] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [planned, setPlanned] = useState<{ request: Record<string, unknown>; plan: Correction } | null>(null);
  const [sent, setSent] = useState(false);
  const check = useSave();
  const freeze = useSave();
  const review = useQuery({ queryKey: ["workforce", "finish", runId, "review"], queryFn: () => reviewPayments(runId), retry: false });
  // Everyone already chosen; a person can be unticked.
  const chosen = waiting.filter((o) => !left.includes(pickOf(o)));
  // A check on an unsent list is voided by the reversal itself. A bank file holding them has to be canceled first.
  const unsent = payments.files.filter((f) => f.status === "MADE" && !f.replaced);
  const holds = (kind: string, o: Owed) => unsent.filter((f) => f.kind === kind).flatMap((f) => f.items.filter((i) => i.payee_id === payeeOf(o) && !i.void));
  const inBank = chosen.filter((o) => o.problem === "NOT_SENT" && holds("BANK_FILE", o).length > 0);
  const bankFiles = unsent.filter((f) => f.kind === "BANK_FILE" && f.items.some((i) => inBank.some((o) => payeeOf(o) === i.payee_id)));
  const checks = chosen.flatMap((o) => holds("CHECKS", o).filter((i) => o.amount_cents == null || i.amount_cents === o.amount_cents).map((i) => ({ ...i, name: o.name })));

  const everyone = new Map<string, string>([
    ...(payments.methods ?? []).map((m): [string, string] => [m.staff_id, m.name ?? "Staff"]),
    ...(review.data?.payments ?? []).filter((p) => p.method !== "AGENCY_SITE").map((p): [string, string] => [p.payeeId, p.payeeName]),
  ]);
  const unpaid = new Set((payments.outstanding ?? []).map(payeeOf));
  const staysPaid = [...everyone].filter(([id]) => !unpaid.has(id)).map(([, name]) => name);
  const staysOwed = (payments.outstanding ?? []).filter((o) => o.payee_kind !== "AGENCY" && !chosen.includes(o));

  if (sent && planned)
    return (
      <p role="status" className="text-sm">
        Sent for approval. <Link className="font-medium underline" to={ROUTES.run(planned.plan.correctionRunId)}>Approve and finish this reversal</Link>
      </p>
    );
  const plan = planned?.plan;
  const request = () => ({
    mistake: "REVERSE_UNPAID",
    runId,
    correctionRunId: crypto.randomUUID(),
    reason: reason.trim(),
    ...(chosen.some((o) => o.payee_kind === "CONTRACTOR") ? { paymentIds: chosen.map(pickOf) } : { staffIds: chosen.map(pickOf) }),
  });
  return (
    <div className="space-y-3 text-sm">
      {returned.map((o) => (
        <p key={pickOf(o)} className="rounded-lg border border-warning p-3">
          {o.name}'s payment went out and came back, so it is not reversed. <Link className="underline" to={`${ROUTES.more}?fix`}>Send it again</Link>
        </p>
      ))}
      {!waiting.length && <p>Nobody in this payroll is waiting for pay that could be taken back.</p>}
      {checks.map((c) => (
        <p key={c.id} className="rounded-lg border border-destructive p-3 font-medium">
          Do not hand over {c.check_number ? `check ${c.check_number}` : "the check"} for {c.name}. It becomes void when the reversal is approved. The rest of the check list stays.
        </p>
      ))}
      {!!inBank.length && (
        <div className="space-y-1 rounded-lg border border-warning p-3">
          <p>First cancel the bank file that holds {inBank.map((o) => o.name).join(", ")}. It is not marked as sent.</p>
          {bankFiles.map((f) => (
            <VoidFile key={f.id} file={f} onDone={onChange} label="Cancel the bank file" />
          ))}
        </div>
      )}
      {!!waiting.length && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            setPlanned(null);
            const body = request();
            void check.run(async () => setPlanned({ request: body, plan: await planCorrection(body) }));
          }}
        >
          <fieldset className="space-y-1">
            <legend className="font-medium">Will be reversed: their pay never went out</legend>
            {waiting.map((o) => (
              <label key={pickOf(o)} className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  className="h-5 w-5 shrink-0"
                  checked={!left.includes(pickOf(o))}
                  onChange={(e) => {
                    setPlanned(null);
                    setLeft(e.target.checked ? left.filter((x) => x !== pickOf(o)) : [...left, pickOf(o)]);
                  }}
                />
                <span className="min-w-0">
                  {o.name}
                  {o.amount_cents != null && `, ${money(o.amount_cents)}`}
                </span>
              </label>
            ))}
          </fieldset>
          {!!staysPaid.length && <p>Stays paid: {staysPaid.join(", ")}.</p>}
          {!!staysOwed.length && <p>Stays in this payroll, not paid yet: {staysOwed.map((o) => o.name).join(", ")}.</p>}
          <Field label="Why did this pay not go out?" help="A few words, without account numbers.">
            <Input required maxLength={300} value={reason} onChange={(e) => (setReason(e.target.value), setPlanned(null))} />
          </Field>
          <Refused error={check.error} />
          <Button type="submit" variant={plan?.expected ? "outline" : "default"} disabled={check.busy || !chosen.length || !!inBank.length}>
            Check what happens
          </Button>
        </form>
      )}
      {plan && (
        <div className="space-y-3 rounded-lg border p-3">
          {[...plan.warnings].sort((a, b) => Number(b.code === "READY_LAST_YEAR") - Number(a.code === "READY_LAST_YEAR")).map((w, i) => (
            <p key={`${w.code}-${i}`} className={`rounded-lg border p-2 ${w.code === "READY_LAST_YEAR" ? "border-destructive font-medium" : "border-warning/50"}`}>
              {plain(`${w.message} ${w.fix ?? ""}`)}
            </p>
          ))}
          {plan.blocks.length > 0 && (
            <ul aria-label="What stops this" className="space-y-2">
              {plan.blocks.map((p, i) => (
                <li key={`${p.code}-${i}`} className="rounded-lg border border-destructive/50 p-2">
                  {plain(`${p.message} ${p.fix ?? ""}`)}
                </li>
              ))}
            </ul>
          )}
          {!!plan.canceledPayments?.length && (
            <ul aria-label="Payments taken back" className="list-disc pl-5">
              {plan.canceledPayments.map((c) => (
                <li key={c.paymentId}>
                  {c.name}: {money(c.netCents)}
                  {c.backupWithholdingCents > 0 && ` (${money(c.backupWithholdingCents)} of tax held back is undone)`}
                </li>
              ))}
            </ul>
          )}
          {plan.afterwards.map((a) => (
            <p key={a.what} className="text-muted-foreground">
              Afterwards: {plain(a.what)}
            </p>
          ))}
          <Refused error={freeze.error} />
          {plan.ok && plan.expected && (
            <Button
              type="button"
              disabled={freeze.busy}
              onClick={async () => {
                const shown = planned!;
                if (
                  await freeze.run(async () => {
                    try {
                      await savePlan("SAVE_CORRECTION", shown.request, shown.plan.expected!);
                    } catch (e) {
                      if (e instanceof PayrollRefusal && e.code === "PLAN_CHANGED") setPlanned({ request: shown.request, plan: await planCorrection(shown.request) });
                      throw e;
                    }
                  })
                )
                  setSent(true);
              }}
            >
              Send for approval
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

interface TakenBackProps {
  /** The payroll the pay was taken out of. */
  runId: string;
  /** Only what this reversal took back; left out, everything taken back from the payroll. */
  reversalId?: string;
  payday: string | null;
  periodId?: string | null;
}

/** After the reversal is approved: who was taken back, and a way to pay each of them again. */
export function TakenBack({ runId, reversalId, payday, periodId }: TakenBackProps) {
  const query = useQuery({ queryKey: ["workforce", "finish", runId, "payments"], queryFn: () => readPayments(runId), retry: false });
  const rows = (query.data?.reversed_unpaid ?? []).filter((r) => !reversalId || r.run_id === reversalId);
  if (!rows.length) return <Refused error={query.error} />;
  return (
    <section aria-label="Reversed: pay them again" className="space-y-2 rounded-xl border bg-card p-4 text-sm">
      <h2 className="font-display text-lg">Reversed: pay them again</h2>
      <p>This pay never went out and is reversed. Everyone else stays paid.</p>
      {!hasRunRules(rulesDate()) && <NoRulesYet year={rulesDate().slice(0, 4)} />}
      {rows.map((r) => (
        <div key={`${r.payee_id}-${r.payment_id}`} className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0">{r.name ?? "This person"}</span>
          <Button asChild variant="outline">
            <Link
              to={`${ROUTES.more}?${new URLSearchParams({ again: r.payee_id, type: r.payment_id ? "contractor" : "staff", ...(payday ? { after: payday } : {}), ...(periodId ? { period: periodId } : {}) })}`}
            >
              Pay them in a new run
            </Link>
          </Button>
        </div>
      ))}
    </section>
  );
}
