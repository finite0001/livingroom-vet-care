import { pageName } from "@/hub/components/layout/nav-items";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { supabase } from "@/integrations/supabase/client";
import { readEncounterAppointmentPlan } from "../clinical/appointment-dictation/api";
import { denverCalendarDay } from "./date-tools";

interface AppointmentReminderReviewProps {
  petId: string;
  appointmentId: string;
  encounterId: string;
}

const reminderTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Denver",
});

const reminderStatus = {
  PENDING: "Pending queue review",
  QUEUED: "Queued",
  SENT: "Sent status recorded",
  FAILED: "Failed",
  SKIPPED: "Skipped",
};

export function AppointmentReminderReview({ petId, appointmentId, encounterId }: AppointmentReminderReviewProps) {
  const { user } = useAuth();
  const actor = user?.id;
  const [open, setOpen] = useState(false);
  const reminder = useQuery({
    queryKey: ["encounter-appointment-reminder-review", actor, petId, appointmentId, encounterId],
    enabled: Boolean(actor && open),
    retry: false,
    queryFn: async () => {
      if (!actor) throw new Error("Sign in to review reminders.");
      const plan = await readEncounterAppointmentPlan(actor, petId, encounterId);
      if (!plan?.actionable || plan.appointment_id !== appointmentId) {
        throw new Error("The linked appointment needs fresh review.");
      }
      const { data: appointment, error: appointmentError } = await supabase
        .from("appointments")
        .select("id,version,scheduled_at,reminder_offsets")
        .eq("id", appointmentId)
        .eq("pet_id", petId)
        .in("status", ["SCHEDULED", "CONFIRMED", "COMPLETED"])
        .maybeSingle();
      if (appointmentError) throw appointmentError;
      if (!appointment || appointment.id !== appointmentId) throw new Error("Appointment unavailable.");

      const { data: jobs, error: jobsError } = await supabase
        .from("appointment_reminders")
        .select("id,remind_at,channel,status")
        .eq("appointment_id", appointment.id)
        .eq("appointment_version", appointment.version)
        .order("remind_at");
      if (jobsError) throw jobsError;

      return { offsets: appointment.reminder_offsets, jobs, scheduledAt: appointment.scheduled_at };
    },
  });

  if (!open) return <Button variant="outline" className="min-h-11" onClick={() => setOpen(true)}>Review appointment reminders</Button>;
  return <section aria-label="Appointment reminder review" className="w-full space-y-3 rounded-md border p-3 text-sm">
    <h5 className="font-medium">Appointment reminder review</h5>
    {reminder.isFetching ? <p role="status">Refreshing appointment reminders…</p> : reminder.isError ? <p role="alert">Appointment reminders could not be verified. Reopen the visit or refresh to try again.</p> : reminder.data && <>
      <p>Configured lead times: {reminder.data.offsets.length ? reminder.data.offsets.map((hours) => `${hours}h before`).join(", ") : "none"}.</p>
      {reminder.data.jobs.length ? <ul className="list-disc space-y-1 pl-5">
        {reminder.data.jobs.map((job) => <li key={job.id}>{reminderTime.format(new Date(job.remind_at))} (Denver) · {job.channel} · {reminderStatus[job.status]}</li>)}
      </ul> : <p>No reminder jobs for this appointment revision.</p>}
      <p className="text-muted-foreground">Edit the saved appointment to preview wording, check consent and adjust lead times.</p>
      {reminder.data.scheduledAt && <Button variant="outline" asChild>
        <Link to={`/hub/schedule?date=${denverCalendarDay(reminder.data.scheduledAt)}#appointment-${appointmentId}`}>Find this appointment</Link>
      </Button>}
    </>}
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => setOpen(false)}>Close reminder review</Button>
      <Button variant="outline" disabled={reminder.isFetching} onClick={() => void reminder.refetch()}>Refresh reminder jobs</Button>
      <Button variant="outline" asChild><Link to="/hub/tools/care-reminders">Open {pageName("/hub/tools/care-reminders")}</Link></Button>
    </div>
  </section>;
}
