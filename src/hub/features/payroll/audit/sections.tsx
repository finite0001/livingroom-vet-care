import { errorText } from "../errors";
import { useState, type ReactNode } from "react";
import { plain } from "../words";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { runKindName } from "../books/model";
import { readPayments } from "../books/api";
import { niceDate, niceMoment } from "../due/dates";
import { agencyName } from "../due/model";
import { Card, ErrorText, Field, Table } from "../due/ui";
import { Failed } from "./Failed";
import { money } from "../model";
import { readEmployerAccounts, type Source } from "./api";
import { chainSentence, quarterPack, runPack, type Approval, type LogFilters, type Pack, type YearBooks } from "./model";

const none = <p className="text-sm">Nothing recorded for this year.</p>;

export function Records({ books, section }: { books: YearBooks; section: "runs" | "stubs" | "owed" | "paid" | "filed" }) {
  const tables = {
    runs: {
      headers: ["Payday", "Kind", "Version", "State"],
      rows: books.runs.map((r) => [niceDate(r.payday), runKindName(r.kind), r.version, r.superseded ? "Replaced" : r.approved ? "Approved" : "Not approved"]),
    },
    stubs: {
      headers: ["Payday", "Name", "Gross", "Take-home", "SSN", "Bank"],
      rows: books.stubs.map((s) => [
        niceDate(s.payday), `${s.name ?? "Unnamed"}${s.superseded ? " (replaced)" : ""}`, money(s.content.grossCents), money(s.content.netCents),
        s.ssn_last_four ? `ends ${s.ssn_last_four}` : "—", s.bank_last_four ? `ends ${s.bank_last_four}` : "—",
      ]),
    },
    owed: {
      headers: ["Payday", "Agency", "Amount", "State"],
      rows: books.liabilities.map((l) => [niceDate(l.payday), agencyName(l.agency), money(l.cents), l.superseded ? "Replaced" : "Stands"]),
    },
    paid: {
      headers: ["Paid", "Agency", "Amount", "Confirmation", "Recorded by"],
      rows: books.deposits.map((d) => [niceDate(d.paid_on), agencyName(d.agency), money(d.amount_cents), d.confirmation, `${d.recorded_by ?? "—"}${d.reversed || d.reverses_id ? " (removed)" : ""}`]),
    },
    filed: {
      headers: ["Filed", "Form", "Period", "Confirmation", "Recorded by", "Recorded from"],
      rows: books.filings.map((f) => [niceDate(f.filed_on), f.form, `${niceDate(f.period_start)} to ${niceDate(f.period_end)}`, f.confirmation, `${f.recorded_by ?? "—"}${f.reversed || f.reverses_id ? " (removed)" : ""}`, f.hash_of === "FILE" ? "Uploaded file" : f.hash_of === "FIGURES" ? "Figures" : "—"]),
    },
  };
  const table = tables[section];
  return <Card>{table.rows.length === 0 ? none : <Table label="Records" headers={table.headers} rows={table.rows} />}</Card>;
}

export function Approvals({ approvals }: { approvals: Approval[] }) {
  return (
    <Card>
      {approvals.length === 0 ? (
        none
      ) : (
        <Table
          label="Approvals"
          headers={["Payday", "Kind", "Prepared by", "Approved by", "Approved", "Undone"]}
          rows={approvals.map((a) => [
            niceDate(a.payday), runKindName(a.kind), a.frozen_by ?? "—", a.approved_by ?? "—", niceMoment(a.approved_at),
            a.reversal ? `${niceMoment(a.reversal.recorded_at)} by ${a.reversal.recorded_by ?? "—"}: ${a.reversal.reason}` : "",
          ])}
        />
      )}
    </Card>
  );
}

/** Hashes are for the accountant who wants to prove a file is unchanged; everyone else never needs them. */
function Technical({ show, onChange }: { show: boolean; onChange: (show: boolean) => void }) {
  return (
    <Button type="button" variant="ghost" aria-pressed={show} onClick={() => onChange(!show)}>
      {show ? "Hide technical details" : "Show technical details"}
    </Button>
  );
}

function PackList({ pack, record }: { pack: Pack | null; record: (key: string) => ReactNode }) {
  const [open, setOpen] = useState("");
  const [technical, setTechnical] = useState(false);
  if (!pack) return <p className="text-sm">No paychecks, so there is nothing to index.</p>;
  return (
    <div className="space-y-2 text-sm">
      <p className="font-medium">{pack.complete ? "Everything listed is there." : "Something is still missing."}</p>
      <ul className="space-y-1">
        {pack.items.map((i) => (
          <li key={i.key} className="min-w-0 space-y-2 border-b pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0">
                <span className="font-medium">{i.present ? "Present" : i.required ? "Missing" : "Not kept"}:</span> {plain(i.title)}
              </span>
              {i.present && (
                <Button type="button" variant="outline" aria-expanded={open === i.key} aria-label={`${open === i.key ? "Close" : "Open"} ${plain(i.title)}`} onClick={() => setOpen(open === i.key ? "" : i.key)}>
                  {open === i.key ? "Close" : "Open"}
                </Button>
              )}
            </div>
            {technical && i.contentHash && <span className="block break-all text-xs text-muted-foreground">Fingerprint {i.contentHash}</span>}
            {open === i.key && record(i.key)}
          </li>
        ))}
      </ul>
      <Technical show={technical} onChange={setTechnical} />
    </div>
  );
}

/** Only the records one pay run or quarter is made of. */
function scoped(books: YearBooks, year: number, chosen: string): YearBooks {
  const quarter = chosen.startsWith("Q") ? Number(chosen.slice(1)) : null;
  const inside = (day: string) => quarter !== null && day.startsWith(String(year)) && Math.ceil(Number(day.slice(5, 7)) / 3) === quarter;
  const run = (id: string | null | undefined, day: string) => (quarter === null ? id === chosen : inside(day));
  return {
    ...books,
    runs: books.runs.filter((r) => run(r.id, r.payday)),
    stubs: books.stubs.filter((s) => run(s.run_id, s.payday)),
    liabilities: books.liabilities.filter((l) => run(l.run_id, l.payday)),
    deposits: books.deposits.filter((d) => (quarter === null ? !!d.run_ids?.includes(chosen) : inside(d.period_end))),
    filings: books.filings.filter((f) => quarter === null || inside(f.period_end)),
  };
}

const fileKinds: Record<string, string> = { BANK_FILE: "Direct deposit file", CHECKS: "Checks", AGENCY_INSTRUCTIONS: "Tax office instructions" };
const fileStates: Record<string, string> = { MADE: "Made, not marked sent", SENT: "Sent", REPLACED: "Replaced", VOIDED: "Cancelled" };
const print = (hash: string | null | undefined) => (hash ? <span key="h" className="block max-w-[12rem] break-all text-xs text-muted-foreground">{hash}</span> : "—");

export function PaymentFiles({ year, books, source }: { year: number; books: YearBooks; source: Source }) {
  const [technical, setTechnical] = useState(false);
  const files = useQuery({ queryKey: ["workforce", "payroll-accountant", "files", year, source.manager], queryFn: () => source.files(year, books) });
  if (files.isPending) return <LoadingState compact label="Loading payment files…" />;
  if (files.isError) return <Failed label="Payment files" error={files.error} onRetry={() => void files.refetch()} />;
  return (
    <Card>
      {files.data.length === 0 ? (
        none
      ) : (
        <Table
          label="Payment files"
          headers={["Made", "For", "What", "State", ...(technical ? ["Fingerprint"] : [])]}
          rows={files.data.map((f) => [
            `${niceMoment(f.made_at)} by ${f.made_by ?? "—"}`,
            f.payday ? `Payday ${niceDate(f.payday)}` : (f.period ?? "—"),
            fileKinds[f.kind] ?? f.kind,
            [fileStates[f.status ?? ""] ?? f.status ?? "—", f.sent_on && `${niceDate(f.sent_on)} by ${f.sent_by ?? "—"}`, f.void_reason ?? f.replace_reason].filter(Boolean).join(". "),
            ...(technical ? [print(f.sha256)] : []),
          ])}
        />
      )}
      {files.data.length > 0 && <Technical show={technical} onChange={setTechnical} />}
    </Card>
  );
}

export function Postings({ year, source }: { year: number; source: Source }) {
  const [technical, setTechnical] = useState(false);
  const postings = useQuery({ queryKey: ["workforce", "payroll-accountant", "postings", year, source.manager], queryFn: () => source.postings(year) });
  if (postings.isPending) return <LoadingState compact label="Loading what was posted…" />;
  if (postings.isError) return <Failed label="Accounting posts" error={postings.error} onRetry={() => void postings.refetch()} />;
  return (
    <Card>
      {postings.data.length === 0 ? (
        none
      ) : (
        <Table
          label="Accounting posts"
          headers={["Posted", "Entry for", "Version", ...(technical ? ["Fingerprint"] : [])]}
          rows={postings.data.map((p) => [
            `${niceMoment(p.posted_at)} by ${p.posted_by ?? "—"}`,
            p.payday ? `Payday ${niceDate(p.payday)}` : p.agency ? `${p.agency.replace(/_/g, " ")} payment, period ending ${niceDate(p.period_end!)}` : "—",
            `${p.version} (accounts version ${p.mapping_version})`,
            ...(technical ? [print(p.entry_sha256)] : []),
          ])}
        />
      )}
      {postings.data.length > 0 && <Technical show={technical} onChange={setTechnical} />}
    </Card>
  );
}

interface EvidenceProps {
  books: YearBooks;
  approvals: Approval[];
  year: number;
  source: Source;
}
export function Evidence({ books, approvals, year, source }: EvidenceProps) {
  const [chosen, setChosen] = useState("");
  const pack = useQuery({
    queryKey: ["workforce", "payroll-accountant", "pack", year, chosen, source.manager],
    enabled: chosen !== "",
    queryFn: async () => {
      if (chosen.startsWith("Q")) return quarterPack(books, approvals, year, Number(chosen.slice(1)));
      if (!source.manager) return runPack(books, approvals, chosen, undefined);
      const file = (await readPayments(chosen)).filter((f) => !f.replaced && f.status !== "VOIDED")[0];
      const batch = file
        ? { batchId: file.id, fileHash: file.sha256, count: file.items.length, totalCents: file.items.reduce((t, i) => t + i.amount_cents, 0) }
        : null;
      return runPack(books, approvals, chosen, batch);
    },
  });
  function record(key: string) {
    const part = scoped(books, year, chosen);
    if (key === "approvals") return <Approvals approvals={approvals.filter((a) => part.runs.some((r) => r.id === a.run_id))} />;
    if (key === "payment_batch") return <PaymentFiles year={year} books={books} source={source} />;
    if (key.startsWith("journal")) return <Postings year={year} source={source} />;
    const section =
      key === "runs" ? "runs" : key === "tax_liability" ? "owed" : key === "deposit_confirmations" ? "paid" : key.startsWith("return:") || key === "wage_tie_out" ? "filed" : "stubs";
    return <Records books={part} section={section} />;
  }
  return (
    <Card>
      <Field label="Evidence for">
        <NativeSelect value={chosen} onChange={(e) => setChosen(e.target.value)}>
          <option value="">Choose a pay run or quarter…</option>
          {[1, 2, 3, 4].map((q) => <option key={q} value={`Q${q}`}>Quarter {q}, {year}</option>)}
          {books.runs.map((r) => <option key={r.id} value={r.id}>{runKindName(r.kind)}, {niceDate(r.payday)}</option>)}
        </NativeSelect>
      </Field>
      <p className="text-sm text-muted-foreground">
        Accounting files{source.manager ? " are under Books" : " are not part of this view"}. Wages are checked across forms under Filings.
      </p>
      {chosen && (pack.isPending ? <LoadingState compact label="Building the index…" /> : pack.isError ? <ErrorText message={errorText(pack.error)} /> : <PackList key={chosen} pack={pack.data} record={record} />)}
    </Card>
  );
}

export function ChangeLog({ source }: { source: Source }) {
  const [filters, setFilters] = useState<LogFilters>({ action: "", from: "", until: "" });
  const verify = useQuery({ queryKey: ["workforce", "payroll-accountant", "verify", source.manager], queryFn: source.verify });
  const log = useInfiniteQuery({
    queryKey: ["workforce", "payroll-accountant", "log", source.manager, filters],
    queryFn: ({ pageParam }) => source.log(filters, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.next_before,
  });
  const rows = log.data?.pages.flatMap((p) => p.rows) ?? [];
  return (
    <Card>
      {verify.isPending ? (
        <LoadingState compact label="Checking the change log…" />
      ) : verify.isError ? (
        <ErrorText message={errorText(verify.error)} />
      ) : (
        <p role="status" className={`font-medium ${verify.data.ok ? "text-success" : "text-destructive"}`}>{chainSentence(verify.data)}</p>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Show">
          <NativeSelect value={filters.action} onChange={(e) => setFilters({ ...filters, action: e.target.value })}>
            <option value="">Everything</option>
            <option value="inhouse:">Payroll and taxes</option>
            <option value="payroll:">Payroll periods</option>
            <option value="break:">Breaks</option>
            <option value="pto:">Time off</option>
            <option value="sick:">Sick leave</option>
          </NativeSelect>
        </Field>
        <Field label="From"><Input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></Field>
        <Field label="Until"><Input type="date" value={filters.until} onChange={(e) => setFilters({ ...filters, until: e.target.value })} /></Field>
      </div>
      {log.isPending ? (
        <LoadingState compact label="Loading the change log…" />
      ) : log.isError ? (
        <Failed label="The change log" error={log.error} onRetry={() => void log.refetch()} />
      ) : rows.length === 0 ? (
        <p className="text-sm">No entries match.</p>
      ) : (
        <>
          <Table
            label="Change log"
            headers={["Entry", "When", "Who", "What", "Details"]}
            rows={rows.map((r) => [
              r.seq, niceMoment(r.created_at), r.actor_name ?? "System", r.action.replace(/[:_]/g, " "),
              <details key="d">
                <summary className="cursor-pointer">Show</summary>
                <pre className="max-w-xs whitespace-pre-wrap break-all text-xs">{JSON.stringify(r.details, null, 1)}</pre>
              </details>,
            ])}
          />
          {log.hasNextPage && (
            <Button type="button" variant="outline" disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>Show older</Button>
          )}
        </>
      )}
    </Card>
  );
}

/** Only for an accountant whose access includes them. Asked for by hand, never cached. */
export function EmployerAccounts() {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof readEmployerAccounts>> | null>(null);
  const [error, setError] = useState("");
  return (
    <Card>
      <h2 className="font-display text-lg">Employer account numbers</h2>
      {rows ? (
        <Table
          label="Employer account numbers"
          headers={["From", "EIN", "Withholding", "Unemployment", "Family leave"]}
          rows={rows.map((r) => [niceDate(r.effective_from), r.ein ?? "—", r.co_withholding_account ?? "—", r.co_ui_account ?? "—", r.co_famli_account ?? "—"])}
        />
      ) : (
        <Button type="button" variant="outline" onClick={() => void readEmployerAccounts().then(setRows).catch((e: unknown) => setError(errorText(e)))}>Show account numbers</Button>
      )}
      {error && <ErrorText message={error} />}
    </Card>
  );
}
