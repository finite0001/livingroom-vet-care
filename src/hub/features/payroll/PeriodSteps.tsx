import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { twoStepHelp } from "@/hub/features/account/two-step";
import { TwoStepRequired } from "@/hub/features/account/TwoStepRequired";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { NativeSelect } from "@/components/ui/native-select";
import { errorText } from "./errors";
import { workforceCommand } from "../workforce/api";
import { payrollCommand, readPayrollPeriod, readProviderCodes } from "./api";
import { adapterFor, clearedAmounts, fileName, prepareFile } from "./adapters";
import {
  checkLink,
  money,
  periodLabel,
  sha256,
  shortDay,
  signedCents,
  type PayrollCheck,
  type PayrollOverview,
  type PayrollRun,
  type PeriodDetail,
} from "./model";
import { Review } from "./Review";
import { FinishRun } from "./run/FinishRun";
import type { Act, SectionProps, Send } from "./types";

const when = (value: string) => new Date(value).toLocaleString("en-US", { timeZone: "America/Denver", dateStyle: "medium", timeStyle: "short" });

interface StepProps {
  number: number;
  title: string;
  children: ReactNode;
  id?: string;
}
function Step({ number, title, children, id }: StepProps) {
  return (
    <section id={id} className="scroll-mt-20 space-y-3 rounded-xl border bg-card p-4">
      <h2 className="font-display text-lg">
        {number}. {title}
      </h2>
      {children}
    </section>
  );
}

function CheckList({ checks }: { checks: PayrollCheck[] }) {
  return (
    <ul className="space-y-2">
      {checks.map((c, i) => {
        const link = checkLink(c.code);
        const Icon = c.blocks ? CircleAlert : AlertTriangle;
        return (
          <li key={`${c.code}-${c.staff_id}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3 text-sm">
            <Icon aria-hidden className={c.blocks ? "h-4 w-4 shrink-0 text-destructive" : "h-4 w-4 shrink-0 text-warning"} />
            <span className="min-w-0 flex-1 basis-48">{c.message}</span>
            {link && (
              <Button asChild variant="outline">
                {link.to.startsWith("#") ? <a href={link.to}>{link.label}</a> : <Link to={link.to}>{link.label}</Link>}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface FreezeProps {
  outside: boolean;
  detail: PeriodDetail;
  pending: boolean;
  send: Send;
}
function Freeze({ outside, detail, pending, send }: FreezeProps) {
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState("");
  const latest = detail.runs[0];
  const blocked = detail.preview?.checks.some((c) => c.blocks) ?? true;
  if (detail.submission) return <p className="text-sm">Version {latest?.version} was submitted. Use an adjustment for any later fix.</p>;
  if (latest && !detail.changed)
    return (
      <p className="flex items-center gap-2 text-sm">
        <CheckCircle2 aria-hidden className="h-4 w-4 text-success" /> These hours are saved and up to date.
      </p>
    );
  return (
    <form
      className="space-y-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (await send("freeze", { period_id: detail.id, version: latest?.version ?? 0, reason }, requestId, "Hours saved.")) {
          setRequestId(crypto.randomUUID());
          setReason("");
        }
      }}
    >
      <p className="text-sm text-muted-foreground">
        {latest
          ? `Something changed after the hours were saved. Save them again before ${outside ? "downloading" : "approving"}.`
          : "Saving keeps these numbers so later edits cannot change them."}
      </p>
      {latest && (
        <label className="block space-y-1 text-sm">
          <span>What changed?</span>
          <Input required maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
      <Button type="submit" disabled={pending || blocked}>
        Save these hours
      </Button>
      {blocked && <p className="text-sm text-muted-foreground">Fix the problems above first.</p>}
    </form>
  );
}

interface DownloadProps {
  data: PayrollOverview;
  detail: PeriodDetail;
  run: PayrollRun;
  pending: boolean;
  act: Act;
}
function Download({ data, detail, run, pending, act }: DownloadProps) {
  const last = run.exports[0];
  const provider = data.provider;
  const needsCodes = Boolean(provider && adapterFor(provider).codes);
  const codes = useQuery({ queryKey: ["workforce", "payroll-codes", data.me, provider], queryFn: readProviderCodes, enabled: needsCodes });
  if (!provider || detail.export_checks.length > 0)
    return (
      <div className="space-y-3">
        <p className="text-sm">Payroll is saved. Fix this before downloading a file.</p>
        <CheckList checks={detail.export_checks} />
      </div>
    );
  const adapter = adapterFor(provider);
  if (needsCodes && codes.isPending) return <p role="status">Loading {provider} setup…</p>;
  if (needsCodes && codes.isError)
    return (
      <div role="alert" className="space-y-2 text-sm">
        <p>
          {provider} setup could not load. {errorText(codes.error)}
        </p>
        <Button onClick={() => void codes.refetch()}>
          Retry
        </Button>
      </div>
    );
  const file = prepareFile(adapter, run.content, data.matches, codes.data?.codes ?? {});
  if (file.problems.length > 0)
    return (
      <div className="space-y-3 text-sm">
        <p>Payroll is saved. Fix this before downloading a file.</p>
        <ul className="space-y-2">
          {file.problems.map((problem) => (
            <li key={problem} className="flex items-center gap-3 rounded-lg border p-3">
              <CircleAlert aria-hidden className="h-4 w-4 shrink-0 text-destructive" />
              <span>{problem}</span>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <a href="#provider-codes">Open {provider} setup</a>
          </Button>
          <Button asChild variant="outline">
            <a href="#employee-matches">Match employees</a>
          </Button>
        </div>
      </div>
    );
  const imported = detail.runs.slice(1).filter((r) => r.exports.length > 0);
  const clear = [...new Set(imported.flatMap((r) => clearedAmounts(adapter, r.content, run.content)))];
  async function download() {
    const name = fileName(run.content, run.version, file.extension);
    // Record first: a file never leaves the app without a log entry.
    await payrollCommand("export", { run_id: run.id, provider, file_sha256: await sha256(file.data), file_name: name }, crypto.randomUUID());
    const url = URL.createObjectURL(new Blob([file.data], { type: file.mime }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <div className="space-y-3">
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        <li>Download the file.</li>
        {adapter.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {detail.changed && !detail.submission && (
        <p role="alert" className="text-sm text-destructive">
          Something changed after the hours were saved. Save them again first.
        </p>
      )}
      {last && (
        <p className="text-sm">
          Already downloaded {when(last.created_at)} by {last.created_by ?? "a manager"}. Importing again can replace or repeat what {provider} already has.
        </p>
      )}
      {clear.length > 0 && (
        <div className="rounded-lg border p-3 text-sm">
          <p>If you already imported an earlier version, clear these at {provider} by hand. Blank cells may not remove old amounts.</p>
          <ul className="list-disc pl-5">
            {clear.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      {file.hand.length > 0 && (
        <div className="space-y-2 rounded-lg border p-3 text-sm">
          <h3 className="font-medium">Enter in {provider} by hand</h3>
          <p>These are not in the file.</p>
          <ul className="list-disc space-y-1 pl-5">
            {file.hand.map((item, i) => (
              <li key={i}>
                {item.name}: {item.text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {run.content.rows.length === 0 && <p className="text-sm">No one has hours or extra pay, so the file has only column names. {provider} already has the salaries.</p>}
      <Button variant={last ? "outline" : "default"} disabled={pending || (detail.changed && !detail.submission)} onClick={() => void act(download, "File downloaded and logged.")}>
        {last ? "Download again" : `Download for ${provider}`}
      </Button>
    </div>
  );
}

interface SubmitProps {
  detail: PeriodDetail;
  run: PayrollRun;
  canSubmit: boolean;
  pending: boolean;
  act: Act;
}
function Submitted({ detail, run, canSubmit, pending, act }: SubmitProps) {
  const saved = detail.submission;
  const [gross, setGross] = useState(saved?.provider_gross_cents != null ? (saved.provider_gross_cents / 100).toFixed(2) : "");
  const estimate = run.content.estimated_gross_cents;
  const difference = saved?.provider_gross_cents != null && estimate !== null ? saved.provider_gross_cents - estimate : null;
  return (
    <div className="space-y-3 text-sm">
      <p>
        {estimate === null ? "The app cannot estimate salaries for this period length." : `Estimated gross wages: ${money(estimate)}, before taxes and without reimbursements.`}
      </p>
      {saved && (
        <p>
          Submitted {when(saved.submitted_at)} by {saved.submitted_by ?? "an owner"}.
        </p>
      )}
      {difference !== null && (
        <p role="status" className={difference === 0 ? "" : "font-medium text-destructive"}>
          {difference === 0
            ? "The provider total matches the estimate."
            : `The provider total is ${money(Math.abs(difference))} ${difference > 0 ? "higher" : "lower"} than the estimate. Overtime on bonuses can explain a small difference.`}
        </p>
      )}
      {!canSubmit ? (
        !saved && <p className="text-muted-foreground">An owner marks payroll as submitted.</p>
      ) : !saved && run.exports.length === 0 ? (
        <p className="text-muted-foreground">Download the file first.</p>
      ) : (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              const provider_gross_cents = gross.trim() ? signedCents(gross) : null;
              if (saved) await payrollCommand("gross", { provider_gross_cents, version: saved.version }, run.id);
              else await payrollCommand("submit", { provider_gross_cents }, run.id);
            });
          }}
        >
          <label className="space-y-1">
            <span>Gross wages shown by the provider (optional)</span>
            <Input inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} />
          </label>
          <Button type="submit" disabled={pending}>
            {saved ? "Save provider total" : "Mark submitted"}
          </Button>
        </form>
      )}
    </div>
  );
}

function History({ detail, outside }: { detail: PeriodDetail; outside: boolean }) {
  const old = detail.old_summary;
  if (!detail.runs.length && !old) return <p className="text-sm">No hours have been saved yet.</p>;
  return (
    <ul className="space-y-3 text-sm">
      {detail.runs.map((run) => (
        <li key={run.id} className="space-y-1 rounded-lg border p-3">
          <p className="font-medium">
            Version {run.version}
            {detail.submission?.run_id === run.id && " · Submitted"}
          </p>
          <p className="text-muted-foreground">
            Saved {when(run.created_at)} by {run.created_by ?? "a manager"}. {run.reason}
          </p>
          {outside && run.exports.length === 0 && <p>Not downloaded.</p>}
          {run.exports.map((e) => (
            <p key={e.id}>
              Downloaded for {e.provider} on {when(e.created_at)} by {e.created_by ?? "a manager"}.
            </p>
          ))}
          {run.exports.length > 0 && (
            <details>
              <summary className="flex min-h-11 cursor-pointer items-center underline">Show technical details</summary>
              {run.exports.map((e) => (
                <code key={e.id} className="block break-all text-xs">
                  {e.file_sha256}
                </code>
              ))}
            </details>
          )}
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center underline">Show saved numbers</summary>
            <Review content={run.content} />
          </details>
        </li>
      ))}
      {old && (
        <li className="space-y-1 rounded-lg border p-3">
          <p className="font-medium">Earlier summary (read only)</p>
          <p className="text-muted-foreground">Saved {when(old.generated_at)}, before this screen existed.</p>
          <ul>
            {old.staff
              .map((s) => ({ ...s, lines: old.time.filter((l) => l.staff_id === s.id) }))
              .filter((s) => s.lines.length > 0)
              .map((s) => (
                <li key={s.id}>
                  {s.name}: {s.lines.reduce((n, l) => n + l.regular_hours, 0).toFixed(2)} regular, {s.lines.reduce((n, l) => n + l.overtime_hours, 0).toFixed(2)} overtime
                </li>
              ))}
            {old.leave.map((l, i) => (
              <li key={i}>
                {old.staff.find((s) => s.id === l.staff_id)?.name}: {l.hours} {l.kind === "SICK" ? "sick" : l.kind} hours
              </li>
            ))}
            {old.bonuses.map((b) => (
              <li key={b.id}>
                {old.staff.find((s) => s.id === b.staff_id)?.name}: bonus {money(b.amount_cents)}
              </li>
            ))}
          </ul>
        </li>
      )}
    </ul>
  );
}

interface PeriodStepsProps extends SectionProps {
  act: Act;
}
export function PeriodSteps({ data, pending, act, send }: PeriodStepsProps) {
  // Start on the oldest period that still needs work, then stay there: submitting must not jump to another period.
  // With no outside provider set, the app finishes payroll itself. Those runs are never "submitted", so start on the latest ended period.
  const outside = Boolean(data.provider);
  const [chosen, setChosen] = useState<string | null>(() => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver" }).format(new Date());
    const waiting = data.periods.filter((p) => !p.submitted && p.ends_on < today);
    return (outside ? waiting[waiting.length - 1] : waiting[0])?.id ?? null;
  });
  const period = data.periods.find((p) => p.id === chosen) ?? data.periods[0];
  const query = useQuery({
    queryKey: ["workforce", "payroll-period", data.me, period?.id],
    queryFn: () => readPayrollPeriod(period!.id),
    enabled: Boolean(period),
  });
  if (!period)
    return (
      <section className="space-y-2 rounded-xl border bg-card p-4">
        <p>No pay periods yet.</p>
        <Button asChild variant="outline">
          <Link to="/hub/team/time-off">Create a pay period</Link>
        </Button>
      </section>
    );
  const detail = query.data;
  const run = detail?.runs[0];
  const checks = detail ? (detail.state === "OPEN" ? detail.close_checks : (detail.preview?.checks ?? [])) : [];
  const blockers = checks.filter((c) => c.blocks);
  const notes = checks.filter((c) => !c.blocks);
  // Once submitted, show what was sent rather than today's recalculation.
  const shown = detail?.submission ? run?.content : detail?.preview;
  // With no outside provider, saving the hours hands over to the pay run's own steps: one list of steps, not two.
  const finishing = !outside && !!run && detail?.state === "CLOSED";
  let count = 1;
  const next = () => ++count;
  const picker = (
    <div className="grid gap-3 md:grid-cols-2">
      <label className="space-y-1 text-sm">
        <span>Pay period</span>
        <NativeSelect value={period.id} onChange={(e) => setChosen(e.target.value)}>
          {data.periods.map((p) => (
            <option key={p.id} value={p.id}>
              {periodLabel(p)} · {p.submitted ? "Submitted" : p.run_version ? "Hours saved" : p.state === "OPEN" ? "Open" : "Closed"}
            </option>
          ))}
        </NativeSelect>
      </label>
      <form
        key={`${period.id}-${period.payday_version}`}
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const payday = String(new FormData(event.currentTarget).get("payday"));
          void send("payday", { payday, version: period.payday_version }, period.id, "Payday saved.");
        }}
      >
        <label className="flex-1 space-y-1 text-sm">
          <span>Payday (within 10 days of {shortDay(period.ends_on)})</span>
          <Input name="payday" type="date" required min={period.ends_on} defaultValue={period.payday ?? ""} disabled={period.submitted} />
        </label>
        <Button type="submit" variant="outline" disabled={pending || period.submitted}>
          Save
        </Button>
      </form>
    </div>
  );
  const earlier = detail && (detail.runs.length > 0 || detail.old_summary) && (
    <details className="rounded-xl border bg-card px-4">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm">Saved versions</summary>
      <div className="pb-4">
        <History detail={detail} outside={outside} />
      </div>
    </details>
  );
  return (
    <div className="space-y-4">
      {finishing ? (
        <section id="payday" aria-label="Pay period" className="scroll-mt-20 rounded-xl border bg-card p-4">
          {picker}
        </section>
      ) : (
        <Step number={1} title="Pay period" id="payday">
          {picker}
        </Step>
      )}
      {query.isPending ? (
        <LoadingState label="Loading this pay period…" />
      ) : query.isError && twoStepHelp.needed(errorText(query.error)) ? (
        <TwoStepRequired />
      ) : query.isError ? (
        <LoadErrorState label="This pay period" detail={errorText(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        detail &&
        (finishing ? (
          <>
            {detail.changed && (
              <section aria-label="Save the hours again" className="space-y-3 rounded-xl border border-warning bg-card p-4">
                {blockers.length > 0 && <CheckList checks={blockers} />}
                <Freeze key={period.id} outside={outside} detail={detail} pending={pending} send={send} />
              </section>
            )}
            <FinishRun key={run.id} runId={run.id} />
            {shown && (
              <details className="rounded-xl border bg-card px-4">
                <summary className="flex min-h-11 cursor-pointer items-center text-sm">Hours behind these paychecks</summary>
                <div className="pb-4">
                  <Review content={shown} />
                </div>
              </details>
            )}
            {earlier}
          </>
        ) : (
          <>
            {!detail.submission && (
              <Step number={next()} title={detail.state === "OPEN" ? "Fix problems and close" : "Fix problems"}>
                {blockers.length > 0 ? (
                  <CheckList checks={blockers} />
                ) : (
                  <p className="flex items-center gap-2 text-sm">
                    <CheckCircle2 aria-hidden className="h-4 w-4 text-success" /> Nothing is blocking this step.
                  </p>
                )}
                {notes.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-medium">{outside ? "Check before submitting" : "Check before saving"}</h3>
                    <CheckList checks={notes} />
                  </div>
                )}
                {detail.state === "OPEN" &&
                  (data.can_close ? (
                    <Button disabled={pending || blockers.length > 0} onClick={() => void act(() => workforceCommand("close_period", {}, period.id), "Pay period closed.")}>
                      Close pay period
                    </Button>
                  ) : (
                    <p className="text-sm text-muted-foreground">A time manager closes the pay period.</p>
                  ))}
              </Step>
            )}
            {(shown || detail.state === "CLOSED") && (
              <Step number={next()} title="Check the hours">
                {shown && <Review content={shown} />}
                {detail.state === "CLOSED" && <Freeze key={period.id} outside={outside} detail={detail} pending={pending} send={send} />}
              </Step>
            )}
            {run && outside && (
              <>
                <Step number={next()} title="Download">
                  <Download data={data} detail={detail} run={run} pending={pending} act={act} />
                </Step>
                <Step number={next()} title="Mark submitted">
                  <Submitted key={`${run.id}-${detail.submission?.version ?? 0}`} detail={detail} run={run} canSubmit={data.can_submit} pending={pending} act={act} />
                </Step>
              </>
            )}
            {detail.state === "CLOSED" && earlier}
          </>
        ))
      )}
    </div>
  );
}
