import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import type { ClinicDetails } from "./clinic-details";
import { reloadClinicDetails } from "./clinic-details-store";
import {
  clinicDetailsRecordSchema, clinicDetailsVersionSchema, pricePermissionsSchema, pricePermissionVersionSchema,
  recordsSignerVersionSchema, recordsSignoffEntrySchema, recordsSignoffSchema, reminderDeliveryStatusSchema, staffDepartureSchema,
  staffRoleMismatchesSchema,
  type RecordsSignoffAction,
} from "./clinic-settings-schemas";

/** Every screen that shows a clinic setting keeps its query under this key. */
export const clinicSettingsKey = ["clinic-settings"] as const;

/** Call after any clinic settings save. One call refreshes every open screen. */
export const refreshClinicSettings = (client: QueryClient) =>
  Promise.all([reloadClinicDetails(), client.invalidateQueries({ queryKey: clinicSettingsKey })]);

export const errorCode = (error: unknown) =>
  error && typeof error === "object" && "code" in error ? String(error.code) : "";

/** True when the database does not have Clinic settings yet, so screens keep working as they did before it. */
export const notInstalled = (error: unknown) => errorCode(error) === "PGRST202";

async function rpc(call: PromiseLike<{ data: unknown; error: unknown }>): Promise<unknown> {
  const { data, error } = await call;
  if (error) throw error;
  return data;
}

export const readClinicDetails = async (actor: string) =>
  clinicDetailsRecordSchema.parse(await rpc(supabase.rpc("read_clinic_details", { p_actor_id: actor })));

export interface ClinicDetailsSave {
  /** Keep the same id when retrying, so a lost reply cannot save twice. */
  id: string;
  expectedVersion: number;
  definition: ClinicDetails;
  reason: string;
}
/** Throws code PT409 when someone else saved first. */
export const saveClinicDetails = async (actor: string, save: ClinicDetailsSave) =>
  clinicDetailsVersionSchema.parse(await rpc(supabase.rpc("save_clinic_details", {
    p_actor_id: actor, p_id: save.id, p_expected_version: save.expectedVersion,
    p_definition: save.definition as unknown as Json, p_reason: save.reason,
  })));

export const readPricePermissions = async (actor: string) =>
  pricePermissionsSchema.parse(await rpc(supabase.rpc("read_price_permissions", { p_actor_id: actor })));

export interface PricePermissionSave {
  id: string;
  staffId: string;
  expectedVersion: number;
  granted: boolean;
  reason: string;
}
export const savePricePermission = async (actor: string, save: PricePermissionSave) =>
  pricePermissionVersionSchema.parse(await rpc(supabase.rpc("save_price_permission", {
    p_actor_id: actor, p_id: save.id, p_staff_id: save.staffId, p_expected_version: save.expectedVersion,
    p_granted: save.granted, p_reason: save.reason,
  })));

export const readRecordsSignoff = async (actor: string) =>
  recordsSignoffSchema.parse(await rpc(supabase.rpc("read_record_release_signoff", { p_actor_id: actor })));

export interface RecordsSignoffSave {
  id: string;
  expectedVersion: number;
  action: RecordsSignoffAction;
  formVersion: number;
  note: string;
}
export const saveRecordsSignoff = async (actor: string, save: RecordsSignoffSave) =>
  recordsSignoffEntrySchema.parse(await rpc(supabase.rpc("save_record_release_signoff", {
    p_actor_id: actor, p_id: save.id, p_expected_version: save.expectedVersion,
    p_action: save.action, p_form_version: save.formVersion, p_note: save.note,
  })));

export interface RecordsSignerSave {
  id: string;
  staffId: string;
  expectedVersion: number;
  named: boolean;
  reason: string;
}
export const saveRecordsSigner = async (actor: string, save: RecordsSignerSave) =>
  recordsSignerVersionSchema.parse(await rpc(supabase.rpc("save_record_release_signer", {
    p_actor_id: actor, p_id: save.id, p_staff_id: save.staffId, p_expected_version: save.expectedVersion,
    p_named: save.named, p_reason: save.reason,
  })));

export const readReminderDeliveryStatus = async (actor: string) =>
  reminderDeliveryStatusSchema.parse(await rpc(supabase.rpc("read_reminder_delivery_status", { p_actor_id: actor })));

/** People whose saved access differs from the role shown for them. */
export const readStaffRoleMismatches = async (actor: string) =>
  staffRoleMismatchesSchema.parse(await rpc(supabase.rpc("read_staff_role_mismatches", { p_actor_id: actor })));

export const readStaffDeparture = async (actor: string, staffId: string) =>
  staffDepartureSchema.parse(await rpc(supabase.rpc("read_staff_departure", { p_actor_id: actor, p_staff_id: staffId })));
