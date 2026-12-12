import { useQuery } from "@tanstack/react-query";
import { readEncounterAppointmentPlan } from "../clinical/appointment-dictation/api";
import { useAuth } from "@/hub/contexts/auth-context";
import { listProcedures } from "./api";

export function usePlannedProcedure(
  petId: string,
  appointmentId?: string | null,
  procedureId?: string | null,
  encounterId?: string | null,
) {
  const { user } = useAuth();
  const actorId = user?.id;
  const hasLink = [appointmentId, procedureId, encounterId].some((id) => typeof id === "string");
  return useQuery({
    queryKey: ["planned-procedure", actorId, petId, appointmentId, encounterId, procedureId],
    enabled: Boolean(actorId && hasLink),
    retry: false,
    queryFn: async () => {
      if (!actorId || !appointmentId || !procedureId || !encounterId) {
        throw new Error("The planned procedure link is incomplete.");
      }
      const plan = await readEncounterAppointmentPlan(actorId, petId, encounterId);
      const procedure = plan?.planned_procedures.find((item) => item.id === procedureId);
      if (!procedure || !plan?.actionable || plan.appointment_id !== appointmentId) {
        throw new Error("The planned procedure is unavailable for this visit.");
      }

      const catalog = await listProcedures();
      const entry = catalog.find((item) => item.id === procedure.id);
      if (!entry) throw new Error("The planned procedure is unavailable for this visit.");
      return { procedure, category: entry.category, subcategory: entry.subcategory };
    },
  });
}
