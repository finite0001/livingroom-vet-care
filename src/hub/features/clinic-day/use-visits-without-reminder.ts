import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hub/contexts/auth-context";
import { notInstalled } from "@/shared/clinic-settings-api";
import { readVisitsWithoutReminder } from "./api";

/** Coming visits whose reminder cannot go out. Home and the visit read this one answer. */
export function useVisitsWithoutReminder() {
  const actor = useAuth().session?.user.id;
  return useQuery({
    // Under "today", so every visit, message or consent save refreshes it.
    queryKey: ["today", "visits-without-reminder", actor],
    enabled: !!actor,
    staleTime: 15_000,
    refetchInterval: 60_000,
    queryFn: () => readVisitsWithoutReminder(actor!),
    retry: (failures, error) => !notInstalled(error) && failures < 1,
  });
}
