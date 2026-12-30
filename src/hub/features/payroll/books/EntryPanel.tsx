import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { errorText, unreadable } from "../errors";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { useAuth } from "@/hub/contexts/auth-context";
import { FunctionRefusal } from "../due/api";
import { niceMoment } from "../due/dates";
import { paths } from "../due/links";
import { ErrorText, Table } from "../due/ui";
import { useSave } from "../due/use-save";
import { handToBrowser } from "../filings/download";
import { money } from "../model";
import { markPosted, readEntry, readPosted } from "./api";
import { balanced, needsAccounts } from "./model";

type Source = { runId: string } | { depositId: string };

export function EntryPanel({ source }: { source: Source }) {
  const user = useAuth().session?.user.id;
  const id = "runId" in source ? source.runId : source.depositId;
  const entry = useQuery({ queryKey: ["workforce", "payroll-books", user, "entry", id], queryFn: () => readEntry(source), retry: false });
  const posted = useQuery({ queryKey: ["workforce", "payroll-books", user, "posted", id], queryFn: () => readPosted(source) });
  const state = useSave();
  const [downloaded, setDownloaded] = useState(false);
  const [details, setDetails] = useState(false);
  if (entry.isPending) return <LoadingState compact label="Preparing the accounting file…" />;
  if (entry.isError) {
    return (
      <div className="space-y-2">
        {unreadable(entry.error) ? (
          <LoadErrorState compact label="The accounting file" detail={errorText(entry.error)} onRetry={() => void entry.refetch()} />
        ) : (
          <ErrorText message={errorText(entry.error)} />
        )}
        {entry.error instanceof FunctionRefusal && needsAccounts(entry.error.code) && (
          <Button asChild variant="outline">
            <Link to={paths.setup}>Choose the accounts in payroll setup</Link>
          </Button>
        )}
      </div>
    );
  }
  const e = entry.data;
  const last = posted.data?.[0];
  return (
    <div className="min-w-0 space-y-3 border-t pt-3 text-sm">
      <p>
        {e.docNumber}: <strong>{balanced(e) ? "Balanced" : "Not balanced"}</strong>
      </p>
      {e.notes?.map((note) => (
        <p key={note} className="rounded-lg border border-warning/50 p-2">
          {note}
        </p>
      ))}
      <Button type="button" variant="ghost" aria-expanded={details} onClick={() => setDetails(!details)}>
        {details ? "Hide details" : "Show details"}
      </Button>
      {details && (
        <>
          <p>
            Debits {money(e.debitCents)}, credits {money(e.creditCents)}.
          </p>
      <Table
        label="Accounting file lines"
        headers={["Account", "Debit", "Credit"]}
        rows={e.lines.map((l) => [
          <span key="a">{l.account}<span className="block text-muted-foreground">{l.description}</span></span>,
          l.debitCents ? money(l.debitCents) : "",
          l.creditCents ? money(l.creditCents) : "",
        ])}
      />
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {e.files.map((f) => (
          <Button
            key={f.name}
            type="button"
            variant="outline"
            onClick={() => {
              handToBrowser(f.name, f.contentType, f.text);
              setDownloaded(true);
            }}
          >
            {f.name.endsWith("-quickbooks.csv") ? "Download QuickBooks file" : "Download ledger file"}
          </Button>
        ))}
      </div>
      {last && (
        <p role="status">
          Posted {niceMoment(last.posted_at)} by {last.posted_by ?? "a manager"}.
          {e.version > 2 && ` Posted ${e.version - 1} times.`}
        </p>
      )}
      {(!last || downloaded) && balanced(e) && (
        <Button type="button" disabled={state.pending} onClick={() => void state.save((requestId) => markPosted(requestId, source, e))}>
          {last ? "Mark as posted again" : "Mark as posted"}
        </Button>
      )}
      {state.error && <ErrorText message={state.error} />}
    </div>
  );
}
