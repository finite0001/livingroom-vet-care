import { stoppedReasons } from "./reminder-names";
import { useReminderStatus } from "./use-reminder-status";

interface ReminderStatusNoteProps { policyId: string }

/** Beside a reminder that reads "enabled": says so when it is not actually sending. */
export function ReminderStatusNote({ policyId }: ReminderStatusNoteProps) {
  const status = useReminderStatus().data?.find((item) => item.policy_id === policyId);
  const reason = status && stoppedReasons[status.status];
  return reason ? <p className="text-sm font-medium text-destructive">{reason}</p> : null;
}
