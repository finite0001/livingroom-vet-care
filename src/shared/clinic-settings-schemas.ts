import { z } from "zod";
import { clinicDetailsSchema, type ClinicDetails } from "./clinic-details.ts";

export interface ClinicDetailsVersion {
  id: string;
  version: number;
  definition: ClinicDetails;
  /** Null only for the starting details, which no person entered. */
  actor_id: string | null;
  actor_name: string;
  reason: string;
  created_at: string;
}
export interface ClinicDetailsRecord { current: ClinicDetailsVersion; history: ClinicDetailsVersion[] }

export type RecordsSignoffAction = "signed" | "withdrawn";
export interface RecordsSignoffEntry {
  id: string;
  version: number;
  action: RecordsSignoffAction;
  form_version: number;
  note: string;
  actor_id: string;
  actor_name: string;
  created_at: string;
}
export interface RecordsSigner {
  id: string;
  name: string;
  active: boolean;
  veterinarian: boolean;
  named: boolean;
  /** Zero when no one has decided yet. Send it back as the expected version. */
  version: number;
  history: { id: string; named: boolean; reason: string; changed_at: string; changed_by: string }[];
}
export interface RecordsSignerVersion { id: string; staff_id: string; version: number; named: boolean; reason: string; changed_at: string }
export interface RecordsSignoff {
  /** The newest package form, which is what a new sign-off covers. */
  form_version: number;
  state: "never" | "signed" | "withdrawn" | "older_form" | "later";
  signed_by: string | null;
  signed_at: string | null;
  signed_form_version: number | null;
  note: string | null;
  /** Zero before the first sign-off. Send it back as the expected version. */
  version: number;
  can_sign: boolean;
  can_withdraw: boolean;
  signers: string[];
  /** False when the last signer may no longer sign. The sign-off still counts. */
  signer_current: boolean | null;
  /** Only an administrator gets the list. */
  staff: RecordsSigner[] | null;
  history: RecordsSignoffEntry[];
}

export interface PriceStaff {
  id: string;
  name: string;
  active: boolean;
  admin: boolean;
  granted: boolean;
  /** Zero when no one has decided yet. Send it back as the expected version. */
  version: number;
  reason: string | null;
  changed_at: string | null;
  changed_by: string | null;
}
/** Everyone gets their own answer; only an administrator gets the list. */
export interface PricePermissions { can_change_prices: boolean; staff: PriceStaff[] | null }
export interface PricePermissionVersion {
  id: string;
  staff_id: string;
  version: number;
  granted: boolean;
  reason: string;
  changed_at: string;
}

export type ReminderStatus =
  | "off" | "on" | "stopped_approver_inactive" | "stopped_wording_changed" | "stopped_wording_editor_inactive";
export interface ReminderDeliveryStatus {
  policy_id: string;
  source_kind: string;
  /** Null for invoice reminders, which choose a channel per invoice. */
  channel: string | null;
  status: ReminderStatus;
  approved_by: string;
  approved_by_name: string | null;
}

export interface StaffDeparture {
  staff: { id: string; name: string; active: boolean };
  reminder_approvals: { policy_id: string; source_kind: string; channel: string | null }[];
  reminder_wording: { template_id: string; name: string; channel: string; in_use: boolean }[];
  /** Every future visit is counted; `next` lists the first 20. */
  visits_assigned: { count: number; next: { id: string; scheduled_at: string; visit_type: string }[] };
  visits_last_saved: number;
  care_reminders: number;
  invoice_reminders: number;
  queued_messages: number;
  active_seals: number;
  /** Links already sent to clients that stop opening. Forms include signed ones for unfinished visits. */
  secure_links: { documents: number; payments: number; estimates: number; forms: number };
  price_permission: boolean;
}

// Without strict null checks Zod marks nullable fields optional, so the types are stated here.
const count = z.number().int().nonnegative();
const id = z.string().min(1);

export const clinicDetailsVersionSchema = z.strictObject({
  id, version: z.number().int().positive(), definition: clinicDetailsSchema,
  actor_id: id.nullable(), actor_name: z.string(), reason: z.string(), created_at: z.string(),
}) as z.ZodType<ClinicDetailsVersion>;
export const clinicDetailsRecordSchema = z.strictObject({
  current: clinicDetailsVersionSchema, history: z.array(clinicDetailsVersionSchema),
}) as z.ZodType<ClinicDetailsRecord>;
export const pricePermissionsSchema = z.strictObject({
  can_change_prices: z.boolean(),
  staff: z.array(z.strictObject({
    id, name: z.string(), active: z.boolean(), admin: z.boolean(), granted: z.boolean(), version: count,
    reason: z.string().nullable(), changed_at: z.string().nullable(), changed_by: z.string().nullable(),
  })).nullable(),
}) as z.ZodType<PricePermissions>;
export const pricePermissionVersionSchema: z.ZodType<PricePermissionVersion> = z.strictObject({
  id, staff_id: id, version: z.number().int().positive(), granted: z.boolean(), reason: z.string(), changed_at: z.string(),
});
export const reminderDeliveryStatusSchema = z.array(z.strictObject({
  policy_id: id, source_kind: z.string(), channel: z.string().nullable(),
  status: z.enum(["off", "on", "stopped_approver_inactive", "stopped_wording_changed", "stopped_wording_editor_inactive"]),
  approved_by: id, approved_by_name: z.string().nullable(),
})) as z.ZodType<ReminderDeliveryStatus[]>;
export const staffDepartureSchema = z.strictObject({
  staff: z.strictObject({ id, name: z.string(), active: z.boolean() }),
  reminder_approvals: z.array(z.strictObject({ policy_id: id, source_kind: z.string(), channel: z.string().nullable() })),
  reminder_wording: z.array(z.strictObject({ template_id: id, name: z.string(), channel: z.string(), in_use: z.boolean() })),
  visits_assigned: z.strictObject({
    count, next: z.array(z.strictObject({ id, scheduled_at: z.string(), visit_type: z.string() })),
  }),
  visits_last_saved: count, care_reminders: count, invoice_reminders: count, queued_messages: count, active_seals: count,
  secure_links: z.strictObject({ documents: count, payments: count, estimates: count, forms: count }),
  price_permission: z.boolean(),
}) as z.ZodType<StaffDeparture>;

export const staffRoleMismatchesSchema = z.array(z.object({ id: z.string(), saved_roles: z.array(z.enum(["ADMIN", "DVM", "TECH", "STAFF"])) }));

export const recordsSignoffEntrySchema = z.strictObject({
  id, version: z.number().int().positive(), action: z.enum(["signed", "withdrawn"]), form_version: z.number().int().positive(),
  note: z.string(), actor_id: id, actor_name: z.string(), created_at: z.string(),
}) as z.ZodType<RecordsSignoffEntry>;
export const recordsSignerVersionSchema = z.strictObject({
  id, staff_id: id, version: z.number().int().positive(), named: z.boolean(), reason: z.string(), changed_at: z.string(),
}) as z.ZodType<RecordsSignerVersion>;
export const recordsSignoffSchema = z.strictObject({
  form_version: z.number().int().positive(), state: z.enum(["never", "signed", "withdrawn", "older_form", "later"]),
  signed_by: z.string().nullable(), signed_at: z.string().nullable(), signed_form_version: z.number().int().nullable(), note: z.string().nullable(),
  version: count, can_sign: z.boolean(), can_withdraw: z.boolean(), signers: z.array(z.string()), history: z.array(recordsSignoffEntrySchema),
  signer_current: z.boolean().nullable(),
  staff: z.array(z.strictObject({
    id, name: z.string(), active: z.boolean(), veterinarian: z.boolean(), named: z.boolean(), version: count,
    history: z.array(z.strictObject({ id, named: z.boolean(), reason: z.string(), changed_at: z.string(), changed_by: z.string() })),
  })).nullable(),
}) as z.ZodType<RecordsSignoff>;
