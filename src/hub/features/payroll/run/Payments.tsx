import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money, shortDay } from "../model";
import { saveFile } from "../stubs/StubView";
import { approvePayments, fileVoid, markSent, makeBankFile, makeChecks, releasePayment, saveCheckNumber, type Check } from "./api";
import { CheckPrint } from "./CheckPrint";
import { HandedOut, HANDED_OUT, type Answer } from "./HandedOut";
import { holdsApproval, liveFile, PayrollRefusal, ROUTES, type Payments, type Review, todayInDenver, otherYear, suggestedDay } from "./model";
import { DayProblem } from "./PaidDay";
import { Amounts, Card, ProblemList, Refused, useSave } from "./shared";

function Release({ runId, payee, code, onDone }: { runId: string; payee: string; code: string; onDone: () => void }) {
  const save = useSave();
  const [note, setNote] = useState("");
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await save.run((id) => releasePayment(id, runId, payee, code, note.trim()))) onDone();
      }}
    >
      <label className="min-w-0 flex-1 basis-56 space-y-1 text-sm">
        <span>What did you check?</span>
        <Input required maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <Button type="submit" variant="outline" disabled={save.busy}>
        I checked, allow it
      </Button>
      <div className="basis-full">
        <Refused error={save.error} />
      </div>
    </form>
  );
}

export function ReviewPayments({ runId, review, onChange }: { runId: string; review: Review; onChange: () => void }) {
  const save = useSave();
  const { payments, problems } = review;
  const blocked = problems.some(holdsApproval);
  return (
    <Card title="Review payments">
      <ul className="space-y-2">
        {payments.map((item) => (
          <li key={item.idempotencyKey} className="space-y-2 rounded-lg border p-3">
            <Amounts
              rows={[
                [
                  `${item.payeeName}${item.accountLast4 ? ` · account ending ${item.accountLast4}` : item.method === "CHECK" ? " · by check" : " · on the agency's site"}`,
                  money(item.amountCents),
                ],
                ["Arrives", shortDay(item.effectiveDate)],
              ]}
            />
            {problems
              .filter((p) => p.about === item.payeeId)
              .map((p) => (
                <div key={p.code} className="space-y-2 border-t pt-2">
                  <p className={p.blocking ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
                    {p.message}
                    {!p.blocking && p.reviewable && " (Checked.)"}
                  </p>
                  {p.blocking && p.reviewable && <Release runId={runId} payee={item.payeeId} code={p.code} onDone={onChange} />}
                </div>
              ))}
          </li>
        ))}
        {review.internationalTransfers.map((t) => (
          <li key={t.payeeName} className="rounded-lg border p-3 text-sm">
            Send {(t.amountMinorUnits / 100).toFixed(2)} {t.currency} to {t.payeeName} through {t.service} on {shortDay(t.sendOn)}.
          </li>
        ))}
      </ul>
      <ProblemList items={problems.filter((p) => !payments.some((i) => i.payeeId === p.about))} />
      <p className="font-medium">Total: {money(review.totalCents)}</p>
      <Refused error={save.error} />
      {blocked && <p className="text-sm">Settle each item marked above, then approve.</p>}
      <Button
        disabled={blocked || save.busy}
        onClick={async () => {
          if (await save.run((id) => approvePayments(id, runId, review.batchHash, review.totalCents))) onChange();
        }}
      >
        Approve these payments
      </Button>
    </Card>
  );
}

function CheckNumber({ runId, payee, name }: { runId: string; payee: string; name: string }) {
  const save = useSave();
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState("");
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await save.run((id) => saveCheckNumber(id, runId, payee, value))) setSaved(value);
      }}
    >
      <label className="min-w-0 space-y-1 text-sm">
        <span>Check number for {name}</span>
        <Input inputMode="numeric" pattern="[0-9]{1,10}" required value={value} onChange={(e) => setValue(e.target.value)} />
      </label>
      <Button type="submit" variant="outline" disabled={save.busy}>
        Save number
      </Button>
      {saved === value && saved && <p className="text-sm text-success">Saved.</p>}
      <div className="basis-full">
        <Refused error={save.error} />
      </div>
    </form>
  );
}

/** A file that was made but never sent can be thrown away, with a reason kept on record. */
export function VoidFile({ file, onDone, label = "Cancel this file" }: { file: Payments["files"][number]; onDone: () => void; label?: string }) {
  const save = useSave();
  const [reason, setReason] = useState("");
  const [refused, setRefused] = useState(false);
  const [answer, setAnswer] = useState<Answer>("");
  const asked = !!file.handed_out || refused;
  return (
    <details className="text-sm">
      <summary className="flex min-h-11 cursor-pointer items-center underline">{label}</summary>
      <form
        className="mt-2 flex flex-wrap items-end gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await save.run(() =>
            fileVoid(file.id, reason.trim(), asked && answer === "NOT_SENT").catch((cause: unknown) => {
              if (cause instanceof Error && HANDED_OUT.test(cause.message)) {
                setRefused(true);
                onDone(); // reloads who has it
              }
              throw cause;
            }),
          );
          if (ok) onDone();
        }}
      >
        {asked && <HandedOut kind={file.kind === "CHECKS" ? "CHECKS" : "BANK_FILE"} handouts={file.handouts} answer={answer} onAnswer={setAnswer} />}
        <label className="min-w-0 flex-1 basis-56 space-y-1">
          <span>Why was it not sent? No account numbers.</span>
          <Input required value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </label>
        <Button type="submit" variant="outline" disabled={save.busy || reason.trim().length < 3 || (asked && answer !== "NOT_SENT")}>
          Cancel file
        </Button>
        <div className="basis-full">
          <Refused error={save.error} />
        </div>
      </form>
    </details>
  );
}

interface AcknowledgeProps {
  /** A question that must be answered before confirming. */
  children?: ReactNode;
  blocked?: boolean;
  label: string;
  yes: string;
  means: string;
  busy: boolean;
  onConfirm: () => void;
}
/** A statement that cannot be taken back: say what it means before it is made. */
function Acknowledge({ label, yes, means, busy, onConfirm, children, blocked }: AcknowledgeProps) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <div>
        <Button onClick={() => setAsking(true)}>{label}</Button>
      </div>
    );
  return (
    <div role="group" aria-label={label} className="space-y-2 rounded-lg border border-warning p-3 text-sm">
      <p>{means} You cannot undo this here.</p>
      {children}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || blocked} onClick={onConfirm}>
          {yes}
        </Button>
        <Button variant="outline" onClick={() => setAsking(false)}>
          Not yet
        </Button>
      </div>
    </div>
  );
}

/** Checks taken back by a reversal. Their numbers are never paid. */
export function VoidChecks({ payments }: { payments: Payments }) {
  const gone = payments.files.filter((f) => f.kind === "CHECKS").flatMap((f) => f.items.filter((i) => i.void));
  return gone.map((i) => (
    <p key={i.id} className="rounded-lg border border-destructive p-3 text-sm font-medium">
      Do not hand over {i.check_number ? `check ${i.check_number}` : "the voided check"} ({money(i.amount_cents)}). It is void. If it is printed, destroy it.
    </p>
  ));
}

interface PaidOnPaydayProps {
  runId: string;
  payday: string;
  busy: boolean;
  onYes: () => void;
}
/** Marked in a later year than the payday, so ask before recording: tax forms go by the year of the payday. */
function PaidOnPayday({ runId, payday, busy, onYes }: PaidOnPaydayProps) {
  const [step, setStep] = useState<"" | "ASK" | "NO">("");
  const day = `${shortDay(payday)}, ${payday.slice(0, 4)}`;
  if (!step)
    return (
      <div>
        <Button onClick={() => setStep("ASK")}>I uploaded it</Button>
      </div>
    );
  if (step === "NO")
    return (
      <div role="alert" className="space-y-1 rounded-lg border border-warning p-3 text-sm">
        <p>Then this payment must be reversed and entered again with a new payday. Nothing has been recorded.</p>
        <Link className="inline-flex min-h-11 items-center underline" to={`${ROUTES.run(runId)}?reverse=1`}>
          Reverse this payment
        </Link>
      </div>
    );
  return (
    <div role="group" aria-label="Did the bank pay on the payday?" className="space-y-2 rounded-lg border border-warning p-3 text-sm">
      <p>Did the bank pay this on {day}? Yes records the file as uploaded. You cannot undo this here.</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={onYes}>
          Yes
        </Button>
        <Button variant="outline" onClick={() => setStep("NO")}>
          No
        </Button>
      </div>
    </div>
  );
}

interface BankFileProps {
  runId: string;
  payments: Payments;
  review: Review | undefined;
  payday: string | null;
  /** When the payroll was approved: checks cannot have been handed over before it. */
  approvedAt: string;
  /** A returned payment is waiting, so an earlier file does not count. */
  sendingAgain: boolean;
  onChange: () => void;
}

export function BankFile({ runId, payments, review, payday, approvedAt, sendingAgain, onChange }: BankFileProps) {
  const today = todayInDenver();
  /** The day typed for the checks; until then, the suggestion. */
  const [typedDay, setHandedOn] = useState<string>();
  const save = useSave();
  const [reason, setReason] = useState("");
  const [checks, setChecks] = useState<Check[]>([]);
  /** Which kind the server refused to make again because someone has the earlier one. */
  const [refused, setRefused] = useState<"" | "BANK_FILE" | "CHECKS">("");
  const [answers, setAnswers] = useState<{ BANK_FILE: Answer; CHECKS: Answer }>({ BANK_FILE: "", CHECKS: "" });
  const answer = (kind: "BANK_FILE" | "CHECKS", value: Answer) => setAnswers((now) => ({ ...now, [kind]: value }));
  const hash = payments.approval?.batch_hash ?? "";
  const made = (kind: string) => (sendingAgain ? undefined : payments.files.find((f) => f.kind === kind && liveFile(f)));
  const bank = made("BANK_FILE");
  const checksFile = made("CHECKS");
  // Checks sent again are exempt from the year rule, and date from when their list was made.
  const resend = !!checksFile?.resend;
  const earliest = todayInDenver(new Date(resend ? checksFile!.created_at : approvedAt));
  const yearPayday = resend ? null : payday;
  const handedOn = typedDay ?? suggestedDay(payday, today, earliest);
  /** A bank file marked in a later year than its payday: was it really paid on the payday? */
  const lateBank = !!bank && !bank.resend && !!payday && today.slice(0, 4) > payday.slice(0, 4);
  const asked = { BANK_FILE: !!bank?.handed_out || refused === "BANK_FILE", CHECKS: !!checksFile?.handed_out || refused === "CHECKS" };
  const held = (kind: "BANK_FILE" | "CHECKS") => asked[kind] && answers[kind] !== "NOT_SENT";
  // "Not sent" goes to the server only when the question was on screen and answered so.
  const again = (kind: "BANK_FILE" | "CHECKS", replaceReason: string | null) => ({ replaceReason, ...(asked[kind] && answers[kind] === "NOT_SENT" ? { notSent: true } : {}) });
  const noteHandedOut = (kind: "BANK_FILE" | "CHECKS") => (e: unknown) => {
    if (e instanceof PayrollRefusal && e.code === "FILE_HANDED_OUT") setRefused(kind);
    throw e;
  };
  const items = review?.payments ?? [];
  const byCheck = items.filter((i) => i.method === "CHECK");
  // The review may be unavailable after the file is made, so the bank section shows unless we know there is no deposit.
  const hasBank = !review || items.some((i) => i.method === "ACH") || !!bank;
  const sent = async (fileId: string, sentOn?: string) => {
    // Refresh either way: if another file took this one's place, the list then shows it.
    await save.run(() => markSent(runId, fileId, sentOn));
    onChange();
  };

  async function download() {
    await save.run(async () => {
      const file = await makeBankFile(runId, hash, again("BANK_FILE", bank ? reason.trim() : null)).catch(noteHandedOut("BANK_FILE"));
      const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
      saveFile(file.name, file.contentType, bytes);
      setReason("");
      setRefused("");
      answer("BANK_FILE", ""); // the new copy is a new download
    });
    onChange();
  }
  return (
    <Card title="Send the money">
      {hasBank && (
        <div className="space-y-2">
          <h3 className="font-medium">Direct deposit</h3>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>Download the file. It downloads once.</li>
            <li>Sign in to the clinic's bank and open the direct deposit file upload.</li>
            <li>Upload the file without opening or changing it, and check the total matches {payments.approval && money(payments.approval.total_cents)}.</li>
            <li>Approve it at the bank, then delete the file from this computer.</li>
          </ol>
          {bank ? (
            <div className="space-y-2">
              <p className="text-sm">
                The direct deposit file was made by {bank.created_by ?? "a pay manager"}.{bank.status !== "SENT" && " Upload that copy. Make it again only if it was lost and never uploaded."}
              </p>
              {bank.status !== "SENT" && (
                <>
                  <details className="text-sm">
                    <summary className="flex min-h-11 cursor-pointer items-center underline">Make the file again</summary>
                    <div className="mt-2 flex flex-wrap items-end gap-2">
                      {asked.BANK_FILE && <HandedOut kind="BANK_FILE" handouts={bank.handouts} answer={answers.BANK_FILE} onAnswer={(v) => answer("BANK_FILE", v)} />}
                      <label className="min-w-0 flex-1 basis-56 space-y-1">
                        <span>Why? No account numbers.</span>
                        <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
                      </label>
                      <Button variant="outline" disabled={save.busy || reason.trim().length < 3 || held("BANK_FILE")} onClick={() => void download()}>
                        Download again
                      </Button>
                    </div>
                  </details>
                  <VoidFile file={bank} onDone={onChange} />
                </>
              )}
            </div>
          ) : (
            <>
              {asked.BANK_FILE && <HandedOut kind="BANK_FILE" handouts={undefined} answer={answers.BANK_FILE} onAnswer={(v) => answer("BANK_FILE", v)} />}
              <Button disabled={save.busy || !hash || held("BANK_FILE")} onClick={() => void download()}>
                Download direct deposit file
              </Button>
            </>
          )}
        </div>
      )}
      {byCheck.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-medium">Paid by check</h3>
          {byCheck.map((i) => (
            <CheckNumber key={i.idempotencyKey} runId={runId} payee={i.payeeId} name={`${i.payeeName} (${money(i.amountCents)})`} />
          ))}
          {asked.CHECKS && <HandedOut kind="CHECKS" handouts={checksFile?.handouts} answer={answers.CHECKS} onAnswer={(v) => answer("CHECKS", v)} />}
          <Button
            variant="outline"
            disabled={save.busy || held("CHECKS")}
            onClick={async () => {
              await save.run(async () => {
                setChecks(await makeChecks(runId, hash, again("CHECKS", checksFile ? "Printed again" : null)).catch(noteHandedOut("CHECKS")));
                setRefused("");
                answer("CHECKS", "");
              });
              onChange();
            }}
          >
            Show what to write on each check
          </Button>
          <ul className="space-y-1 text-sm">
            {checks.map((c) => (
              <li key={c.payeeName + c.amountCents}>
                Check {c.checkNumber ?? "(no number)"}: {c.payeeName}, {money(c.amountCents)}, dated {shortDay(c.date)}
              </li>
            ))}
          </ul>
          <CheckPrint checks={checks} />
        </div>
      )}
      {/* Outside the block above: nobody may be left to pay by check. */}
      <VoidChecks payments={payments} />
      {checksFile && checksFile.status !== "SENT" && <VoidFile file={checksFile} onDone={onChange} />}
      <Refused error={save.error} />
      {save.error instanceof PayrollRefusal && save.error.code === "FILE_NOT_CURRENT" && <p className="text-sm">Use the current file shown here: upload or mark that one instead.</p>}
      {(bank || checksFile || byCheck.length > 0) && (
        <section aria-label="When it is done" className="mt-6 space-y-3 border-t pt-4">
          <h3 className="font-medium">When it is done</h3>
          {bank &&
            (bank.status === "SENT" ? (
              <p className="text-sm text-success">Direct deposit: marked as uploaded.</p>
            ) : lateBank ? (
              <PaidOnPayday runId={runId} payday={payday!} busy={save.busy} onYes={() => void sent(bank.id)} />
            ) : (
              <Acknowledge
                label="I uploaded it"
                yes="Yes, I uploaded it"
                means="This records that the direct deposit file is uploaded and approved at the bank."
                busy={save.busy}
                onConfirm={() => void sent(bank.id)}
              />
            ))}
          {checksFile &&
            (checksFile.status === "SENT" ? (
              <p className="text-sm text-success">Checks: marked as written.</p>
            ) : (
              <Acknowledge
                label="The checks are written"
                yes="Yes, every check is written"
                means={checksFile.items.some((i) => i.void) ? "This records that every check above that is not void is written." : "This records that every check above is written."}
                busy={save.busy}
                blocked={!handedOn || handedOn > today || handedOn < earliest || otherYear(handedOn, yearPayday)}
                onConfirm={() => void sent(checksFile.id, handedOn)}
              >
                <label className="block space-y-1">
                  <span>What date were the checks handed over or ready to collect?</span>
                  <Input type="date" min={earliest} max={today} value={handedOn} onChange={(e) => setHandedOn(e.target.value)} />
                </label>
                <DayProblem
                  runId={runId}
                  payday={yearPayday}
                  today={today}
                  day={handedOn}
                  min={earliest}
                  minIs={resend ? "when this list was made" : "when this payroll was approved"}
                />
              </Acknowledge>
            ))}
          {byCheck.length > 0 && !checksFile && <p className="text-sm">Choose "Show what to write on each check", then mark the checks as written here.</p>}
        </section>
      )}
      <p className="text-sm">Taxes paid on an agency's own site are listed separately.</p>
      <Button asChild variant="outline">
        <Link to={ROUTES.due}>What's due</Link>
      </Button>
    </Card>
  );
}
