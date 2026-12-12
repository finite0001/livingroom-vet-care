import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import type { LabOrder, LabValues } from "./model";

export interface PlannedLabDraft {
  appointmentId: string;
  encounterId: string;
  procedureId: string;
  procedureVersion: number;
  testName: string;
}

interface LabProcedureRpc {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

const uuid = z.string().guid();
const evidenceSchema = z.object({
  lab_order_id: uuid,
  pet_id: uuid,
  encounter_id: uuid,
  appointment_id: uuid,
  appointment_version: z.number().int().positive(),
  scheduled_at: z.string().datetime({ offset: true }),
  procedure_id: uuid,
  procedure_version: z.number().int().positive(),
  procedure_name: z.string().min(1).max(200),
});

async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await (supabase as unknown as LabProcedureRpc).rpc(name, args);
  if (error) throw error;
  return data;
}

export async function readLabProcedureLink(
  actorId: string,
  petId: string,
  source: { orderId: string } | { encounterId: string; procedureId: string },
) {
  const evidence = evidenceSchema.nullable().parse(await rpc("read_lab_order_procedure_link", {
    p_actor_id: uuid.parse(actorId),
    p_pet_id: uuid.parse(petId),
    ...("orderId" in source
      ? { p_order_id: uuid.parse(source.orderId) }
      : { p_encounter_id: uuid.parse(source.encounterId), p_procedure_id: uuid.parse(source.procedureId) }),
  }));
  if (evidence && (evidence.pet_id !== petId || ("orderId" in source
    ? evidence.lab_order_id !== source.orderId
    : evidence.encounter_id !== source.encounterId || evidence.procedure_id !== source.procedureId))) {
    throw new Error("The saved source does not match this lab order.");
  }
  return evidence;
}

export async function createLabOrderFromProcedure(
  actorId: string,
  petId: string,
  orderId: string,
  plan: PlannedLabDraft,
  values: LabValues,
): Promise<LabOrder> {
  const result = await rpc("create_lab_order_from_procedure", {
    p_actor_id: uuid.parse(actorId),
    p_pet_id: uuid.parse(petId),
    p_order_id: uuid.parse(orderId),
    p_encounter_id: uuid.parse(plan.encounterId),
    p_appointment_id: uuid.parse(plan.appointmentId),
    p_procedure_id: uuid.parse(plan.procedureId),
    p_procedure_version: z.number().int().positive().parse(plan.procedureVersion),
    p_values: values,
  });
  const identity = z.object({ id: uuid, pet_id: uuid, version: z.literal(1) }).parse(result);
  if (identity.id !== orderId || identity.pet_id !== petId)
    throw new Error("The saved lab order does not match this patient.");
  return result as LabOrder;
}
