import { reminderSources } from "../care-reminders/reminder-sources.ts";

const extra: Record<string, string> = { care_plan: "Recurring care", invoice: "Unpaid invoices" };
const channels: Record<string, string> = { EMAIL: "email", SMS: "text" };

interface NamedReminder { source_kind: string; channel: string | null }
/** "Vaccines by email". Invoice reminders choose a channel per invoice, so they name none. */
export function reminderName({ source_kind, channel }: NamedReminder) {
  const label = extra[source_kind] ?? reminderSources.find((source) => source.value === source_kind)?.label ?? source_kind;
  return channel ? `${label} by ${channels[channel] ?? channel.toLowerCase()}` : label;
}

/** One sentence for each reason a reminder that is turned on does not send. */
export const stoppedReasons: Record<string, string> = {
  stopped_approver_inactive: "Stopped: approver no longer active",
  stopped_wording_changed: "Stopped: the wording changed after it was approved",
  stopped_wording_editor_inactive: "Stopped: the person who wrote the wording is no longer active",
};
