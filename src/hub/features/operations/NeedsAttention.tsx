import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import * as api from "./OperationsApi";
import { backgroundItems, messageItems, otherItems, switchedOffNames, type AttentionItem, type AttentionSection } from "./attention";
import { useMessageProblems } from "@/hub/features/message-problems/use-message-problems";
import { displayTime } from "./OperationsState";

interface NeedsAttentionProps {
  actor: string;
  /** A payment retry this person started that was never confirmed. */
  unconfirmedPaymentRetry: boolean;
  onOpen: (target: AttentionSection) => void;
}

/** The first thing on Operations: what somebody should look at, in plain words. */
export function NeedsAttention({ actor, unconfirmedPaymentRetry, onOpen }: NeedsAttentionProps) {
  const messages = useMessageProblems(actor);
  const counts = useQuery({
    queryKey: ["operations-attention", actor, "counts"],
    queryFn: () => Promise.all([api.overview(), api.neverQueuedReminders()]),
    retry: 1,
  });
  const jobs = useQuery({
    queryKey: ["operations-attention", actor, "jobs"],
    queryFn: api.schedulerJobs,
    retry: 1,
  });
  // A failed check never leaves an older answer on screen as if it were current.
  const items: AttentionItem[] = [
    ...(unconfirmedPaymentRetry
      ? [{ text: "A payment retry you started was not confirmed", action: "Finish it", target: { section: "payments" as const } }]
      : []),
    ...(messages.isSuccess ? messageItems(messages.data) : []),
    ...(counts.isSuccess ? otherItems(...counts.data) : []),
    ...(jobs.isSuccess ? backgroundItems(jobs.data.items) : []),
  ];
  const off = jobs.isSuccess ? switchedOffNames(jobs.data.items) : [];
  const unchecked = [
    ...(messages.isError ? ["Messages"] : []),
    ...(counts.isError ? ["Incoming messages, payments and reminders"] : []),
    ...(jobs.isError ? ["Background jobs"] : []),
  ];
  return (
    <section aria-label="Needs attention" className="space-y-3 rounded-xl border bg-card p-4">
      <h2 className="font-display text-xl">Needs attention</h2>
      {items.length > 0 && (
        <ul className="divide-y">
          {items.map(({ text, action, target }) => (
            <li key={text} className="flex flex-wrap items-center justify-between gap-x-4 py-1">
              <span>{text}</span>
              {"to" in target ? (
                <Link className="inline-flex min-h-11 items-center text-primary underline" to={target.to}>
                  {action}
                </Link>
              ) : (
                <button type="button" className="min-h-11 text-primary underline" onClick={() => onOpen(target)}>
                  {action}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {(messages.isPending || counts.isPending || jobs.isPending) && <p role="status">Checking…</p>}
      {unchecked.map((what) => (
        <p key={what} role="alert" className="text-destructive">
          {what} could not be checked, so this list may be incomplete.
        </p>
      ))}
      {!items.length && messages.isSuccess && counts.isSuccess && jobs.isSuccess && <p>Nothing recorded needs attention.</p>}
      {off.length > 0 && <p className="text-sm text-muted-foreground">Switched off, so not running: {off.join(", ")}.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          disabled={messages.isFetching || counts.isFetching || jobs.isFetching}
          onClick={() => {
            void messages.refetch();
            void counts.refetch();
            void jobs.refetch();
          }}
        >
          Check again
        </Button>
        {counts.isSuccess && (
          <span className="text-sm text-muted-foreground">Checked {displayTime(counts.data[0].observed_at)}</span>
        )}
      </div>
    </section>
  );
}
