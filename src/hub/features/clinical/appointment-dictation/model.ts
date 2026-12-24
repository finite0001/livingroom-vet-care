import { z } from "zod";
import { patientHref } from "../../patient-360/model.ts";
import { modeSchema } from "../../scheduling/visit-mode.ts";

export const appointmentDictationSchema = z.object({
  actor_id: z.string().guid(), pet_id: z.string().guid(), appointment_id: z.string().guid(),
  version: z.number().int().positive(), patient_name: z.string(), species: z.string(),
  household_name: z.string(), scheduled_at: z.string().datetime({ offset: true }),
  visit_type: modeSchema, location: z.string().nullable(),
  appointment_type: z.string(), status: z.enum(["SCHEDULED", "CONFIRMED", "COMPLETED", "CANCELLED", "NO_SHOW"]),
  assigned_dvm_id: z.string().guid().nullable(), assigned_dvm_name: z.string().nullable(), eligible: z.boolean(), context_changed: z.boolean(),
  encounter_id: z.string().guid().nullable(), encounter_status: z.enum(["draft", "signed"]).nullable(),
});
export type AppointmentDictationContext = z.infer<typeof appointmentDictationSchema>;
export type AppointmentEntryMode = "encounter" | "dictation";

export const encounterAppointmentPlanSchema = z.object({
  actor_id: z.string().guid(),
  pet_id: z.string().guid(),
  encounter_id: z.string().guid(),
  appointment_id: z.string().guid(),
  appointment_version: z.number().int().positive(),
  actionable: z.boolean(),
  planned_procedures: z.array(z.object({
    id: z.string().guid(), name: z.string().trim().min(1).max(200),
    version: z.number().int().min(1).max(2147483647),
  }).strict()).min(1).max(12).refine((rows) => new Set(rows.map((row) => row.id.toLowerCase())).size === rows.length),
}).strict();

export function appointmentDictationHref(petId: string, appointmentId: string) {
  return `${patientHref(encodeURIComponent(petId), "medical", "soap")}&dictation_appointment=${encodeURIComponent(appointmentId)}`;
}
export function appointmentEncounterHref(petId: string, appointmentId: string) {
  return `${patientHref(encodeURIComponent(petId), "medical", "soap")}&encounter_appointment=${encodeURIComponent(appointmentId)}`;
}
export function appointmentDictationBlocked(context: AppointmentDictationContext, mode: AppointmentEntryMode = "dictation"): string | null {
  if (context.context_changed) return "This appointment changed after its encounter was linked. Review the original encounter from Medical before continuing.";
  if (!context.eligible) return "An active patient and a booked or confirmed appointment are required. A completed appointment can only reopen its existing encounter.";
  if (context.encounter_status === "signed" && mode === "dictation") return "This appointment’s encounter is signed. Review it from Medical; recordings cannot change a signed record.";
  return null;
}
