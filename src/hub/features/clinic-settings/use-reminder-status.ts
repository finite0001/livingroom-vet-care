import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hub/contexts/auth-context";
import { clinicSettingsKey, notInstalled, readReminderDeliveryStatus } from "@/shared/clinic-settings-api";

/** Why each automatic reminder is or is not running, as the sending check sees it. */
export function useReminderStatus(enabled = true) {
  const { session } = useAuth();
  const actor = session?.user.id ?? "";
  return useQuery({
    queryKey: [...clinicSettingsKey, "reminder-status", actor],
    queryFn: () => readReminderDeliveryStatus(actor),
    enabled: enabled && Boolean(actor),
    retry: (count, error) => !notInstalled(error) && count < 2,
  });
}
