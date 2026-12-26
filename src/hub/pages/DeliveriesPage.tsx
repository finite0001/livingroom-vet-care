import { displayPhone } from "@/lib/phone";
import { NativeSelect } from "@/components/ui/native-select";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { RefreshCw, Send } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hub/contexts/auth-context";
import { handledMessagesPath, handledReasonLimit, messageProblemsPath, type MessageProblem } from "@/hub/features/message-problems/model";
import { messageProblemsKey, useHandledMessages, useMarkHandled, useMessageProblems } from "@/hub/features/message-problems/use-message-problems";
import { plainError } from "@/hub/lib/plain-error";
import { EmptyState } from "@/hub/components/shared/EmptyState";
import { formVisitsPath } from "@/hub/features/form-library/links";
import {
  useRetryOutboundDelivery,
  useCancelOutboundDelivery,
} from "@/hub/hooks/use-outbound-deliveries";
import {
  listDailyCommunications,
  readDailyCommunication,
} from "@/hub/features/daily-communications/api";
import {
  filtersSchema,
  initialFilters,
  statuses,
  statusLabels,
  type CommunicationRow,
  type CommunicationCursor,
  type CommunicationStatus,
} from "@/hub/features/daily-communications/model";
const at = (stamp: string) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Denver",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(stamp));
const tones: Record<CommunicationStatus, string> = {
  scheduled: "bg-muted text-muted-foreground",
  queued: "bg-info/10 text-info",
  processing: "bg-info/10 text-info",
  accepted: "bg-warning/10 text-warning",
  delivered: "bg-success/10 text-success",
  failed: "bg-destructive/10 text-destructive",
  uncertain: "bg-warning/10 text-warning",
  suppressed: "bg-muted text-muted-foreground",
  cancelled: "bg-muted text-muted-foreground",
};
interface CommunicationCardProps {
  row: CommunicationRow;
  actor: string;
  admin: boolean;
  onChange: () => void;
  children?: ReactNode;
}
function CommunicationCard({
  row,
  actor,
  admin,
  onChange,
  children,
}: CommunicationCardProps) {
  const [expanded, setExpanded] = useState(false);
  const history = useQuery({
    queryKey: [
      "daily-communication-detail",
      actor,
      row.source,
      row.id,
      row.updated_at,
    ],
    queryFn: () => readDailyCommunication(row),
    enabled: expanded,
    retry: 1,
  });
  const retry = useRetryOutboundDelivery(),
    cancel = useCancelOutboundDelivery();
  const action = (kind: "retry" | "cancel") => {
    if (
      !window.confirm(
        kind === "retry"
          ? "Retry this retained failed delivery using its existing delivery workflow?"
          : "Cancel this retained queued delivery? The recorded message remains in history.",
      )
    )
      return;
    (kind === "retry" ? retry : cancel).mutate(
      { id: row.id, updated_at: row.updated_at },
      {
        onSuccess: () => {
          toast.success(
            kind === "retry"
              ? "Delivery requeued; delivery is not confirmed"
              : "Delivery cancelled",
          );
          onChange();
        },
        onError: () =>
          toast.error(
            "The delivery may have changed. Refresh and review it before trying again.",
          ),
      },
    );
  };
  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge className={`border-transparent ${tones[row.status]}`}>
            {statusLabels[row.status]}
          </Badge>
          <Badge variant="outline">
            {row.channel === "EMAIL" ? "Email" : "Text"}
          </Badge>
          {row.source === "legacy" && (
            <Badge variant="outline">Retained delivery</Badge>
          )}
        </div>
        <div>
          <h2 className="font-semibold">{row.summary}</h2>
          <p className="text-sm">
            {row.client_name ?? "Unlinked client"}
            {row.patient_name && ` · ${row.patient_name}`}
          </p>
          <p className="break-all text-xs text-muted-foreground">
            {displayPhone(row.recipient) ?? "No current destination"}
          </p>
        </div>
        <p className="text-xs text-muted-foreground">
          {at(row.activity_at)} (Denver) · {row.attempt_count} recorded attempts
        </p>
        {row.reason && (
          <p className="text-sm text-muted-foreground">{row.reason}</p>
        )}
        <div className="flex flex-wrap gap-2">
          {row.source_href && (
            <Button asChild variant="outline" size="sm">
              <Link to={row.source_href}>Open source</Link>
            </Button>
          )}
          {row.client_id && (
            <Button asChild variant="ghost" size="sm">
              <Link to={`/hub/client/${row.client_id}`}>Client</Link>
            </Button>
          )}
          {row.pet_id && (
            <Button asChild variant="ghost" size="sm">
              <Link to={`/hub/patient/${row.pet_id}`}>Patient</Link>
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Hide history" : "Status and attempts"}
          </Button>
          {admin &&
            row.source === "outbox" &&
            ["failed", "suppressed"].includes(row.status) && (
              <Button asChild variant="outline" size="sm">
                <Link to={`/hub/admin/outbox/${row.id}`}>Review retry</Link>
              </Button>
            )}
          {row.source === "legacy" && row.status === "failed" && (
            <Button
              variant="outline"
              size="sm"
              disabled={retry.isPending || cancel.isPending}
              onClick={() => action("retry")}
            >
              Retry retained delivery
            </Button>
          )}
          {row.source === "legacy" &&
            ["queued", "scheduled"].includes(row.status) && (
              <Button
                variant="outline"
                size="sm"
                disabled={retry.isPending || cancel.isPending}
                onClick={() => action("cancel")}
              >
                Cancel retained delivery
              </Button>
            )}
        </div>
        {expanded && (
          <section
            className="rounded-md bg-muted/50 p-3 text-sm"
            aria-label="Communication history"
          >
            {history.isPending ? (
              <LoadingState compact label="Loading history…" />
            ) : history.isError ? (
              <LoadErrorState compact label="Communication history" onRetry={() => void history.refetch()} />
            ) : !history.data ? (
              <p>
                This row was superseded by its canonical message. Refresh the
                list.
              </p>
            ) : (
              <>
                <p>
                  Current status: {statusLabels[history.data.record.status]}
                </p>
                {history.data.record.accepted_at && (
                  <p>
                    Provider accepted: {at(history.data.record.accepted_at)}
                  </p>
                )}
                {history.data.record.delivered_at && (
                  <p>Delivered: {at(history.data.record.delivered_at)}</p>
                )}
                {history.data.attempts.length ? (
                  <ol className="mt-2 space-y-1">
                    {history.data.attempts.map((attempt) => (
                      <li key={attempt.attempt_number}>
                        Attempt {attempt.attempt_number} ·{" "}
                        {at(attempt.started_at)} ·{" "}
                        {attempt.outcome
                          ? statusLabels[attempt.outcome]
                          : "Started; result pending"}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p>No individual attempt history is stored for this row.</p>
                )}
              </>
            )}
          </section>
        )}
        {children}
      </CardContent>
    </Card>
  );
}
export default function DeliveriesPage() {
  const { session, hasRole } = useAuth();
  const actor = session?.user.id ?? "";
  const [params] = useSearchParams();
  if (params.get("show") === "problems")
    return <MessagesToCheck key={actor} actor={actor} admin={hasRole("ADMIN")} />;
  if (params.get("show") === "handled")
    return <HandledMessages key={actor} actor={actor} admin={hasRole("ADMIN")} />;
  return (
    <DailyCommunicationsSession
      key={actor}
      actor={actor}
      admin={hasRole("ADMIN")}
    />
  );
}
/** Only the messages Home and Operations count, read from the same rule. */
function MessagesToCheck({ actor, admin }: SessionProps) {
  const [shown, setShown] = useState(20);
  const problems = useMessageProblems(actor);
  const visible = problems.data?.slice(0, shown) ?? [];
  return (
    <PageShell>
      <PageHeader
        path="/hub/deliveries"
        description="Messages a person needs to check."
        actions={<>
          <Button asChild variant="outline"><Link to={handledMessagesPath}>Handled</Link></Button>
          <Button asChild variant="outline"><Link to="/hub/deliveries">All messages</Link></Button>
        </>}
      />
      {problems.isPending ? (
        <LoadingState label="Checking messages…" />
      ) : problems.isError ? (
        <LoadErrorState compact label="Messages to check" onRetry={() => void problems.refetch()} />
      ) : !visible.length ? (
        <EmptyState icon={Send} title="No failed or stuck messages" description="Reminders stopped because a visit moved or an invoice was paid are not problems, so they are not listed." />
      ) : (
        <>
          <p role="status" className="text-sm text-muted-foreground">
            {problems.data.length} to check. Each leaves this list once it is sent or marked handled.
          </p>
          {visible.map((problem) => (
            <ProblemMessage key={problem.id} id={problem.id} actor={actor} admin={admin} onChange={() => void problems.refetch()}>
              <MarkHandled actor={actor} problem={problem} />
            </ProblemMessage>
          ))}
          {problems.data.length > shown && (
            <Button variant="outline" onClick={() => setShown(shown + 20)}>Show more</Button>
          )}
        </>
      )}
    </PageShell>
  );
}
/** A person's note that they dealt with it. It never sends, cancels or changes the message. */
function MarkHandled({ actor, problem }: { actor: string; problem: MessageProblem }) {
  const [open, setOpen] = useState(false), [reason, setReason] = useState("");
  const mark = useMarkHandled(actor);
  // The same words reuse the same id, so pressing Save again after a lost reply records it once.
  const sent = useRef({ requestId: "", reason: "" });
  const field = `handled-${problem.id}`;
  const save = (event: FormEvent) => {
    event.preventDefault();
    const words = reason.trim();
    if (!words || mark.isPending) return;
    if (sent.current.reason !== words) sent.current = { requestId: crypto.randomUUID(), reason: words };
    mark.mutate({ ...sent.current, outboxId: problem.id, revision: problem.revision });
  };
  if (!open) return <Button variant="outline" size="sm" onClick={() => setOpen(true)}>Mark handled</Button>;
  return (
    <form onSubmit={save} className="space-y-2 border-t pt-3">
      <Label htmlFor={field}>What did you do?</Label>
      <Input id={field} required maxLength={handledReasonLimit} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Called the client" />
      <p className="text-sm text-muted-foreground">
        This only clears it from the list. It does not send, cancel or change the message.
      </p>
      {mark.isError && (
        <p role="alert" className="text-sm text-destructive">{plainError(mark.error, { action: "mark this handled", check: "the handled list" })}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={!reason.trim() || mark.isPending}>{mark.isPending ? "Saving…" : "Save"}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={mark.isPending} onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}
function HandledMessages({ actor, admin }: SessionProps) {
  const list = useHandledMessages(actor);
  const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <PageShell>
      <PageHeader
        path="/hub/deliveries"
        description="Message problems someone marked handled, newest first."
        actions={<>
          <Button asChild variant="outline"><Link to={messageProblemsPath}>To check</Link></Button>
          <Button asChild variant="outline"><Link to="/hub/deliveries">All messages</Link></Button>
        </>}
      />
      {list.isPending ? (
        <LoadingState label="Loading handled messages…" />
      ) : list.isError && !rows.length ? (
        <LoadErrorState compact label="Handled messages" onRetry={() => void list.refetch()} />
      ) : !rows.length ? (
        <EmptyState icon={Send} title="Nothing marked handled yet" description="When someone marks a message problem handled, it is kept here with their name and reason." />
      ) : rows.map((row) => (
        <ProblemMessage key={row.id} id={row.outbox_id} actor={actor} admin={admin} onChange={() => void list.refetch()}>
          <div className="border-t pt-3 text-sm">
            <p className="break-words">{row.reason}</p>
            <p className="text-muted-foreground">Handled by {row.handled_by ?? "a staff member"} · {at(row.handled_at)} (Denver)</p>
            {!row.unchanged && <p>This message has changed since then.</p>}
          </div>
        </ProblemMessage>
      ))}
      {list.isFetchNextPageError && <p role="alert">Could not load more. What you see is still here.</p>}
      {list.hasNextPage && (
        <Button variant="outline" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{list.isFetchingNextPage ? "Loading…" : "Show more"}</Button>
      )}
    </PageShell>
  );
}
interface ProblemMessageProps extends SessionProps {
  id: string;
  onChange: () => void;
  children: ReactNode;
}
function ProblemMessage({ id, children, ...card }: ProblemMessageProps) {
  const message = useQuery({
    queryKey: [...messageProblemsKey(card.actor), id],
    queryFn: () => readDailyCommunication({ source: "outbox", id }),
    retry: 1,
  });
  if (message.isPending) return <LoadingState compact label="Loading message…" />;
  if (message.isError || !message.data)
    return <LoadErrorState compact label="This message" onRetry={() => void message.refetch()} />;
  const { record } = message.data;
  return (
    <CommunicationCard row={record} {...card}>
      {record.status === "uncertain" && <p className="text-sm font-medium">The client may have received this message.</p>}
      {children}
    </CommunicationCard>
  );
}
interface SessionProps {
  actor: string;
  admin: boolean;
}
function DailyCommunicationsSession({ actor, admin }: SessionProps) {
  const [params] = useSearchParams();
  const [draft, setDraft] = useState(() => initialFilters(params.get("status"))),
    [applied, setApplied] = useState(draft);
  const [generation, setGeneration] = useState(0),
    [error, setError] = useState("");
  const list = useInfiniteQuery({
    queryKey: ["daily-communications", actor, applied, generation],
    enabled: !!actor,
    retry: 1,
    initialPageParam: null as CommunicationCursor | null,
    queryFn: ({ pageParam }) => listDailyCommunications(applied, pageParam),
    getNextPageParam: (page) => page.next ?? undefined,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: Infinity,
  });
  const rows = list.data?.pages.flatMap((p) => p.rows) ?? [];
  const refresh = () => setGeneration((n) => n + 1);
  const apply = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = filtersSchema.safeParse(draft);
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    setError("");
    setApplied(parsed.data);
    refresh();
  };
  const set = (key: keyof typeof draft, value: string) =>
    setDraft((old) => ({ ...old, [key]: value }));
  return (
    <PageShell>
      <PageHeader
        path="/hub/deliveries"
        description="Scheduled reminders, outgoing messages and delivery outcomes."
        actions={<>
          <Button asChild variant="outline">
            <Link to={formVisitsPath}>Send &amp; track forms</Link>
          </Button>
          <Button variant="outline" onClick={refresh} disabled={list.isFetching}>
            <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
            Refresh
          </Button>
        </>}
      />
      <form
        onSubmit={apply}
        className="space-y-3 rounded-lg border bg-card p-4"
        aria-label="Communication filters"
      >
        <div className="grid gap-3 md:grid-cols-4">
          <div>
            <Label htmlFor="daily-from">From (Denver date)</Label>
            <Input
              id="daily-from"
              type="date"
              value={draft.from}
              onChange={(e) => set("from", e.target.value)}
              required
            />
          </div>
          <div>
            <Label htmlFor="daily-to">Through (Denver date)</Label>
            <Input
              id="daily-to"
              type="date"
              value={draft.to}
              onChange={(e) => set("to", e.target.value)}
              required
            />
          </div>
          <div>
            <Label htmlFor="daily-channel">Channel</Label>
            <NativeSelect
              id="daily-channel"
              value={draft.channel}
              onChange={(e) => set("channel", e.target.value)}
            >
              <option value="">Email and text</option>
              <option value="EMAIL">Email</option>
              <option value="SMS">Text</option>
            </NativeSelect>
          </div>
          <div>
            <Label htmlFor="daily-status">Status</Label>
            <NativeSelect
              id="daily-status"
              value={draft.status}
              onChange={(e) => set("status", e.target.value)}
            >
              <option value="">All statuses</option>
              {statuses.map((s) => (
                <option key={s} value={s}>
                  {statusLabels[s]}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
        <div>
          <Label htmlFor="daily-search">Client or patient name</Label>
          <Input
            id="daily-search"
            value={draft.search}
            maxLength={200}
            onChange={(e) => set("search", e.target.value)}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          Dates use the most recent attempt start, or the scheduled time for
          reminder jobs. Messages awaiting their first attempt use their
          creation date. Status updates alone do not move a message to another
          day.
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit">Apply filters</Button>
      </form>
      <p className="text-sm text-muted-foreground">
        Results use the last applied filters. Provider acceptance does not
        confirm delivery. Scheduled reminder jobs still require an enabled
        policy and final eligibility checks.
      </p>
      {list.isPending ? (
        <LoadingState label="Loading communications…" />
      ) : list.isError && !rows.length ? (
        <LoadErrorState compact label="Communications" onRetry={refresh} />
      ) : (
        <>
          <p role="status" className="text-xs text-muted-foreground">
            {rows.length} communications loaded
            {list.data?.pages[0] &&
              ` · read ${at(list.data.pages[0].read_at)} (Denver)`}
            . Refresh to restart the list; new attempts can change its order.
          </p>
          {!rows.length ? (
            <EmptyState
              icon={Send}
              title="No communications in this range"
              description="Change the dates or filters to find earlier messages and scheduled reminder jobs."
            />
          ) : (
            rows.map((row) => (
              <CommunicationCard
                key={`${row.source}:${row.id}`}
                row={row}
                actor={actor}
                admin={admin}
                onChange={refresh}
              />
            ))
          )}
          {list.isFetchNextPageError && (
            <p role="alert">
              Could not load the next page. Your loaded results are retained.
            </p>
          )}
          {list.hasNextPage && (
            <Button
              variant="outline"
              onClick={() => void list.fetchNextPage()}
              disabled={list.isFetchingNextPage}
            >
              {list.isFetchingNextPage
                ? "Loading…"
                : "Load more communications"}
            </Button>
          )}
        </>
      )}
    </PageShell>
  );
}
