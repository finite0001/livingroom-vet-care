import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

const uuid = z.string().guid();
const revision = z.number().int().positive();
const contextSchema = z.object({ appointment_id: uuid, pet_id: uuid, appointment_version: revision });
const instructionsSchema = contextSchema.extend({
  client_id: uuid,
  revision,
  connection_method: z.enum(["phone", "secure_video"]),
  instructions: z.string().min(1).max(2000),
  reviewed_at: z.string().datetime({ offset: true }),
});
const previewSchema = contextSchema.extend({
  offsets: z.array(z.number().int().positive()).max(5),
  jobs: z.array(z.object({
    id: uuid, remind_at: z.string().datetime({ offset: true }),
    channel: z.enum(["EMAIL", "SMS"]), texts_stopped: z.boolean().default(false),
    status: z.enum(["PENDING", "QUEUED", "SENT", "FAILED", "SKIPPED"]),
    eligibility: z.enum(["eligible", "inactive", "suppressed", "shared_phone", "blocked", "policy_off", "wording"]),
    delivery: z.enum(["pending", "claimed", "accepted", "delivered", "failed", "uncertain", "blocked"]).nullable(),
    body: z.string().nullable(), subject: z.string().nullable(),
  })).max(5),
});

interface AppointmentReviewRpc {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}
export interface SavedAppointmentContext {
  actor: string;
  petId: string;
  appointmentId: string;
  version: number;
}
export interface JoiningDraft {
  connection_method: "phone" | "secure_video";
  instructions: string;
  revision: number;
}
function context(visit: SavedAppointmentContext) {
  return {
    p_actor_id: uuid.parse(visit.actor), p_pet_id: uuid.parse(visit.petId),
    p_appointment_id: uuid.parse(visit.appointmentId), p_appointment_version: revision.parse(visit.version),
  };
}
async function call(name: string, args: Record<string, unknown>) {
  const { data, error } = await (supabase as unknown as AppointmentReviewRpc).rpc(name, args);
  if (error) throw error;
  return data;
}
export async function readAppointmentPreview(visit: SavedAppointmentContext) {
  const result = previewSchema.parse(await call("preview_appointment_reminders", context(visit)));
  if (result.pet_id !== visit.petId || result.appointment_id !== visit.appointmentId || result.appointment_version !== visit.version)
    throw new Error("The appointment changed.");
  return result;
}
export async function joiningDetails(visit: SavedAppointmentContext, draft?: JoiningDraft) {
  const result = instructionsSchema.nullable().parse(draft
    ? await call("save_teleconsult_joining_details", {
        ...context(visit), p_expected_revision: draft.revision,
        p_connection_method: draft.connection_method, p_instructions: draft.instructions.trim(),
      })
    : await call("read_teleconsult_joining_details", context(visit)));
  if (result && (result.pet_id !== visit.petId || result.appointment_id !== visit.appointmentId
    || result.appointment_version > visit.version))
    throw new Error("The appointment changed.");
  if (draft && (!result || result.appointment_version !== visit.version || result.revision !== draft.revision + 1
    || result.connection_method !== draft.connection_method || result.instructions !== draft.instructions.trim()))
    throw new Error("Joining instructions could not be verified.");
  return result;
}
