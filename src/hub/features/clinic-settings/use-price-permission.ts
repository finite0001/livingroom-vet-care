import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hub/contexts/auth-context";
import { isAdministrator } from "@/hub/lib/roles";
import { clinicSettingsKey, notInstalled, readPricePermissions } from "@/shared/clinic-settings-api";

/** Who may change prices. The server decides on every save; screens use this to explain it first. */
export function usePricePermissions() {
  const { session } = useAuth();
  const actor = session?.user.id ?? "";
  return useQuery({
    queryKey: [...clinicSettingsKey, "prices", actor],
    queryFn: () => readPricePermissions(actor),
    enabled: Boolean(actor),
    retry: (count, error) => !notInstalled(error) && count < 2,
  });
}

/** True when price fields should be read only for this person. */
export function usePriceLocked(): boolean {
  const { hasRole } = useAuth();
  const permissions = usePricePermissions();
  if (isAdministrator(hasRole)) return false;
  // Before the settings migration the server had no price rule, so neither does the screen.
  if (notInstalled(permissions.error)) return false;
  return !permissions.data?.can_change_prices;
}
