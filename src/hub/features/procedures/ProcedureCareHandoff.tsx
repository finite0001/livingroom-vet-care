import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { AppointmentReminderReview } from "../care-reminders/AppointmentReminderReview";

interface ProcedureCareHandoffProps {
  petId: string;
  appointmentId: string;
  encounterId: string;
}

export function ProcedureCareHandoff({ petId, appointmentId, encounterId }: ProcedureCareHandoffProps) {
  const params = new URLSearchParams({
    tab: "medical",
    section: "prescriptions",
    rx_appointment: appointmentId,
    rx_encounter: encounterId,
  });
  return <div className="flex flex-wrap gap-2">
    <Button variant="outline" className="min-h-11" asChild>
      <Link to={`/hub/patient/${petId}?${params}`}>Open external pharmacy prescriptions</Link>
    </Button>
    <AppointmentReminderReview key={`${petId}:${appointmentId}:${encounterId}`} petId={petId} appointmentId={appointmentId} encounterId={encounterId} />
  </div>;
}
