import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { SectionCard } from "@/hub/components/shared/SectionCard";
import { useAuth } from "@/hub/contexts/auth-context";
import { isAdministrator } from "@/hub/lib/roles";
import { clinicSettingsKey, errorCode } from "@/shared/clinic-settings-api";
import { readStoppedReminders, refreshReminderApprovals, type StoppedReminder } from "./reminder-reapproval";
import { reminderName, stoppedReasons } from "./reminder-names";
import { useReminderStatus } from "./use-reminder-status";

interface StoppedRemindersProps {
  /** Changes when access was just turned off; the review opens if reminders stopped. */
  askAfter?: number;
}

/** Shown only while a reminder that is turned on cannot send. */
export function StoppedReminders({ askAfter = 0 }: StoppedRemindersProps) {
  const { session, hasRole } = useAuth();
  const admin = isAdministrator(hasRole);
  const { data, dataUpdatedAt } = useReminderStatus(admin);
  const [open, setOpen] = useState(false);
  const asked = useRef(0);
  const stopped = data?.filter((item) => item.status.startsWith("stopped")) ?? [];
  const any = stopped.length > 0;
  useEffect(() => {
    // Wait for an answer that is newer than the change to someone's access.
    if (askAfter > asked.current && dataUpdatedAt >= askAfter) {
      asked.current = askAfter;
      if (any) setOpen(true);
    }
  }, [askAfter, dataUpdatedAt, any]);
  if (!admin || !session || (!any && !open)) return null;
  return (
    <>
      {any && (
        <SectionCard title="Automatic reminders that stopped" className="border-destructive/40"
          description="An administrator must read and approve each one before it sends again.">
          <ul className="mb-4 space-y-2 text-sm">
            {stopped.map((item) => (
              <li key={item.policy_id}>
                <span className="font-medium">{reminderName(item)}</span>
                <span className="block text-muted-foreground">
                  {stoppedReasons[item.status]}{item.status === "stopped_approver_inactive" && item.approved_by_name ? ` (${item.approved_by_name})` : ""}
                </span>
              </li>
            ))}
          </ul>
          <Button className="min-h-11" onClick={() => setOpen(true)}>Review and approve</Button>
        </SectionCard>
      )}
      {open && <ReminderReview actor={session.user.id} onClose={() => setOpen(false)} />}
    </>
  );
}

interface ReminderReviewProps { actor: string; onClose: () => void }

/** One reminder at a time. Each approval is its own tick and its own button press. */
function ReminderReview({ actor, onClose }: ReminderReviewProps) {
  const cache = useQueryClient();
  const status = useReminderStatus();
  const reminders = useQuery({
    queryKey: [...clinicSettingsKey, "stopped-reminders", actor, status.dataUpdatedAt],
    queryFn: () => readStoppedReminders(actor, status.data ?? []),
    enabled: Boolean(status.data),
    staleTime: Infinity,
    placeholderData: (previous) => previous,
  });
  const [skipped, setSkipped] = useState<string[]>([]);
  const [done, setDone] = useState(0);
  const [read, setRead] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const attempts = useRef(new Map<string, string>());
  const waiting = reminders.data?.filter((item) => !skipped.includes(item.status.policy_id)) ?? [];
  const current = waiting[0];

  async function approve(item: StoppedReminder) {
    setBusy(true);
    setError("");
    const attemptId = attempts.current.get(item.key) ?? crypto.randomUUID();
    attempts.current.set(item.key, attemptId);
    try {
      await item.approve(actor, attemptId);
      setDone((count) => count + 1);
    } catch (failure) {
      const code = errorCode(failure);
      setError(code === "PT409" ? "Someone changed this reminder. Read the current wording and approve it again."
        : code === "42501" ? "Only an active administrator can approve reminders."
        : code === "23514" ? String((failure as { message?: string }).message)
        : "We could not confirm the approval. If this reminder is still shown, approve it again.");
    } finally {
      setRead("");
      await refreshReminderApprovals(cache);
      setBusy(false);
    }
  }
  const loading = status.isPending || reminders.isPending;
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent className="flex max-h-[90dvh] flex-col">
        <DialogHeader>
          <DialogTitle>{current ? reminderName(current.status) : loading ? "Reminders to approve" : "Review finished"}</DialogTitle>
          <DialogDescription>
            {current ? `${stoppedReasons[current.status.status]}. ${waiting.length === 1 ? "This is the last one." : `${waiting.length} left to review.`}`
              : loading ? "Reading the current wording."
              : `${done} approved${skipped.length ? `, ${skipped.length} left for later. Those stay stopped.` : "."}`}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto text-sm">
          {error && <p role="alert" className="text-destructive">{error}</p>}
          {status.isError || reminders.isError
            ? <LoadErrorState compact label="Reminder wording" onRetry={() => void (status.isError ? status.refetch() : reminders.refetch())} />
            : loading ? <LoadingState compact label="Loading the wording…" /> : null}
          {current && (
            <>
              <dl className="space-y-3 rounded-md border p-4">
                {current.words.map(({ label, text }) => (
                  <div key={label}>
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="whitespace-pre-wrap break-words">{text}</dd>
                  </div>
                ))}
              </dl>
              {current.blocked ? <p>{current.blocked} <Link className="font-medium text-primary underline" to="/hub/tools/care-reminders" onClick={onClose}>Open Care reminders</Link></p> : (
                <label className="flex min-h-11 items-start gap-3">
                  <Checkbox className="mt-0.5" disabled={busy} checked={read === current.key} onCheckedChange={(value) => setRead(value === true ? current.key : "")} />
                  <span>
                    I read this wording and it is right to send.
                    {current.location && ` It suits a ${current.location} and has no conflicting directions.`}
                  </span>
                </label>
              )}
            </>
          )}
        </div>
        <DialogFooter className="gap-2">
          {current ? (
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={() => { setError(""); setRead(""); setSkipped([...skipped, current.status.policy_id]); }}>Leave for later</Button>
              {!current.blocked && <Button type="button" disabled={busy || reminders.isFetching || status.isError || reminders.isError || read !== current.key} onClick={() => void approve(current)}>{busy ? "Approving…" : "Approve this reminder"}</Button>}
            </>
          ) : <Button type="button" variant={loading ? "outline" : "default"} onClick={onClose}>Close</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
