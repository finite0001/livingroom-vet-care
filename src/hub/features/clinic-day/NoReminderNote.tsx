import { displayPhone } from "@/lib/phone";
import { Link } from "react-router-dom";
import { householdHref } from "@/hub/features/patient-360/model";
import { noReminderReason } from "./end-of-day-lines";
import { useVisitsWithoutReminder } from "./use-visits-without-reminder";

interface NoReminderNoteProps { appointmentId: string }

/** On the visit itself: says plainly when the reminder can't go out or changed to email, and why. */
export function NoReminderNote({ appointmentId }: NoReminderNoteProps) {
  const { data } = useVisitsWithoutReminder();
  const byEmail = data?.by_email.visits.find((item) => item.id === appointmentId);
  if (byEmail) return (
    <p role="status" className="break-words rounded-lg border bg-muted p-3 text-sm">
      The reminder will go by email to {byEmail.email}. {byEmail.client_name} stopped texts.
    </p>
  );
  const visit = data?.visits.find((item) => item.id === appointmentId);
  if (!visit) return null;
  return (
    <div role="status" className="space-y-1 rounded-lg border border-warning bg-warning/10 p-3 text-sm">
      <p className="font-medium">No reminder will go out for this visit.</p>
      <p>{noReminderReason(visit)} {visit.phone
        ? <>Call {visit.client_name} at <a className="underline" href={`tel:${visit.phone}`}>{displayPhone(visit.phone)}</a> to confirm.</>
        : <>Contact {visit.client_name} another way to confirm.</>}</p>
      <Link className="inline-flex min-h-11 items-center text-primary underline" to={householdHref(visit.client_id, "communication")}>Open contact choices</Link>
    </div>
  );
}
