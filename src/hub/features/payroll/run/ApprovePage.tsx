import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { call } from "@/hub/features/workforce/leave-api";
import { TwoStepNotice } from "@/hub/features/account/TwoStepPrompt";
import type { Agency } from "../../../../../supabase/functions/_shared/payroll/contract";
import { errorText } from "../errors";
import { money, shortDay } from "../model";
import { agencyNames } from "../setup/model";
import { approveTitle } from "../waiting";
import { approveRun, calculate, readApproval, readPayments, readWaitingItem, type WaitingFigures } from "./api";
import { PayrollRefusal, reversalOf, ROUTES } from "./model";
import { Paychecks } from "./Paychecks";
import { ReviewPayments } from "./Payments";
import { Card, PayMethods, ProblemList, Refused, SendBack, useSave } from "./shared";

const Back = () => (
  <Button asChild variant="outline">
    <Link to={ROUTES.periods}>Back to Payroll</Link>
  </Button>
);
const gone = (error: unknown) => error instanceof PayrollRefusal && error.code === "NOT_WAITING";
const figures = (kind: string, id: string) => ({ queryKey: ["workforce", "approve", kind, id], queryFn: () => readWaitingItem(kind, id), retry: false });

/** Route: /hub/team/payroll/approve/:kind/:id. One waiting item: its figures and the answer. */
export default function ApprovePage() {
  const { kind = "", id = "" } = useParams();
  return (
    <PageShell>
      <PageHeader title={approveTitle(kind)} />
      <TwoStepNotice />
      <div className="max-w-3xl space-y-4">
        <Item key={`${kind}-${id}`} kind={kind} id={id} />
        <Back />
      </div>
    </PageShell>
  );
}

function Item({ kind, id }: { kind: string; id: string }) {
  if (kind === "RUN") return <ApproveRun runId={id} />;
  if (kind === "PAYMENTS") return <ApprovePayments runId={id} />;
  return <ApproveChange kind={kind} id={id} />;
}

function ApproveRun({ runId }: { runId: string }) {
  const save = useSave();
  const [stubs, setStubs] = useState<"MADE" | "LEFT" | null>(null);
  const approval = useQuery({ queryKey: ["workforce", "finish", runId, "approval"], queryFn: () => readApproval(runId) });
  const run = approval.data?.run;
  const skip = run?.kind === "SKIP";
  const item = useQuery({ ...figures("RUN", runId), enabled: !!run && !skip && !approval.data?.approval });
  const calc = item.data?.kind === "RUN" ? item.data.preview : null;
  const methods = useQuery({ queryKey: ["workforce", "finish", runId, "payments"], queryFn: () => readPayments(runId), enabled: !!run && !skip, retry: false });
  if (approval.isPending) return <LoadingState label="Loading this pay run…" />;
  if (approval.isError) return <LoadErrorState label="This pay run" detail={errorText(approval.error)} onRetry={() => void approval.refetch()} />;
  if (!run) return <p>Nothing is waiting here.</p>;
  if (reversalOf(approval.data, runId)) return <p role="status">This pay run was reversed. There is nothing to approve.</p>;
  if (approval.data.approval || stubs)
    return (
      <Card title="Approved">
        <p role="status" className="text-sm">
          {stubs === "LEFT" ? "Approved. The paystubs are not made yet: a pay manager makes them on the pay run." : stubs === "MADE" && !skip ? "Approved, and the paystubs are made." : "This pay run is already approved."}
        </p>
        <Button asChild>
          <Link to={ROUTES.run(runId)}>Open the pay run</Link>
        </Button>
      </Card>
    );
  const checks = approval.data.setup_checks.filter((c) => c.blocks);
  const changed = !!approval.data.changed;
  if (approval.data.sent_back && approval.data.sent_back.answer === null)
    return <p role="status">Sent back to be corrected: {approval.data.sent_back.reason}</p>;
  async function approve() {
    const ok = await save.run(() => approveRun(runId, item.data?.kind === "RUN" ? item.data.contentHash : run!.content_hash));
    if (!ok) return;
    let made = "MADE" as "MADE" | "LEFT";
    if (!skip) await calculate(runId, "CALCULATE").catch(() => (made = "LEFT"));
    setStubs(made);
    void approval.refetch();
  }
  return (
    <Card title="Check the paychecks">
      <p className="text-sm">
        Payday {shortDay(run.content.payday)}. Saved by {run.frozen_by_name ?? "a pay manager"}.
      </p>
      {skip ? (
        <p className="text-sm">This pay period is skipped: nobody is paid.</p>
      ) : calc ? (
        <>
          <PayMethods methods={methods.data?.methods} />
          <Paychecks run={run} calc={calc} stubs={[]} />
        </>
      ) : item.error ? (
        <Refused error={item.error} label="The paychecks" onRetry={() => void item.refetch()} />
      ) : (
        <LoadingState label="Working out the paychecks…" />
      )}
      {changed && <Refused error={new Error(approval.data.change_problem ?? "Something changed after the hours were saved. They have to be saved again first.")} />}
      <ProblemList items={checks} />
      <Refused error={save.error} />
      {approval.data.can_approve ? (
        <div className="space-y-2 border-t pt-3">
          <Button disabled={save.busy || changed || checks.length > 0 || (!skip && !calc)} onClick={() => void approve()}>
            Approve this payroll
          </Button>
          <SendBack runId={runId} kind="RUN" onDone={() => void approval.refetch()} />
        </div>
      ) : (
        <p className="text-sm">{approval.data.problem}</p>
      )}
    </Card>
  );
}

function ApprovePayments({ runId }: { runId: string }) {
  const [returned, setReturned] = useState(false);
  const item = useQuery({ ...figures("PAYMENTS", runId), enabled: !returned });
  const done = (
    <Card title="Approved">
      <p role="status" className="text-sm">These payments are not waiting for an approval any more.</p>
      <Button asChild>
        <Link to={ROUTES.run(runId)}>Open the pay run</Link>
      </Button>
    </Card>
  );
  if (returned) return <p role="status">Sent back. A pay manager has to answer before it can be approved.</p>;
  if (gone(item.error)) return done;
  if (item.error) return <Refused error={item.error} label="The payments" onRetry={() => void item.refetch()} />;
  if (item.data?.kind !== "PAYMENTS") return <LoadingState label="Loading the payments…" />;
  if (item.data.preview.approval === "CURRENT") return done;
  return (
    <>
      <ReviewPayments runId={runId} review={item.data.preview} onChange={() => void item.refetch()} />
      <SendBack runId={runId} kind="PAYMENTS" onDone={() => setReturned(true)} />
    </>
  );
}

type Change = Exclude<WaitingFigures, { kind: "RUN" | "PAYMENTS" }>;
const names: Record<string, string> = { handoutHoldMinutes: "minutes after a download that we ask if the file was uploaded (not set: always)" };
const label = (key: string) => names[key] ?? key.replace(/([A-Z])/g, " $1").replace(/_/g, " ").toLowerCase();
/** Setup values are kept as {value, source, date}; show the value. */
function shown(value: unknown): string {
  if (value === null || value === undefined || value === "") return "not set";
  if (Array.isArray(value)) return value.map(shown).join(", ");
  if (typeof value === "object") {
    const held = value as Record<string, unknown>;
    return "value" in held ? shown(held.value) : Object.entries(held).map(([k, v]) => `${label(k)} ${shown(v)}`).join("; ");
  }
  return String(value);
}
const Values = ({ title, of }: { title: string; of: Record<string, unknown> }) => (
  <div className="break-words">
    <p className="font-medium">{title}</p>
    <ul>
      {Object.entries(of).map(([key, value]) => (
        <li key={key}>
          {label(key)}: {shown(value)}
        </li>
      ))}
    </ul>
  </div>
);
const accountName = (a: { accountType: string; last4: string }) => `${a.accountType === "CHECKING" ? "Checking" : "Savings"} ending ${a.last4}`;

const fileNames: Record<string, string> = { W2_EFW2: "W-2 file for Social Security", CO_W2: "Colorado W-2 file", CO_UI_WAGES: "Colorado unemployment wage file", CO_FAMLI_WAGES: "Colorado family leave wage file" };

function Facts({ item }: { item: Change }) {
  switch (item.kind) {
    case "SAFETY": {
      const days = (n: number | null | undefined) => (n == null ? "not set" : `${n} days`);
      return (
        <>
          <p>
            A changed bank account waits: {days(item.proposed.bankHoldDays)} (now {days(item.inUse.bankHoldDays)}).
          </p>
          <p>
            Numbers are kept: {days(item.proposed.sensitiveRetentionDays)} (now {days(item.inUse.sensitiveRetentionDays)}).
          </p>
        </>
      );
    }
    case "EXPORT":
      return (
        <>
          <p>
            Make the {fileNames[item.fileKind] ?? item.fileKind} for {item.period}
            {item.draft && " (practice copy)"}. It holds Social Security numbers.
          </p>
          <p className="break-words">Reason: {item.reason}</p>
        </>
      );
    case "LAW_CHALLENGE":
      return (
        <>
          <p className="font-medium">
            {item.valueName}, {item.year}
          </p>
          <p>The system uses: {item.valueInUse}</p>
          <p className="break-words">Reported: {item.note}</p>
          {item.sourceUrl && (
            <a className="underline" href={item.sourceUrl} target="_blank" rel="noreferrer">
              Open the official page
            </a>
          )}
        </>
      );
    case "BANK_ACCOUNT":
      return (
        <>
          <p>{accountName(item.account)}</p>
          <p>Check with them by phone or in person before you approve.</p>
        </>
      );
    case "PAY_SPLIT":
      return item.parts.length ? (
        <ul>
          {item.parts.map((p) => (
            <li key={p.last4 + p.accountType}>
              {accountName(p)} gets {p.rule.kind === "REMAINDER" ? "the rest" : p.rule.kind === "FIXED" ? money(p.rule.cents ?? 0) : `${(p.rule.basisPoints ?? 0) / 100}%`}
            </li>
          ))}
        </ul>
      ) : (
        <p>No split: all pay to one account.</p>
      );
    case "DEDUCTIONS":
      return (
        <>
          <p>
            From {shortDay(item.effectiveFrom)}. {item.reason}
          </p>
          <ul>
            {item.lines.map((l) => (
              <li key={l.label}>
                {l.label}: {money(l.cents)} each paycheck
                {l.kind === "GARNISHMENT" && (l.maxDisposableBasisPoints != null ? `, at most ${l.maxDisposableBasisPoints / 100}% of take-home pay (from the order)` : ", the order states no percentage limit")}
              </li>
            ))}
          </ul>
        </>
      );
    default:
      return (
        <>
          {item.kind === "AGENCY_SETUP" && <p className="font-medium">{agencyNames[item.id as Agency] ?? item.id}</p>}
          <Values title="The change" of={item.proposed} />
          {item.inUse ? <Values title="In use now" of={item.inUse} /> : <p>Nothing is in use yet.</p>}
        </>
      );
  }
}

/** The database call that answers each kind of change. */
function decision(item: Change, approve: boolean, why: string): [string, Record<string, unknown>] {
  const note = { p_note: "" };
  const answer = approve ? "APPROVED" : "REJECTED";
  const confirm = approve ? "CONFIRMED" : "REJECTED";
  switch (item.kind) {
    case "SAFETY":
      return ["payroll_safety_decide", { p_version: item.version, p_decision: answer }];
    case "EXPORT":
      return ["payroll_export_decide", { p_id: item.id, p_decision: answer, ...note }];
    case "LAW_CHALLENGE":
      return ["payroll_law_challenge_decide", { p_id: item.id, p_decision: approve ? "CONFIRMED" : "DISMISSED", p_note: why }];
    case "BANK_ACCOUNT":
      return ["payroll_bank_account_decide", { p_account: item.id, p_decision: confirm, ...note }];
    case "PAY_SPLIT":
      return ["payroll_pay_split_decide", { p_id: item.id, p_decision: confirm, ...note }];
    case "DEDUCTIONS":
      return ["payroll_deductions_decide", { p_id: item.id, p_decision: answer, ...note }];
    default:
      return ["payroll_payment_setup_decide", { p_subject: item.kind === "AGENCY_SETUP" ? item.id : "PAYMENT_SETUP", p_version: item.version, p_decision: answer, ...note }];
  }
}

/** Settings, a bank account, a pay split or deductions: the saved change and the second person's two answers. */
function ApproveChange({ kind, id }: { kind: string; id: string }) {
  const save = useSave();
  const [done, setDone] = useState("");
  const [note, setNote] = useState("");
  const item = useQuery({ ...figures(kind, id), enabled: !done });
  if (done) return <p role="status">{done}</p>;
  if (gone(item.error)) return <p role="status">Nothing more is waiting for you on this item.</p>;
  if (item.error) return <Refused error={item.error} label="This change" onRetry={() => void item.refetch()} />;
  const data = item.data;
  if (!data || data.kind === "RUN" || data.kind === "PAYMENTS") return <LoadingState label="Loading the change…" />;
  const decide = async (approve: boolean) => {
    const [name, args] = decision(data, approve, note.trim());
    const law = data.kind === "LAW_CHALLENGE";
    if (await save.run(() => call(name, args))) setDone(law ? (approve ? "Recorded as a real problem. The year has to be signed off again." : "Dismissed.") : approve ? "Approved." : "Sent back. It will not be used.");
  };
  return (
    <Card title={data.name ?? "The change"}>
      <div className="space-y-2 text-sm">
        <p>Asked by {data.askedBy ?? "a pay manager"}.</p>
        <Facts item={data} />
      </div>
      {data.kind === "LAW_CHALLENGE" && (
        <label className="block space-y-1 text-sm">
          <span>Note (needed to dismiss it)</span>
          <Input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      )}
      <Refused error={save.error} />
      <div className="flex flex-wrap gap-2">
        <Button disabled={save.busy} onClick={() => void decide(true)}>
          {data.kind === "LAW_CHALLENGE" ? "Yes, it is a real problem" : "Approve"}
        </Button>
        <Button variant="outline" disabled={save.busy || (data.kind === "LAW_CHALLENGE" && !note.trim())} onClick={() => void decide(false)}>
          {data.kind === "LAW_CHALLENGE" ? "Dismiss it" : "Send back"}
        </Button>
      </div>
    </Card>
  );
}
