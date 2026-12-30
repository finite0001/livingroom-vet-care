import { errorText } from "../errors";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { CheckCircle2, CircleAlert, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { call, FunctionRefusal, ledgerCommand, readFigures, type DueFiling } from "../due/api";
import { niceDate } from "../due/dates";
import { paths } from "../due/links";
import { standing, type Filing } from "../due/reads";
import { Card, ErrorText, Field, SaveForm, Table } from "../due/ui";
import { useSave } from "../due/use-save";
import { makeFile, type MadeFile } from "./api";
import { ExportRequests, useExportRequests } from "./ExportRequests";
import { fromBase64, handToBrowser } from "./download";
import { fileRequest } from "./model";

export function Checks({ checks }: { checks: { ok: boolean; message: string }[] }) {
  return (
    <ul className="space-y-1 text-sm">
      {checks.map((c, i) => (
        <li key={i} className="flex gap-2">
          {c.ok ? <CheckCircle2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-success" /> : <CircleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />}
          <span className="min-w-0"><strong>{c.ok ? "Passed. " : "Failed. "}</strong>{c.message}</span>
        </li>
      ))}
    </ul>
  );
}

/** Only the figures print: everything else on the page is hidden on paper. */
const printStyle = `@media print{body *{visibility:hidden}#filing-print,#filing-print *{visibility:visible}#filing-print{position:absolute;inset:0 auto auto 0;width:100%;border:0}#filing-print [role=region]{overflow:visible}}`;

interface FilesProps {
  request: NonNullable<ReturnType<typeof fileRequest>>;
  onMade: (sha256: string) => void;
}
function Files({ request, onMade }: FilesProps) {
  const [made, setMade] = useState<Omit<MadeFile, "file" | "checks"> | null>(null);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<FunctionRefusal | Error | null>(null);
  const [reason, setReason] = useState("");
  const again = refusal !== null && /made again/i.test(refusal.message);
  /** The server wants a second person's yes before a file with Social Security numbers is made. */
  const [needsApproval, setNeedsApproval] = useState<{ draft: boolean } | null>(null);
  const [why, setWhy] = useState("");
  const [asked, setAsked] = useState(false);
  const ask = useSave();
  const period = "quarter" in request ? `${request.year}-Q${request.quarter}` : String(request.year);
  const requests = useExportRequests(request.kind, period);
  /** One already asked or approved for the same file: nothing more to ask. */
  const open = !!needsApproval && !!requests.data?.some((r) => (r.status === "WAITING" || r.status === "APPROVED") && r.draft === needsApproval.draft);
  async function make(draft: boolean) {
    setPending(true);
    setRefusal(null);
    setMade(null);
    try {
      const { practice: _practice, ...body } = request;
      const answer = await makeFile({ ...body, ...(draft ? { draft: true } : {}), ...(reason.trim() ? { replaceReason: reason.trim() } : {}) });
      const { file, checks: _checks, ...rest } = answer;
      handToBrowser(file.name, file.contentType, fromBase64(file.base64));
      setMade(rest);
      if (!rest.draft) onMade(rest.sha256);
    } catch (e) {
      setRefusal(e as Error);
      if (e instanceof FunctionRefusal && e.code === "EXPORT_NOT_APPROVED") setNeedsApproval({ draft });
    } finally {
      setPending(false);
      void requests.refetch(); // an approval may just have been used
    }
  }
  return (
    <Card>
      <h3 className="font-display text-lg">Upload file</h3>
      <p className="text-sm text-muted-foreground">You upload it on the agency's site yourself. Delete it from this computer afterwards.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={pending} onClick={() => void make(false)}>{pending ? "Making…" : "Download upload file"}</Button>
        {request.practice && (
          <Button type="button" variant="outline" disabled={pending} onClick={() => void make(true)}>Download practice draft</Button>
        )}
      </div>
      {refusal && !asked && <ErrorText message={errorText(refusal)} />}
      {refusal instanceof FunctionRefusal && refusal.problems.length > 0 && (
        <ul className="list-disc pl-5 text-sm">
          {refusal.problems.map((p, i) => <li key={i}>{p.message}</li>)}
        </ul>
      )}
      {refusal instanceof FunctionRefusal && /MISSING/.test(refusal.code) && <Button asChild variant="outline"><Link to={paths.setup}>Open payroll setup</Link></Button>}
      <ExportRequests requests={requests} />
      {asked ? (
        <p role="status" className="text-sm">
          Asked. A second person approves it from their Payroll page. Then download the file here, within a day.
        </p>
      ) : (
        needsApproval && !open && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void ask
                .save((id) =>
                  call("payroll_export_request", {
                    p_id: id,
                    p_kind: request.kind,
                    p_period: period,
                    p_draft: needsApproval.draft,
                    p_reason: why.trim(),
                  }),
                )
                .then((ok) => {
                  if (ok) setAsked(true);
                  return requests.refetch();
                });
            }}
          >
            <Field label="What is the file for? (no numbers)">
              <Input required value={why} onChange={(e) => setWhy(e.target.value)} maxLength={300} />
            </Field>
            {ask.error && <ErrorText message={ask.error} />}
            <Button type="submit" variant="outline" disabled={ask.pending}>
              Ask for approval
            </Button>
          </form>
        )
      )}
      {again && (
        <Field label="Why are you making it again? (no numbers)">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </Field>
      )}
      {made?.draft && (
        <p className="rounded-lg border-2 border-destructive p-3 font-display text-3xl text-destructive">
          DRAFT: do not upload this file.
        </p>
      )}
      {made && !made.draft && (
        <p role="status" className="text-sm">
          Downloaded for {made.people} people.{!made.layoutConfirmed && " The layout is not confirmed yet: check the agency accepts it."}
        </p>
      )}
    </Card>
  );
}

interface ReturnDetailProps {
  year: number;
  filing: DueFiling;
  filings: Filing[];
  today: string;
}
export function ReturnDetail({ year, filing, filings, today }: ReturnDetailProps) {
  const record = useSave();
  const [fileHash, setFileHash] = useState("");
  const query = useQuery({ queryKey: ["workforce", "payroll-filings", "figures", year, filing.key], queryFn: () => readFigures(year, filing.key), retry: false });
  const filed = standing(filings).find((f) => f.form === filing.recordAs.form && f.period_start === filing.periodStart && f.period_end === filing.periodEnd);
  const files = fileRequest(filing.task);
  if (query.isPending) return <LoadingState label="Loading the figures…" />;
  if (!query.data) {
    const setup = query.error instanceof FunctionRefusal && /MISSING/.test(query.error.code);
    if (!setup) return <LoadErrorState label="The figures" detail={errorText(query.error)} onRetry={() => void query.refetch()} />;
    return (
      <Card>
        <p className="text-sm">{errorText(query.error)}</p>
        <Button asChild variant="outline"><Link to={paths.setup}>Open payroll setup</Link></Button>
      </Card>
    );
  }
  const figures = query.data;
  const problems = figures.checks.filter((c) => !c.ok);
  return (
    <div className="min-w-0 space-y-4">
      <style>{printStyle}</style>
      {problems.length > 0 && (
        <section role="alert" aria-label="Fix before filing" className="space-y-2 rounded-xl border border-destructive bg-card p-4">
          <h3 className="font-display text-lg">Fix before filing</h3>
          <Checks checks={problems} />
        </section>
      )}
      <section id="filing-print" className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
        <h2 className="font-display text-xl">{figures.title}</h2>
        <p className="text-sm text-muted-foreground">Send to {filing.sendTo} by {niceDate(filing.dueDate)}. {filing.task.where}</p>
        <dl className="max-w-xl text-sm">
          {figures.lines.map(([name, value]) => (
            <div key={name} className="flex justify-between gap-4 border-b py-1">
              <dt className="min-w-0">{name}</dt>
              <dd className="shrink-0 font-medium tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {figures.tables.map((t) => (
          <div key={t.title} className="min-w-0 space-y-1">
            <h3 className="font-display text-lg">{t.title}</h3>
            <Table label={t.title} headers={t.headers} rows={t.rows} />
          </div>
        ))}
        <p className="hidden pt-8 text-sm print:block">Signature ______________________ Date ____________</p>
      </section>
      <Card>
        <h3 className="font-display text-lg">Checks</h3>
        {figures.checks.length > 0 ? <Checks checks={figures.checks} /> : <p className="text-sm">No checks for this return.</p>}
        {figures.notes.length > 0 && (
          <ul className="list-disc pl-5 text-sm text-muted-foreground">
            {figures.notes.map((n, i) => <li key={i}>{n}</li>)}
          </ul>
        )}
        <Button type="button" variant="outline" onClick={() => window.print()}><Printer aria-hidden /> Print</Button>
      </Card>
      {files && <Files request={files} onMade={setFileHash} />}
      <Card>
        <h3 className="font-display text-lg">After you file</h3>
        {filed ? (
          <p className="text-sm">{filed.final_return && <strong>Final return. </strong>}Filed {niceDate(filed.filed_on)}. Confirmation {filed.confirmation}. {filed.hash_of === "FILE" ? "Fingerprint kept of the uploaded file. " : filed.hash_of === "FIGURES" ? "Fingerprint kept of the figures. " : ""}<Button asChild variant="outline"><Link to={paths.due}>See history</Link></Button></p>
        ) : (
          <SaveForm
            state={record}
            button="Record as filed"
            onSave={(values, id) =>
              ledgerCommand(
                "filing",
                {
                  ...filing.recordAs,
                  period_start: filing.periodStart,
                  period_end: filing.periodEnd,
                  filed_on: String(values.get("filed_on")),
                  confirmation: String(values.get("confirmation")).trim(),
                  ...(values.get("final_return") ? { final_return: true } : {}),
                  // The hash of the file that was made, or else the figures shown here, which the database keeps and fingerprints.
                  ...(fileHash ? { file_sha256: fileHash } : { figures: { title: figures.title, lines: figures.lines, tables: figures.tables } }),
                },
                id,
              )
            }
          >
            <Field label="Date filed"><Input name="filed_on" type="date" required max={today} defaultValue={today} /></Field>
            <Field label="Confirmation number"><Input name="confirmation" required maxLength={100} /></Field>
            {filing.periodEnd > today && (
              <div className="basis-full space-y-1 rounded-lg border border-warning p-3 text-sm">
                <p>This return covers pay through {niceDate(filing.periodEnd)}, which has not ended. It cannot be recorded as filed before then, unless it is your final return.</p>
                <label className="flex min-h-11 items-center gap-3">
                  <input type="checkbox" name="final_return" className="h-5 w-5 shrink-0 accent-[hsl(var(--primary))]" />
                  This is our final return because the business has stopped paying wages
                </label>
              </div>
            )}
          </SaveForm>
        )}
      </Card>
    </div>
  );
}
