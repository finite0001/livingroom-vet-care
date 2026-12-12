import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { z } from "zod";
import { useAuth } from "@/hub/contexts/auth-context";
import { supabase } from "@/integrations/supabase/client";
import { useProcedureBilling } from "./use-procedure-billing";
import { readEncounterAppointmentPlan } from "../clinical/appointment-dictation/api";

const identity = z.object({
  petId: z.string().guid(),
  appointmentId: z.string().guid(),
  encounterId: z.string().guid(),
  procedureId: z.string().guid(),
});

export function useProcedureFinanceContext(clientId: string, section: "estimates" | "invoices") {
  const { session } = useAuth();
  const cache = useQueryClient();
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
      if (!procedure || !plan || plan.appointment_id !== appointmentId) throw unavailable;
      return { pet, procedure, appointmentId, encounterId, appointmentVersion: plan.appointment_version, clinicalActionable: plan.actionable };
    },
  });

  const data = requested && !query.isError ? query.data : undefined;
  const billing = useProcedureBilling(actorId, data?.pet.id, data?.encounterId);
  const visit = data && !billing.isError && billing.data?.actionable &&
    billing.data.client_id === clientId && billing.data.appointment_id === data.appointmentId &&
    billing.data.appointment_version === data.appointmentVersion ? billing.data : undefined;
  const item = visit?.procedures.find(p => p.procedure_id === data?.procedure.id &&
    p.procedure_version === data.procedure.version);
  const verified = data && (data.clinicalActionable || item);
  function refreshBilling() {
    if (!data) return;
    void billing.refetch();
    void cache.invalidateQueries({ queryKey: ["procedure-visit", actorId, data.appointmentId] });
    void cache.invalidateQueries({ queryKey: ["procedure-billing-origins", actorId, clientId] });
  }
  return {
    requested, ...query, data: verified ? data : undefined, visit, item, billing, refreshBilling,
    isError: query.isError || Boolean(data && !verified && !billing.isFetching),
  };
}
