import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money, shortDay } from "../model";
import { plain } from "../words";
import { earningLabel, type StubRow } from "../stubs/model";
import { planCorrection, savePlan, type Correction } from "./api";
import { Field, Pick } from "./fields";
import { PayrollRefusal, ROUTES, todayInDenver } from "./model";
import { Refused, useSave } from "./shared";

interface CorrectSentProps {
  runId: string;
  mistake: "OVERPAID" | "REVERSE_SENT";
  /** The paycheck already chosen. */
  stub?: StubRow;
}

/** Form fields the server's questions are already answered by. Any other question is shown as written. */
const ASKED = ["corrected", "method", "writtenAgreementOnFile", "writtenAgreementSignedOn", "writtenNoticeGivenOn", "reason"];
const toCents = (v: string) => Math.round(Number(v) * 100);
const dollars = (cents: number) => (cents / 100).toFixed(2);
const later = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** A correction for money already sent. The server works it out; nothing changes until it is sent for approval. */
export function CorrectSent({ runId, mistake, stub }: CorrectSentProps) {
  return <CorrectionForm runId={runId} stub={mistake === "OVERPAID" ? stub : undefined} />;
}

function CorrectionForm({ runId, stub }: { runId: string; stub?: StubRow }) {
  const paid = stub?.content;
  const today = todayInDenver();
  const [lines, setLines] = useState(() => (paid?.earnings ?? []).map((e) => ({ hours: e.hours === null ? "" : String(e.hours), dollars: dollars(e.cents) })));
  const [method, setMethod] = useState("NEXT_PAYCHECK");
  const [agreed, setAgreed] = useState(false);
  const [notice, setNotice] = useState("");
  const [signed, setSigned] = useState("");
  const [repayOn, setRepayOn] = useState(today);
  // Filled in from their last paycheck, two weeks on. Staff change what differs.
  const [next, setNext] = useState(() => ({
    payday: paid ? later(paid.payday, 14) : "",
    periodStart: paid ? later(paid.periodStart, 14) : "",
    periodEnd: paid ? later(paid.periodEnd, 14) : "",
    gross: paid ? dollars(paid.grossCents) : "",
    net: paid ? dollars(paid.netCents) : "",
    hours: paid?.earnings.some((e) => e.hours !== null) ? String(paid.earnings.reduce((n, e) => n + (e.kind.includes("PREMIUM") ? 0 : (e.hours ?? 0)), 0)) : "",
    minimumWage: "",
  }));
  const [reason, setReason] = useState("");
  const [planned, setPlanned] = useState<{ request: ReturnType<typeof body>; plan: Correction } | null>(null);
  const plan = planned?.plan ?? null;
  const setPlan = (_none: null) => setPlanned(null);
  const [sent, setSent] = useState(false);
  const check = useSave();
  const freeze = useSave();

  /** Any change makes the last answer out of date. */
  const edit =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setPlan(null);
    };
  const line = (i: number, patch: { hours?: string; dollars?: string }) =>
    edit(setLines)(
      lines.map((l, at) => {
        if (at !== i) return l;
        const rate = paid!.earnings[i].rateCents;
        // Changing hours refigures the amount from the rate the paystub recorded.
        return patch.hours !== undefined && rate != null ? { hours: patch.hours, dollars: dollars(Math.round(rate * Number(patch.hours))) } : { ...l, ...patch };
      }),
    );
  const nextField = (key: keyof typeof next, label: string, type: "date" | "number", required = true) => (
    <Field label={label}>
      <Input type={type} step={type === "number" ? "0.01" : undefined} min={type === "number" ? 0 : undefined} required={required} value={next[key]} onChange={(e) => edit(setNext)({ ...next, [key]: e.target.value })} />
    </Field>
  );

  const body = () => ({
    runId,
    correctionRunId: crypto.randomUUID(),
    reason: reason.trim(),
    ...(!paid
      ? { mistake: "REVERSE_SENT" }
      : {
          mistake: "OVERPAID",
          people: [
            {
              staffId: stub!.staff_id,
              earnings: paid.earnings.map((e, i) => {
                const hours = lines[i].hours === "" ? null : Number(lines[i].hours);
                const cents = toCents(lines[i].dollars);
                const { rateCents, ...rest } = e;
                return { ...rest, hours, cents, ...(rateCents != null ? { rateCents } : {}) };
              }),
            },
          ],
          method,
          ...(method === "REPAYMENT"
            ? { repaymentDate: repayOn }
            : {
                writtenAgreementOnFile: agreed,
                writtenAgreementSignedOn: agreed ? signed || null : null,
                writtenNoticeGivenOn: notice || null,
                nextPaycheck: {
                  payday: next.payday,
                  periodStart: next.periodStart,
                  periodEnd: next.periodEnd,
                  grossCents: toCents(next.gross),
                  netBeforeRecoveryCents: toCents(next.net),
                  hoursWorked: next.hours === "" ? null : Number(next.hours),
                },
                minimumWage: next.minimumWage ? { centsPerHour: toCents(next.minimumWage), source: "Entered with this correction" } : null,
              }),
        }),
  });

  if (sent && plan)
    return (
      <p role="status" className="text-sm">
        Sent for approval. <Link className="font-medium underline" to={ROUTES.run(plan.correctionRunId)}>Approve and finish this fix</Link>
      </p>
    );
  return (
    <div className="space-y-3">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setPlan(null);
          const request = body();
          void check.run(async () => setPlanned({ request, plan: await planCorrection(request) }));
        }}
      >
        {paid && (
          <>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">What they should have been paid for payday {shortDay(paid.payday)}</legend>
              {paid.earnings.map((e, i) => (
                <div key={`${e.kind}-${i}`} className="grid gap-2 md:grid-cols-2">
                  {e.hours !== null && (
                    <Field label={`${earningLabel(e.kind)}: hours (paid ${e.hours})`}>
                      <Input type="number" step="0.01" min={0} required value={lines[i].hours} onChange={(ev) => line(i, { hours: ev.target.value })} />
                    </Field>
                  )}
                  <Field label={`${earningLabel(e.kind)}: amount (paid ${money(e.cents)})`}>
                    <Input type="number" step="0.01" min={0} required value={lines[i].dollars} onChange={(ev) => line(i, { dollars: ev.target.value })} />
                  </Field>
                </div>
              ))}
            </fieldset>
            <Pick
              label="How will the extra come back?"
              value={method}
              onChange={edit(setMethod)}
              options={[
                ["NEXT_PAYCHECK", "Take it from their next paycheck"],
                ["REPAYMENT", "They pay it back"],
              ]}
            />
            {method === "REPAYMENT" ? (
              <Field label="Day they pay it back">
                <Input type="date" required value={repayOn} onChange={(e) => edit(setRepayOn)(e.target.value)} />
              </Field>
            ) : (
              <>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={agreed} onChange={(e) => edit(setAgreed)(e.target.checked)} />
                  They signed an agreement allowing this deduction
                </label>
                {agreed && (
                  <Field label="What date is on that agreement?">
                    <Input type="date" max={today} value={signed} onChange={(e) => edit(setSigned)(e.target.value)} />
                  </Field>
                )}
                <Field label="Day they were told in writing">
                  <Input type="date" max={today} value={notice} onChange={(e) => edit(setNotice)(e.target.value)} />
                </Field>
                <fieldset className="grid gap-2 md:grid-cols-2">
                  <legend className="text-sm font-medium">Their next paycheck (filled in from the last one)</legend>
                  {nextField("payday", "Payday", "date")}
                  {nextField("periodStart", "First day it covers", "date")}
                  {nextField("periodEnd", "Last day it covers", "date")}
                  {nextField("gross", "Gross pay ($)", "number")}
                  {nextField("net", "Take-home pay ($)", "number")}
                  {nextField("hours", "Hours (blank if salaried)", "number", false)}
                  {nextField("minimumWage", "Minimum wage per hour ($)", "number", false)}
                </fieldset>
              </>
            )}
          </>
        )}
        <Field label="Why?" help="A few words, without account numbers.">
          <Input required maxLength={300} value={reason} onChange={(e) => edit(setReason)(e.target.value)} />
        </Field>
        <Refused error={check.error} />
        <Button type="submit" variant={plan?.expected ? "outline" : "default"} disabled={check.busy}>
          Check what happens
        </Button>
      </form>
      {plan && (
        <div className="space-y-3 rounded-lg border p-3 text-sm">
          {plan.blocks.length > 0 && (
            <ul aria-label="What stops this" className="space-y-2">
              {plan.blocks.map((p, i) => (
                <li key={`${p.code}-${i}`} className="rounded-lg border border-destructive/50 p-2">
                  {plain(`${p.message} ${p.fix ?? ""}`)}
                </li>
              ))}
            </ul>
          )}
          {plan.markForCpa && <p className="rounded-lg border border-warning/50 p-2">Nothing has changed. Send the pay date, the person and the correct amounts to the CPA.</p>}
          {plan.warnings.map((w, i) => (
            <p key={`${w.code}-${i}`} className="rounded-lg border border-warning/50 p-2">
              {plain(`${w.message} ${w.fix ?? ""}`)}
            </p>
          ))}
          {plan.questions
            .filter((q) => !ASKED.includes(q.id))
            .map((q) => (
              <p key={q.id}>
                <span className="font-medium">{plain(q.ask)}</span> {q.help && plain(q.help)}
              </p>
            ))}
          <ol className="list-inside list-decimal">
            {plan.steps.map((s) => (
              <li key={s}>{plain(s)}</li>
            ))}
          </ol>
          {plan.recoverFromStaff.map((m) => (
            <p key={`from-${m.label}`}>
              To get back from {m.label}: {money(m.cents)}
            </p>
          ))}
          {plan.payToStaff.map((m) => (
            <p key={`to-${m.label}`}>
              To pay {m.label}: {money(m.cents)}
            </p>
          ))}
          {plan.recovery && (
            <p>
              Take {money(plan.recovery.takeCents)} from the next paycheck by adding it under their regular deductions.
              {plan.recovery.leftCents > 0 && ` ${money(plan.recovery.leftCents)} is left for later paychecks.`}
            </p>
          )}
          {plan.afterwards.map((a) => (
            <p key={a.what} className="text-muted-foreground">
              Afterwards: {plain(a.what)} {a.dueBy && `By ${shortDay(a.dueBy)}.`}
            </p>
          ))}
          <Refused error={freeze.error} />
          {plan.ok && plan.expected && (
            <Button
              disabled={freeze.busy}
              onClick={async () => {
                const { request, plan: shown } = planned!;
                if (
                  await freeze.run(async () => {
                    try {
                      await savePlan("SAVE_CORRECTION", request, shown.expected!);
                    } catch (e) {
                      // The figures moved: show the new ones beside what differs.
                      if (e instanceof PayrollRefusal && e.code === "PLAN_CHANGED") setPlanned({ request, plan: await planCorrection(request) });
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
