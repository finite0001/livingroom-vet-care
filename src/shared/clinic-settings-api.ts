import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { ClinicDetails } from "./clinic-details";
import {
  clinicDetailsRecordSchema, clinicDetailsVersionSchema, pricePermissionsSchema, pricePermissionVersionSchema,
  reminderDeliveryStatusSchema, staffDepartureSchema,
} from "./clinic-settings-schemas";

/** Every screen that shows a clinic setting keeps its query under this key. */
export const clinicSettingsKey = ["clinic-settings"] as const;

/** Call after any clinic settings save. One call refreshes every open screen. */
export const refreshClinicSettings = (client: QueryClient) =>
  client.invalidateQueries({ queryKey: clinicSettingsKey });

// Replace with supabase.rpc once types.ts is generated from the migrated database.
interface ClinicRpc {
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}
export async function clinicRpc(name: string, args?: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await (supabase as unknown as ClinicRpc).rpc(name, args);
  if (error) throw error;
  return data;
}

export const readClinicDetails = async (actor: string) =>
  clinicDetailsRecordSchema.parse(await clinicRpc("read_clinic_details", { p_actor_id: actor }));

export interface ClinicDetailsSave {
  /** Keep the same id when retrying, so a lost reply cannot save twice. */
  id: string;
  expectedVersion: number;
  definition: ClinicDetails;
  reason: string;
}
/** Throws code PT409 when someone else saved first. */
export const saveClinicDetails = async (actor: string, save: ClinicDetailsSave) =>
  clinicDetailsVersionSchema.parse(await clinicRpc("save_clinic_details", {
    p_actor_id: actor, p_id: save.id, p_expected_version: save.expectedVersion,
    p_definition: save.definition, p_reason: save.reason,
  }));

export const readPricePermissions = async (actor: string) =>
  pricePermissionsSchema.parse(await clinicRpc("read_price_permissions", { p_actor_id: actor }));

export interface PricePermissionSave {
  id: string;
  staffId: string;
  expectedVersion: number;
  granted: boolean;
  reason: string;
}
export const savePricePermission = async (actor: string, save: PricePermissionSave) =>
  pricePermissionVersionSchema.parse(await clinicRpc("save_price_permission", {
    p_actor_id: actor, p_id: save.id, p_staff_id: save.staffId, p_expected_version: save.expectedVersion,
    p_granted: save.granted, p_reason: save.reason,
  }));

export const readReminderDeliveryStatus = async (actor: string) =>
  reminderDeliveryStatusSchema.parse(await clinicRpc("read_reminder_delivery_status", { p_actor_id: actor }));

export const readStaffDeparture = async (actor: string, staffId: string) =>
  staffDepartureSchema.parse(await clinicRpc("read_staff_departure", { p_actor_id: actor, p_staff_id: staffId }));
