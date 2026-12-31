import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { money, shortDay } from "../model";
import { errorText } from "../errors";
import { readStubs } from "../stubs/api";
import { saveFile } from "../stubs/StubView";
import { accountingFiles, approveRun, calculate, readApproval, readPayments, reviewPayments, readSpecials } from "./api";
import { Approvers } from "../setup/SecondPeople";
import { allSent, finishStep, liveFile, reversalOf, ROUTES, STEP_NAMES, stepsFor, type FinishStep } from "./model";
import { Cancel } from "./FixMistake";
import { ReadyFirst, TakenBack, UnpaidReversal } from "./Reversal";
import { OutsidePayments } from "./OutsidePayments";
import { Paychecks } from "./Paychecks";
import { BankFile, ReviewPayments, VoidChecks } from "./Payments";
import { Amounts, Card, ProblemList, PayMethods, Refused, SendBack, SentBackNotice, useSave } from "./shared";
import { agencyName } from "./text";

function Progress({ steps, current }: { steps: FinishStep[]; current: FinishStep }) {
  const at = steps.indexOf(current);
  return (
    <ol aria-label="Steps" className="flex flex-wrap gap-2 text-sm">
      {steps.map((s, i) => (
        <li
          key={s}
          aria-current={s === current ? "step" : undefined}
          className={
            s === current
              ? "rounded-full bg-primary px-3 py-1 font-medium text-primary-foreground"
              : i < at
                ? "rounded-full border px-3 py-1"
                : "rounded-full border px-3 py-1 text-muted-foreground"
          }
        >
          {i + 1}. {STEP_NAMES[s]}
        </li>
      ))}
    </ol>
  );
}

/** Everything after "Save these hours" for one pay run: check, approve, paystubs, pay. */
export function FinishRun({ runId }: { runId: string }) {
  const cache = useQueryClient();
  const save = useSave();
  const [search] = useSearchParams();
  const key = ["workforce", "finish", runId];
  const approval = useQuery({ queryKey: [...key, "approval"], queryFn: () => readApproval(runId) });
  const run = approval.data?.run;
  const skip = run?.kind === "SKIP";
  const approved = !!approval.data?.approval;
  const calc = useQuery({ queryKey: [...key, "calc"], queryFn: () => calculate(runId, "PREVIEW"), enabled: !!run && !skip, retry: false });
  const written = !!calc.data?.stored;
  const year = (calc.data?.payday ?? run?.content.payday ?? "").slice(0, 4);
  const contractor = !!run?.kind.endsWith("CONTRACTOR");
  const payday = calc.data?.payday ?? run?.content.payday ?? null;
  const stubs = useQuery({ queryKey: [...key, "stubs", year], queryFn: () => readStubs(Number(year), null), enabled: written && !contractor && !!year });
  const payments = useQuery({ queryKey: [...key, "payments"], queryFn: () => readPayments(runId), enabled: !!run && !skip, retry: false });
  const review = useQuery({ queryKey: [...key, "review"], queryFn: () => reviewPayments(runId), enabled: written, retry: false });
  const refresh = () => void cache.invalidateQueries({ queryKey: key });

  if (approval.error) return <LoadErrorState label="This pay run" detail={errorText(approval.error)} onRetry={() => void approval.refetch()} />;
  if (!approval.data) return <LoadingState label="Loading this pay run…" />;
  if (!run)
    return (
      <Card title="Nothing to finish">
        <p className="text-sm">Save the hours for the pay period first.</p>
        <Button asChild variant="outline">
          <Link to={ROUTES.periods}>Go to pay periods</Link>
        </Button>
      </Card>
    );
  const reversal = reversalOf(approval.data, runId);
  if (reversal)
    return (
      <Card title="This pay run was reversed">
        <p className="text-sm">
          {reversal.recorded_at
            ? `Reversed by ${reversal.recorded_by ?? "a pay manager"} on ${new Date(reversal.recorded_at).toLocaleString("en-US", { timeZone: "America/Denver", dateStyle: "medium", timeStyle: "short" })}.`
            : "Its approval no longer stands."}{" "}
          Nothing more is paid from it.
        </p>
        <Button asChild variant="outline">
          <Link to={ROUTES.periods}>Go to pay periods</Link>
        </Button>
      </Card>
    );

  const files = payments.data?.files.filter((f) => liveFile(f) && (f.kind === "BANK_FILE" || f.kind === "CHECKS")) ?? [];
  const sendingAgain = !!payments.data?.sending_again.length;
  const step = finishStep({
    kind: run.kind,
    approved,
    written,
    paymentsApproved: !!payments.data?.approval && review.data?.approval !== "OUT_OF_DATE",
    approvalNeeded: review.data?.approvalNeeded ?? payments.data?.approval_needed,
    nothingToPay: !!review.data && !review.data.payments.some((i) => i.method !== "AGENCY_SITE"),
    fileMade: files.length > 0 && !sendingAgain,
    // Unread counts as outstanding, so "Done" never shows before the list has arrived.
    outstanding: !payments.data || !!payments.data.outstanding?.length,
    // The server says when everyone is paid; counting the marked files is for when it has not said.
    uploaded: !sendingAgain && (payments.data?.payment_complete ?? (!review.isPending && allSent(files, review.data?.payments.map((i) => i.method)))),
  });
  const sentOn = files.flatMap((f) => (f.status === "SENT" && f.sent_on ? [f.sent_on] : [])).sort().at(-1) ?? null;
  const rows = stubs.data?.filter((s) => s.run_id === runId).map((s) => s.content) ?? [];
  const paychecks = calc.data && <Paychecks run={run} calc={calc.data} stubs={rows} />;
  const checks = approval.data.setup_checks.filter((c) => c.blocks);
  const changed = approval.data.changed && !approved;
  /** Approval, then the paystubs straight away. If the server will not let the approver make them, the next step offers it. */
  async function approve() {
    await save.run(async () => {
      await approveRun(runId, run!.content_hash);
      if (!skip) await calculate(runId, "CALCULATE");
    });
    refresh();
  }
  const waitingOnPayments = step === "PAYMENTS" || (step === "BANK_FILE" && !payments.data);

  return (
    <div className="space-y-4">
      <Progress steps={stepsFor(run.kind)} current={step} />
      <PayMethods methods={payments.data?.methods} />
      {calc.error && step !== "APPROVE" && <Refused error={calc.error} label="The paychecks" onRetry={() => void calc.refetch()} />}
      {!skip && !calc.data && !calc.error && <LoadingState label="Working out the paychecks…" />}

      {step === "APPROVE" && (
        <Card title="Check the paychecks">
          {approval.data.sent_back && <SentBackNotice note={approval.data.sent_back} kind="RUN" onDone={refresh} />}
          {skip ? <p className="text-sm">This pay period is skipped: nobody is paid.</p> : paychecks}
          {calc.error && <Refused error={calc.error} label="The paychecks" onRetry={() => void calc.refetch()} />}
          {changed && <Refused error={new Error(approval.data.change_problem ?? "Something changed after the hours were saved. Save them again, then approve that.")} />}
          <ProblemList items={checks} />
          <Refused error={save.error} />
          {approval.data.sent_back?.answer === null ? null : approval.data.can_approve ? (
            <div className="space-y-2 border-t pt-3">
              <p className="text-sm">
                Saved by {run.frozen_by_name ?? "a pay manager"}.
              </p>
              {!skip && !calc.data && <p className="text-sm text-muted-foreground">You can approve once the paychecks show.</p>}
              <Button disabled={save.busy || changed || checks.length > 0 || (!skip && !calc.data)} onClick={() => void approve()}>
                Approve this payroll
              </Button>
              <SendBack runId={runId} kind="RUN" onDone={refresh} />
            </div>
          ) : (
            <div className="space-y-1 rounded-lg border border-warning/50 p-3 text-sm">
              <p className="font-medium">Waiting for a second person</p>
              <p>{approval.data.problem}</p>
              <Approvers run={runId} />
              <p className="text-muted-foreground">It is on their Payroll page, under Waiting for you.</p>
            </div>
          )}
        </Card>
      )}

      {step === "LOCK" && (
        <Card title="Paystubs">
          <p className="text-sm">
            Approved by {approval.data.approval?.approved_by_name ?? "a second person"}. Making the paystubs saves the final amounts. They cannot be edited afterwards.
          </p>
          {paychecks}
          <Refused error={save.error} />
          <Button
            disabled={save.busy || !calc.data}
            onClick={async () => {
              await save.run(() => calculate(runId, "CALCULATE"));
              refresh();
            }}
          >
            Make paystubs
          </Button>
        </Card>
      )}

      {waitingOnPayments && (
        <>
          {review.error && <Refused error={review.error} label="The payments" onRetry={() => void review.refetch()} />}
          {payments.error && <Refused error={payments.error} label="The payments" onRetry={() => void payments.refetch()} />}
          {!review.data && !review.error && <LoadingState label="Loading the payments…" />}
          {step === "PAYMENTS" && payments.data?.can_approve === false && payments.data.sent_back?.answer !== null && (
            <div className="rounded-lg border border-warning/50 p-3 text-sm">
              <p className="font-medium">Waiting for a second person</p>
              <p>{payments.data.approve_problem}</p>
              <Approvers run={runId} />
            </div>
          )}
          {step === "PAYMENTS" && payments.data?.sent_back && <SentBackNotice note={payments.data.sent_back} kind="PAYMENTS" onDone={refresh} />}
          {step === "PAYMENTS" && review.data && <ReviewPayments runId={runId} review={review.data} onChange={refresh} />}
          {step === "PAYMENTS" && review.data && payments.data?.can_approve && <SendBack runId={runId} kind="PAYMENTS" onDone={refresh} />}
        </>
      )}

      {(step === "BANK_FILE" || (step === "PAYMENTS" && files.length > 0)) && payments.data && (
        <BankFile runId={runId} payments={payments.data} review={review.data} payday={calc.data?.payday ?? run.content.payday ?? null} approvedAt={approval.data.approval!.approved_at} sendingAgain={sendingAgain} onChange={refresh} />
      )}

      {/* A void check is still said when "Send the money" is not on screen. */}
      {!(step === "BANK_FILE" || (step === "PAYMENTS" && files.length > 0)) && payments.data && <VoidChecks payments={payments.data} />}

      {step === "BANK_FILE" && !!payments.data?.outstanding?.length && <StillToDo items={payments.data.outstanding} />}

      {search.has("reverse") && approved && payments.data?.payment_started && (
        <Card title="Reverse the pay that never went out">
          <ReadyFirst runId={runId} payday={payday}>
            <UnpaidReversal runId={runId} payments={payments.data} onChange={refresh} />
          </ReadyFirst>
        </Card>
      )}
      {(search.has("reverse") || (contractor && files.length === 0)) && approved && payments.data && !payments.data.payment_started && (
        <details open={search.has("reverse")} className="rounded-xl border bg-card p-4 text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center font-medium">Reverse this payroll</summary>
          <ReadyFirst runId={runId} payday={payday}>
            {files.length ? (
              <p className="mb-2">First cancel the unsent payment file above. Then reverse the payroll here.</p>
            ) : (
              <>
                <p className="mb-2">Nothing has been sent. Reverse it, then make the payment again.</p>
                <Cancel runId={runId} contractor={run.kind !== "REGULAR"} />
              </>
            )}
          </ReadyFirst>
        </details>
      )}
      {!!payments.data?.reversed_unpaid?.length && <TakenBack runId={runId} payday={payday} periodId={approval.data.period_id} />}
      {run.kind === "FIX_MISTAKE" && approved && <ReversalDone runId={runId} payday={payday} />}

      {payments.data && <OutsidePayments runId={runId} payments={payments.data} payday={calc.data?.payday ?? run.content.payday ?? null} onChange={refresh} />}

      {step === "DONE" && <Done sentOn={sentOn} runId={runId} skip={skip} contractor={contractor} year={year} calc={calc.data} payday={calc.data?.payday ?? run.content.payday ?? null} />}
    </div>
  );
}

/** Each thing still to be paid or recorded, with where to do it. */
/** On the approved reversal itself: find the payroll it took pay out of. */
function ReversalDone({ runId, payday }: { runId: string; payday: string | null }) {
  const year = Number(payday?.slice(0, 4));
  const runs = useQuery({ queryKey: ["workforce", "finish", runId, "specials"], queryFn: () => readSpecials(year), enabled: !!year, retry: false });
  const mine = runs.data?.find((r) => r.id === runId);
  if (!mine?.reverses_unpaid || !mine.corrects_run_id) return null;
  return <TakenBack runId={mine.corrects_run_id} reversalId={runId} payday={payday} />;
}

function StillToDo({ items }: { items: NonNullable<Awaited<ReturnType<typeof readPayments>>["outstanding"]> }) {
  return (
    <Card title="Still to do">
      <ul aria-label="Still to do" className="space-y-2">
        {items.map((o, i) => (
          <li key={i} className="space-y-1 rounded-lg border border-warning p-3 text-sm">
            <p className="font-medium">
              {o.name ?? "A tax payment"}: {o.reason}
              {o.amount_cents != null && `, ${money(o.amount_cents)}`}
            </p>
            {o.payee_kind === "AGENCY" ? (
              <Button asChild variant="outline">
                <Link to={ROUTES.due}>Pay or record it in What's due</Link>
              </Button>
            ) : o.problem === "RETURNED" ? (
              <Button asChild variant="outline">
                <Link to={`${ROUTES.more}?fix`}>Send it again</Link>
              </Button>
            ) : (
              <p>
                {o.problem === "NOT_RECORDED"
                  ? 'Pay them yourself, then record it under "Paid another way" below.'
                  : o.problem === "NOT_SENT"
                    ? 'Upload the file or write the checks, then mark it under "When it is done" above.'
                    : 'Make their direct deposit file or checks under "Send the money" above.'}
              </p>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

interface DoneProps {
  runId: string;
  sentOn: string | null;
  skip: boolean;
  contractor: boolean;
  year: string;
  payday: string | null;
  calc: Awaited<ReturnType<typeof calculate>> | undefined;
}

function Done({ runId, sentOn, skip, contractor, year, payday, calc }: DoneProps) {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    setError(null);
    try {
      const files = await accountingFiles(runId);
      const books = files.filter((f) => f.name.endsWith("-quickbooks.csv"));
      for (const f of books.length ? books : files) saveFile(f.name, f.contentType, f.text);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  if (skip)
    return (
      <Card title="Done">
        <p>This pay period is recorded as skipped. Nobody is paid and nothing goes to the bank.</p>
      </Card>
    );
  return (
    <Card title="Done">
      {payday && <p className="text-sm">Payday {shortDay(payday)}.</p>}
      {sentOn && <p className="text-sm">Payment marked as sent {shortDay(sentOn)}.</p>}
      {calc && calc.owed.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-medium">Taxes now owed</h3>
          <Amounts rows={calc.owed.map((o) => [agencyName(o.agency), money(o.cents)])} />
          <Button asChild variant="outline">
            <Link to={ROUTES.due}>See when each is due</Link>
          </Button>
        </div>
      )}
      {!contractor && (
        <Button asChild variant="outline">
          <Link to={ROUTES.stubs(runId, year)}>See the paystubs</Link>
        </Button>
      )}
      <Refused error={error} />
      {!contractor && (
        <Button disabled={busy} onClick={() => void download()}>
          Download QuickBooks file
        </Button>
      )}
    </Card>
  );
}
