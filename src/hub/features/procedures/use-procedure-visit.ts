import { useQuery } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { parseProcedureVisit, type VisitTarget } from "./visit-model";

const client = supabase as unknown as SupabaseClient;

export function useProcedureVisit(target: VisitTarget) {
  const { actorId, appointmentId, petId, clientId, encounterId } = target;
  return useQuery({
    queryKey: ["procedure-visit", actorId, appointmentId, petId, clientId, encounterId],
    enabled: Boolean(actorId && appointmentId && petId),
    retry: false,
    gcTime: 0,
    refetchInterval: 60_000,
    queryFn: async () => {
      const {data,error} = await client.rpc("read_procedure_visit", {
        p_actor_id: actorId, p_appointment_id: appointmentId, p_pet_id: petId,
        p_client_id: clientId ?? null, p_encounter_id: encounterId ?? null,
      });
      if (error) throw error;
      return parseProcedureVisit(data,target);
    },
  });
}
