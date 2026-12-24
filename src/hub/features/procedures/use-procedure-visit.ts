import { useQuery } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { parseProcedureVisit, type VisitTarget } from "./visit-model";

const client = supabase as unknown as SupabaseClient;

export async function readProcedureVisit(target: VisitTarget, signal?: AbortSignal) {
  const request = client.rpc("read_procedure_visit", {
    p_actor_id: target.actorId, p_appointment_id: target.appointmentId, p_pet_id: target.petId,
    p_client_id: target.clientId ?? null, p_encounter_id: target.encounterId ?? null,
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw error;
  return parseProcedureVisit(data, target);
}

export function useProcedureVisit(target: VisitTarget) {
  const { actorId, appointmentId, petId, clientId, encounterId } = target;
  return useQuery({
    queryKey: ["procedure-visit", actorId, appointmentId, petId, clientId, encounterId],
    enabled: Boolean(actorId && appointmentId && petId),
    retry: false,
    gcTime: 0,
    refetchInterval: 60_000,
    queryFn: () => readProcedureVisit(target),
  });
}
