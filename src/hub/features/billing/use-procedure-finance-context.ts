import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { z } from "zod";
import { useAuth } from "@/hub/contexts/auth-context";
import { supabase } from "@/integrations/supabase/client";
import { readEncounterAppointmentPlan } from "../clinical/appointment-dictation/api";

const identity = z.object({
  petId: z.string().guid(),
  appointmentId: z.string().guid(),
  encounterId: z.string().guid(),
  procedureId: z.string().guid(),
});

export function useProcedureFinanceContext(clientId: string, section: "estimates" | "invoices") {
  const { session } = useAuth();
  const actorId = session?.user.id;
  const [search] = useSearchParams();
  const ids = {
    petId: search.getAll("planned_pet"),
    appointmentId: search.getAll("planned_appointment"),
    encounterId: search.getAll("planned_encounter"),
    procedureId: search.getAll("planned_procedure"),
  };
  const requested = search.get("tab") === "billing" &&
    search.get("section") === section &&
    Object.values(ids).some((values) => values.length > 0);
  const query = useQuery({
    queryKey: ["procedure-finance-context", actorId, clientId, ids],
    enabled: Boolean(requested && actorId),
    retry: false,
    queryFn: async () => {
      const unavailable = new Error("The planned procedure is unavailable for this household.");
      if (!actorId || Object.values(ids).some((values) => values.length !== 1)) throw unavailable;
      const parsed = identity.safeParse({
        petId: ids.petId[0],
        appointmentId: ids.appointmentId[0],
        encounterId: ids.encounterId[0],
        procedureId: ids.procedureId[0],
      });
      if (!parsed.success) throw unavailable;
      const { petId, appointmentId, encounterId, procedureId } = parsed.data;
      const { data: pet, error } = await supabase.from("pets")
        .select("id,client_id,name")
        .eq("id", petId)
        .eq("client_id", clientId)
        .is("archived_at", null)
        .is("deceased_at", null)
        .maybeSingle();
      if (error) throw error;
      if (pet?.id !== petId || pet.client_id !== clientId) throw unavailable;

      const plan = await readEncounterAppointmentPlan(actorId, petId, encounterId);
      const procedure = plan?.planned_procedures.find((item) => item.id === procedureId);
      if (!procedure || !plan?.actionable || plan.appointment_id !== appointmentId) throw unavailable;
      return { pet, procedure, appointmentId, encounterId };
    },
  });

  return { requested, ...query, data: requested && !query.isError ? query.data : undefined };
}
