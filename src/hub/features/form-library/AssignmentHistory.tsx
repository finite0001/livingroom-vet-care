import { useQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AuthorizationTermsView, AuthorizationTime } from "@/shared/ProcedureAuthorizationDocument";
import { readTerms, type ApprovedTerms } from "../procedure-authorizations/api";
import type { FormProcedure } from "./model";

interface HistoryProps {
  actor: string;
  procedure: FormProcedure;
}

function useHistory({ actor, procedure }: HistoryProps) {
  return useQuery({
    queryKey: ["procedure-authorization-terms", actor, procedure.id],
    queryFn: () => readTerms(actor, procedure.id),
    enabled: procedure.revision > 0,
  });
}

interface WordingProps { row: ApprovedTerms }

function SavedWording({ row }: WordingProps) {
  return <AuthorizationTermsView terms={{
    consent: row.consent, waiver: row.waiver ?? undefined, liability: row.liability ?? undefined,
  }} />;
}

// The last form may use older wording than the library, especially when a
// procedure was previously inactive. Always compare against its actual record.
export function PreviousForm(props: HistoryProps) {
  const history = useHistory(props);
  const row = history.data?.find(item => item.revision === props.procedure.revision);
  if (history.isLoading) return <p role="status">Loading previous wording…</p>;
  if (!row || history.isError) return <p role="alert" className="text-destructive">
    Couldn’t load this version. Refresh the library before continuing.
  </p>;
  return <SavedWording row={row} />;
}

function Versions(props: HistoryProps) {
  const history = useHistory(props);
  if (history.isLoading) return <p role="status">Loading versions…</p>;
  if (history.isError || !history.data?.length) return <p role="alert" className="text-destructive">
    Couldn’t load the form history. Try again.
  </p>;
  return <div className="min-w-0 space-y-3">
    {history.data.map((row, index) => <details key={row.revision} open={index === 0}
      className="rounded-xl border bg-card p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        Form v{row.revision} · <AuthorizationTime value={row.reviewed_at} />
      </summary>
      <p className="my-3 text-muted-foreground [overflow-wrap:anywhere]">
        Reviewed by {row.reviewer || row.reviewed_by} · {row.review_note}
      </p>
      <SavedWording row={row} />
    </details>)}
  </div>;
}

export function AssignmentHistory(props: HistoryProps) {
  return <Dialog>
    <DialogTrigger asChild>
      <Button variant="ghost" type="button" size="sm" className="min-h-11 shrink-0 px-2"
        aria-label={`View form history for ${props.procedure.name}`}>
        <History aria-hidden="true" /><span className="hidden md:inline">History</span>
      </Button>
    </DialogTrigger>
    <DialogContent className="max-h-[85dvh] w-[94vw] max-w-2xl overflow-y-auto rounded-xl p-4 md:p-6">
      <DialogHeader className="min-w-0 pr-8">
        <DialogTitle className="font-display leading-snug [overflow-wrap:anywhere]">{props.procedure.name}</DialogTitle>
        <DialogDescription>Published forms, newest first. Each version keeps its original wording.</DialogDescription>
      </DialogHeader>
      <Versions {...props} />
    </DialogContent>
  </Dialog>;
}
