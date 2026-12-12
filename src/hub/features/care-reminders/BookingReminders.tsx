import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { readAppointmentPreview, type SavedAppointmentContext } from "../scheduling/appointment-review-api";
import { denverInstant, reminderOffsets } from "../scheduling/time";

const reminderTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium", timeStyle: "short", timeZone: "America/Denver",
});
const eligibility = {
  eligible: "Eligible for queue review",
  inactive: "Skipped or no longer active",
  suppressed: "No eligible contact or consent for this channel",
  shared_phone: "Text blocked. This number belongs to more than one household. Verify the owner and contact details.",
  blocked: "Blocked at delivery review",
  policy_off: "Reminder policy off or missing",
  wording: "Wording or reviewer needs review",
};
const delivery = {
  pending: "Queued", claimed: "In progress", accepted: "Accepted by provider",
  delivered: "Delivered", uncertain: "Delivery uncertain", blocked: "Blocked", failed: "Delivery failed",
};

interface BookingRemindersProps {
  local: string;
  offsets: string;
  active: boolean;
  onOffsets: (value: string) => void;
}

export function BookingReminders({ local, offsets, active, onOffsets }: BookingRemindersProps) {
  let times: number[] = [];
  let issue = "";
  if (active && offsets.trim()) {
    try {
      const start = Date.parse(denverInstant(local));
      times = reminderOffsets(offsets).map((hours) => start - hours * 3600000).sort((a,b) => a-b);
    } catch (error) {
      issue = error instanceof Error ? error.message : "Review the time and reminder lead times.";
    }
  }
  return <div className="space-y-2 text-sm">
    {active && <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" onClick={() => onOffsets("48,24")}>48 and 24 hours</Button>
      <Button type="button" variant="outline" onClick={() => onOffsets("24")}>24 hours only</Button>
      <Button type="button" variant="outline" onClick={() => onOffsets("")}>Turn off reminders</Button>
    </div>}
    {issue ? <p role="alert">{issue}</p> : !active ? <p>Closing the visit skips pending reminders.</p>
      : !times.length ? <p>Reminders off for this appointment.</p>
      : <div className="space-y-1">
        <p className="font-medium">Planned reminder times in Denver</p>
        {times.map((time) => <p key={time}>{reminderTime.format(time)}{time <= Date.now() ? " · past, skipped" : ""}</p>)}
        <p className="text-muted-foreground">Saving updates the schedule. Delivery requires consent, an enabled policy and a configured provider.</p>
      </div>}
  </div>;
}

interface SavedReminderPreviewProps {
  visit: SavedAppointmentContext;
  disabled: boolean;
}
export function SavedReminderPreview({ visit, disabled }: SavedReminderPreviewProps) {
  const [open, setOpen] = useState(false);
  const preview = useQuery({
    queryKey: ["saved-appointment-reminders", visit.actor, visit.appointmentId, visit.petId, visit.version],
    enabled: open && !disabled,
    queryFn: () => readAppointmentPreview(visit),
    retry: false,
  });
  if (!open || disabled) return <Button type="button" variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
    Preview saved reminders
  </Button>;
  return <section aria-label="Saved appointment reminders" className="space-y-3 rounded-lg border bg-card p-4 text-sm">
    <h3 className="font-medium">Saved appointment reminders</h3>
    {preview.isFetching ? <p role="status">Checking reminder jobs and eligibility…</p>
      : preview.isError ? <p role="alert">Could not verify saved reminders. Refresh or reopen the appointment.</p>
      : preview.data?.jobs.length ? <ul className="divide-y">
        {preview.data.jobs.map((job) => <li key={job.id} className="space-y-1 py-2">
          <p className="font-medium">{reminderTime.format(new Date(job.remind_at))} (Denver) · {job.channel}</p>
          <p>{job.delivery ? delivery[job.delivery] : job.status === "PENDING" ? "Pending" : job.status.toLowerCase()}</p>
          {(!job.delivery || (["pending","claimed"].includes(job.delivery) && job.eligibility !== "eligible"))
            && <p>{eligibility[job.eligibility]}</p>}
          {job.subject && <p>{job.subject}</p>}
          {job.body && <p className="whitespace-pre-wrap break-words rounded-md bg-muted p-3">{job.body}</p>}
        </li>)}
      </ul> : <p>No jobs for this saved revision.</p>}
    <p className="text-muted-foreground">Consent and appointment details are checked again before sending. Provider acceptance alone does not confirm delivery.</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={preview.isFetching} onClick={() => void preview.refetch()}>Refresh reminders</Button>
      <Button type="button" variant="outline" onClick={() => setOpen(false)}>Close preview</Button>
      <Button variant="outline" asChild><Link to="/hub/tools/care-reminders">Review delivery settings</Link></Button>
    </div>
  </section>;
}
