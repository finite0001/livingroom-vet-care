import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { CareMessageTemplate } from "@/hub/features/care-reminders/model";
import { reminderSources } from "@/hub/features/care-reminders/reminder-sources";
import { deliveryWindows, saveCareAction } from "@/hub/features/care-plans/api";
import { readPracticeReminders, saveReminderAction } from "@/hub/features/billing/reminders/api";
import { refreshClinicSettings } from "@/shared/clinic-settings-api";
import type { ReminderDeliveryStatus } from "@/shared/clinic-settings-schemas";

type Policies = Awaited<ReturnType<typeof readCarePolicies>>;
type InvoicePolicy = Awaited<ReturnType<typeof readPracticeReminders>>["policy"];
type DeliveryWindow = Awaited<ReturnType<typeof deliveryWindows>>[number];

/** One stopped reminder, with exactly what an administrator must read before approving it again. */
export interface StoppedReminder {
  status: ReminderDeliveryStatus;
  /** Changes whenever anything being approved changes, so a tick never carries over to different words. */
  key: string;
  /** What will be sent, in reading order. */
  words: { label: string; text: string }[];
  /** Set for visits: the location this wording must suit. */
  location?: string;
  /** Why it cannot be approved here, when the saved wording itself needs work. */
  blocked?: string;
  approve: (actor: string, attemptId: string) => Promise<void>;
}

async function readCarePolicies() {
  const { data, error } = await supabase.from("reminder_automation_policies").select("*").limit(15);
  if (error) throw error;
  return data;
}
async function readTemplates(): Promise<CareMessageTemplate[]> {
  const { data, error } = await supabase.from("care_message_templates").select("*");
  if (error) throw error;
  return data;
}
async function readActiveStaff(ids: string[]) {
  const { data, error } = await supabase.from("profiles").select("id").eq("is_active", true).in("id", ids);
  if (error) throw error;
  return new Set(data.map((row) => row.id));
}

/** Read what each stopped reminder says now. Approving uses these exact versions, so a later edit is refused. */
export async function readStoppedReminders(actor: string, statuses: ReminderDeliveryStatus[]): Promise<StoppedReminder[]> {
  const stopped = statuses.filter((item) => item.status.startsWith("stopped"));
  if (!stopped.length) return [];
  const care = stopped.some((item) => item.source_kind !== "invoice");
  const invoice = stopped.some((item) => item.source_kind === "invoice");
  const [policies, templates, windows, invoicePolicy] = await Promise.all([
    care ? readCarePolicies() : [], care ? readTemplates() : [],
    stopped.some((item) => item.source_kind === "care_plan") ? deliveryWindows() : [],
    invoice ? readPracticeReminders(actor).then((practice) => practice.policy) : null,
  ]);
  const active = care ? await readActiveStaff(templates.map((template) => template.updated_by)) : new Set<string>();
  return stopped.map((status) => status.source_kind === "invoice"
    ? invoiceReminder(status, invoicePolicy) : careReminder(status, policies, templates, windows, active));
}

function invoiceReminder(status: ReminderDeliveryStatus, policy: InvoicePolicy): StoppedReminder {
  const definition = policy?.definition;
  return {
    status, key: `invoice:${policy?.version}`,
    words: definition ? [
      { label: "When", text: `${definition.offset_days.join(", ")} days after the invoice is due` },
      { label: "Email subject", text: definition.email_subject },
      { label: "Email", text: definition.email_body },
      { label: "Text", text: definition.sms_body },
      { label: "Clients contact", text: definition.practice_contact },
    ] : [],
    blocked: policy?.id === status.policy_id ? undefined : "These settings changed. Check the list again.",
    approve: async (actor, attemptId) => {
      await saveReminderAction({ id: attemptId, actor, kind: "policy", request: { expected_version: policy!.version, definition: definition! } });
    },
  };
}

function careReminder(status: ReminderDeliveryStatus, policies: Policies, templates: CareMessageTemplate[], windows: DeliveryWindow[], active: Set<string>): StoppedReminder {
  const policy = policies.find((item) => item.id === status.policy_id);
  const template = templates.find((item) => item.id === policy?.message_template_id);
  const window = windows.find((item) => item.policy_id === status.policy_id);
  const location = reminderSources.find((source) => source.value === status.source_kind)?.mode;
  const usable = policy && template?.active && template.channel.toUpperCase() === policy.channel
    && (!location || template.body.includes("{{care_name}}")) && (status.source_kind !== "care_plan" || window);
  return {
    status, location,
    key: `${status.policy_id}:${policy?.version}:${template?.id}:${template?.version}`,
    words: template ? [
      ...(policy?.channel === "EMAIL" ? [{ label: "Email subject", text: policy.subject }] : []),
      { label: policy?.channel === "EMAIL" ? "Email" : "Text", text: template.body },
    ] : [],
    blocked: usable ? undefined : "This wording was retired or no longer fits. Choose new wording under Care reminders.",
    approve: async (actor, attemptId) => {
      const note = [location && `I verified the wording for a ${location}.`, "Read and approved again."].filter(Boolean).join(" ");
      let version = template!.version;
      // Except for visits, the sending check also needs the wording's last editor to be active. Saving the
      // same words again puts this administrator's name on them.
      if (!location && (status.status === "stopped_wording_editor_inactive" || !active.has(template!.updated_by))) {
        const { data, error } = await supabase.rpc("save_care_message_template", {
          p_id: template!.id, p_expected_version: version, p_name: template!.name, p_channel: template!.channel,
          p_days_before: template!.days_before, p_body: template!.body, p_active: true, p_review_note: note,
        });
        if (error) throw error;
        version = (data as { version: number }).version;
      }
      if (status.source_kind === "care_plan") {
        await saveCareAction(attemptId, {
          kind: "delivery_policy", entityId: policy!.id, petId: null, expectedVersion: policy!.version,
          values: {
            channel: policy!.channel as "EMAIL" | "SMS", message_template_id: template!.id, message_template_version: version,
            subject: policy!.subject, enabled: true, review_note: note, start_minute: window!.start_minute, end_minute: window!.end_minute,
          },
        });
        return;
      }
      const { error } = await supabase.rpc("save_reminder_automation_policy", {
        p_id: policy!.id, p_expected_version: policy!.version, p_source_kind: policy!.source_kind, p_channel: policy!.channel,
        p_message_template_id: template!.id, p_message_template_version: version, p_subject: policy!.subject,
        p_enabled: true, p_review_note: note,
      });
      if (error) throw error;
    },
  };
}

/** Every screen that shows a reminder's approval or wording. */
export const refreshReminderApprovals = (cache: QueryClient) => Promise.all([
  refreshClinicSettings(cache),
  ...["reminder-delivery-policies", "care-message-templates", "recurring-care-delivery", "invoice-reminder-practice", "invoice-reminders", "daily-communications"]
    .map((key) => cache.invalidateQueries({ queryKey: [key] })),
]);
