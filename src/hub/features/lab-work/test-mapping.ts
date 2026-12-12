import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import type { Procedure } from "../procedures/api";
import type { LabOrder, LabValues } from "./model";
import type { PlannedLabDraft } from "./procedure-link";

const uuid = z.string().guid();
const version = z.number().int().positive();
const text = (max: number) => z.string().trim().min(1).max(max);
export const mappingFields = z.object({
  route: z.enum(["antech", "in_house"]),
  species: z.enum(["dog", "cat", "both"]),
  active: z.boolean(),
  code: text(80),
  test_name: text(160),
  specimen_reference: text(500),
  turnaround: text(200),
  components: text(1000),
  billing_note: text(500),
  review_note: text(500),
});
const mappingSchema = mappingFields.extend({
  id: uuid, procedure_id: uuid, procedure_version: version, revision: version,
  actor_id: uuid, reviewed_at: z.string().datetime({ offset: true }),
});
export interface MappingFields extends z.infer<typeof mappingFields> {}
export interface LabMapping extends z.infer<typeof mappingSchema> {}

interface LabMappingRpc {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}
async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await (supabase as unknown as LabMappingRpc).rpc(name, args);
  if (error) throw error;
  return data;
}

export async function listMappings(actorId: string, petId?: string, orderId?: string) {
  const rows = z.array(mappingSchema).parse(await rpc("list_lab_test_mappings", {
    p_actor_id: uuid.parse(actorId),
    p_pet_id: petId ? uuid.parse(petId) : null,
    p_order_id: orderId ? uuid.parse(orderId) : null,
  }));
  if (orderId && rows.length > 1) throw new Error("The order has conflicting mappings.");
  return rows;
}

export async function reviewMapping(actorId: string, id: string, item: Procedure,
  prior: LabMapping | undefined, fields: MappingFields, attest: boolean) {
  const values = mappingFields.parse(fields);
  const saved = mappingSchema.parse(await rpc("review_lab_test_mapping", {
    p_actor_id: uuid.parse(actorId), p_id: uuid.parse(id),
    p_procedure_id: uuid.parse(item.id), p_procedure_version: version.parse(item.version),
    p_expected_revision: prior?.revision ?? 0, p_attest: z.literal(true).parse(attest),
    p_fields: values,
  }));
  if (saved.id !== id || saved.procedure_id !== item.id || saved.actor_id !== actorId
    || saved.procedure_version !== item.version || saved.revision !== (prior?.revision ?? 0) + 1
    || JSON.stringify(mappingFields.parse(saved)) !== JSON.stringify(values))
    throw new Error("The saved review differs from this test.");
  return saved;
}

export async function createMappedLabOrder(actor: string, pet: string, order: string,
  mapping: LabMapping, form: LabValues, plan: PlannedLabDraft | null): Promise<LabOrder> {
  const result = await rpc("create_mapped_lab_order", {
    p_actor_id: uuid.parse(actor), p_pet_id: uuid.parse(pet), p_order_id: uuid.parse(order),
    p_mapping_id: uuid.parse(mapping.id), p_values: form,
    p_plan: plan ? {
      appointment_id: uuid.parse(plan.appointmentId), encounter_id: uuid.parse(plan.encounterId),
      procedure_id: uuid.parse(plan.procedureId), procedure_version: version.parse(plan.procedureVersion),
    } : null,
  });
  const saved = z.object({ id: uuid, pet_id: uuid, version: z.literal(1), test_name: text(160) }).parse(result);
  if (saved.id !== order || saved.pet_id !== pet || saved.test_name !== mapping.test_name)
    throw new Error("The saved order differs from this patient or reviewed test.");
  return result as LabOrder;
}
