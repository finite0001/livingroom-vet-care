import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { AuthorizationTime } from "@/shared/ProcedureAuthorizationDocument";
import { historyKey, readSectionHistory } from "./api";
import type { ApprovedSection, FormProcedure } from "./model";

interface ApprovedProps { version: ApprovedSection }

export function ApprovedWording({ version }: ApprovedProps) {
  return <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
    <p className="whitespace-pre-wrap leading-relaxed">{version.body}</p>
    <div className="space-y-1 border-t pt-3 text-xs leading-relaxed text-muted-foreground">
      <p>Reviewed by {version.reviewer || version.reviewed_by} on <AuthorizationTime value={version.reviewed_at} /></p>
      <p><span className="font-semibold">Review note</span> · {version.review_note}</p>
    </div>
  </div>;
}

interface HistoryProps { actor: string; id: string; version: number }

export function SectionHistory({ actor, id, version }: HistoryProps) {
  const [open, setOpen] = useState(false);
  const rows = useQuery({
    queryKey: historyKey(actor, id),
    queryFn: () => readSectionHistory(actor, id),
    enabled: open,
  });
  const outdated = rows.data && rows.data[0]?.version !== version;
  return <details className="rounded-xl border bg-card px-4 py-3 text-sm" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">Published history</summary>
    {open && <div className="mt-3 space-y-3">
      {rows.isPending && <p role="status">Loading previous versions…</p>}
      {(rows.isError || outdated) ? <div role="alert">
        <p>Couldn’t verify the latest history. Refresh before comparing versions.</p>
        <Button type="button" variant="link" onClick={() => void rows.refetch()}>Try again</Button>
      </div> : rows.data?.map(row =>
        <details key={row.version} className="min-w-0 rounded-lg border p-3 [overflow-wrap:anywhere]">
          <summary className="cursor-pointer">Version {row.version} · {row.title}</summary>
          <div className="mt-3"><ApprovedWording version={row} /></div>
        </details>
      )}
    </div>}
  </details>;
}

interface UsageProps { rows: FormProcedure[]; inactive?: boolean }

export function SectionUsage({ rows, inactive }: UsageProps) {
  if (!rows.length) return null;
  return <details className="min-w-0 text-sm">
    <summary className="cursor-pointer font-medium">
      {inactive ? "Excluded until offered and reviewed" : "Linked procedures"} ({rows.length})
    </summary>
    <ul className="mt-2 max-h-60 divide-y overflow-y-auto text-muted-foreground">
      {rows.map(p => <li className="py-2 [overflow-wrap:anywhere]" key={p.id}>{p.name}
        {p.species !== "both" && <span> ({p.species})</span>}
        {p.provided && p.procedure_version !== p.version && <span> · Needs review</span>}
      </li>)}
    </ul>
  </details>;
}
