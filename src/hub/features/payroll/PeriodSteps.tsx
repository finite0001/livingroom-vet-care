import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
            {link &&
              (link.to.startsWith("#") ? (
                <a href={link.to} className="inline-flex min-h-11 items-center underline">
                  {link.label}
                </a>
              ) : (
                <Link to={link.to} className="inline-flex min-h-11 items-center underline">
                  {link.label}
                </Link>
              ))}
          </li>
        );
      })}
    </ul>
  );
}

interface FreezeProps {
  detail: PeriodDetail;
  pending: boolean;
  send: Send;
}
function Freeze({ detail, pending, send }: FreezeProps) {
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState("");
  const latest = detail.runs[0];
  const blocked = detail.preview?.checks.some((c) => c.blocks) ?? true;
  if (detail.submission) return <p className="text-sm">Version {latest?.version} was submitted. Use an adjustment for any later fix.</p>;
  if (latest && !detail.changed)
    return (
      <p className="flex items-center gap-2 text-sm">
        <CheckCircle2 aria-hidden className="h-4 w-4 text-success" /> Version {latest.version} is frozen and up to date.
      </p>
    );
  return (
    <form
      className="space-y-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (await send("freeze", { period_id: detail.id, version: latest?.version ?? 0, reason }, requestId, "Payroll frozen.")) {
          setRequestId(crypto.randomUUID());
          setReason("");
        }
      }}
    >
      <p className="text-sm text-muted-foreground">
        {latest
          ? `Something changed after version ${latest.version}. Freeze a new version before downloading.`
          : "Freezing saves these numbers so later edits cannot change them."}
      </p>
      {latest && (
        <label className="block space-y-1 text-sm">
          <span>What changed?</span>
          <Input required maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} className="h-11" />
        </label>
      )}
      <Button type="submit" className="min-h-11" disabled={pending || blocked}>
        {latest ? `Freeze version ${latest.version + 1}` : "Freeze payroll"}
      </Button>
      {blocked && <p className="text-sm text-muted-foreground">Fix the problems in step 2 first.</p>}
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
          {provider} setup could not load. {codes.error.message}
        </p>
        <Button className="min-h-11" onClick={() => void codes.refetch()}>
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
        <div className="flex flex-wrap gap-x-4">
          <a href="#provider-codes" className="inline-flex min-h-11 items-center underline">
            Open {provider} setup
          </a>
          <a href="#employee-matches" className="inline-flex min-h-11 items-center underline">
            Match employees
          </a>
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
          Something changed after this version was frozen. Freeze a new version first.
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
      <Button className="min-h-11" variant={last ? "outline" : "default"} disabled={pending || (detail.changed && !detail.submission)} onClick={() => void act(download, "File downloaded and logged.")}>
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
            <Input inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} className="h-11" />
          </label>
          <Button type="submit" className="min-h-11" disabled={pending}>
            {saved ? "Save provider total" : "Mark submitted"}
          </Button>
        </form>
      )}
    </div>
  );
}

function History({ detail }: { detail: PeriodDetail }) {
  const old = detail.old_summary;
  if (!detail.runs.length && !old) return <p className="text-sm">Nothing has been frozen yet.</p>;
  return (
    <ul className="space-y-3 text-sm">
      {detail.runs.map((run) => (
        <li key={run.id} className="space-y-1 rounded-lg border p-3">
          <p className="font-medium">
            Version {run.version}
            {detail.submission?.run_id === run.id && " · Submitted"}
          </p>
          <p className="text-muted-foreground">
            Frozen {when(run.created_at)} by {run.created_by ?? "a manager"}. {run.reason}
          </p>
          {run.exports.length === 0 && <p>Not downloaded.</p>}
          {run.exports.map((e) => (
            <p key={e.id}>
              Downloaded for {e.provider} on {when(e.created_at)} by {e.created_by ?? "a manager"}. File fingerprint <code className="break-all text-xs">{e.file_sha256}</code>
            </p>
          ))}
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
  const [chosen, setChosen] = useState<string | null>(() => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver" }).format(new Date());
    const waiting = data.periods.filter((p) => !p.submitted && p.ends_on < today);
    return waiting[waiting.length - 1]?.id ?? null;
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
        <Link to="/hub/team/time-off" className="inline-flex min-h-11 items-center underline">
          Create a pay period
        </Link>
      </section>
    );
  const detail = query.data;
  const run = detail?.runs[0];
  const checks = detail ? (detail.state === "OPEN" ? detail.close_checks : (detail.preview?.checks ?? [])) : [];
  const blockers = checks.filter((c) => c.blocks);
  const notes = checks.filter((c) => !c.blocks);
  // Once submitted, show what was sent rather than today's recalculation.
  const shown = detail?.submission ? run?.content : detail?.preview;
  return (
    <div className="space-y-4">
      <Step number={1} title="Pay period" id="payday">
        <div className="grid gap-3 md:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span>Pay period</span>
            <select value={period.id} onChange={(e) => setChosen(e.target.value)} className="h-11 w-full rounded-md border bg-background px-3">
              {data.periods.map((p) => (
                <option key={p.id} value={p.id}>
                  {periodLabel(p)} · {p.submitted ? "Submitted" : p.run_version ? `Frozen v${p.run_version}` : p.state === "OPEN" ? "Open" : "Closed"}
                </option>
              ))}
            </select>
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
              <Input name="payday" type="date" required min={period.ends_on} defaultValue={period.payday ?? ""} disabled={period.submitted} className="h-11" />
            </label>
            <Button type="submit" variant="outline" className="min-h-11" disabled={pending || period.submitted}>
              Save
            </Button>
          </form>
        </div>
      </Step>
      {query.isPending ? (
        <p role="status">Loading this pay period…</p>
      ) : query.isError ? (
        <div role="alert" className="space-y-2">
          <p>This pay period could not load. {query.error.message}</p>
          <Button className="min-h-11" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        detail && (
          <>
            {!detail.submission && (
              <Step number={2} title={detail.state === "OPEN" ? "Fix problems and close" : "Fix problems"}>
                {blockers.length > 0 ? (
                  <CheckList checks={blockers} />
                ) : (
                  <p className="flex items-center gap-2 text-sm">
                    <CheckCircle2 aria-hidden className="h-4 w-4 text-success" /> Nothing is blocking this step.
                  </p>
                )}
                {notes.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-medium">Check before submitting</h3>
                    <CheckList checks={notes} />
                  </div>
                )}
                {detail.state === "OPEN" &&
                  (data.can_close ? (
                    <Button className="min-h-11" disabled={pending || blockers.length > 0} onClick={() => void act(() => workforceCommand("close_period", {}, period.id), "Pay period closed.")}>
                      Close pay period
                    </Button>
                  ) : (
                    <p className="text-sm text-muted-foreground">A time manager closes the pay period.</p>
                  ))}
              </Step>
            )}
            {shown && (
              <Step number={3} title="Review each person">
                <Review content={shown} />
              </Step>
            )}
            {detail.state === "CLOSED" && (
              <Step number={4} title="Freeze">
                <Freeze key={period.id} detail={detail} pending={pending} send={send} />
              </Step>
            )}
            {run && (
              <>
                <Step number={5} title="Download">
                  <Download data={data} detail={detail} run={run} pending={pending} act={act} />
                </Step>
                <Step number={6} title="Mark submitted">
                  <Submitted key={`${run.id}-${detail.submission?.version ?? 0}`} detail={detail} run={run} canSubmit={data.can_submit} pending={pending} act={act} />
                </Step>
              </>
            )}
            {detail.state === "CLOSED" && (
              <Step number={7} title="History">
                <History detail={detail} />
              </Step>
            )}
          </>
        )
      )}
    </div>
  );
}
