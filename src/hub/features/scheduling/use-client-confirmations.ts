import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { useAuth } from "@/hub/contexts/auth-context";
import { refreshScheduleFacts } from "./refresh-schedule-facts";
import { currentConfirmations, type ClientConfirmation } from "./client-confirmation";

/** What clients told us about their booked visits. Separate from check-in on purpose. */
export function useClientConfirmations(visits: Tables<"appointments">[]) {
  const ids = visits.filter((visit) => visit.status === "SCHEDULED").map((visit) => visit.id);
  return useQuery({
    // Under "schedule" so every booking change refreshes it.
    queryKey: ["schedule", "client-confirmations", ids],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("appointment_client_confirmations")
        .select("appointment_id,version,confirmed,method,recorded_at,profiles(full_name)")
        .in("appointment_id", ids)
        .order("version", { ascending: false });
      if (error) throw error;
      return currentConfirmations(data);
    },
  });
}

interface ConfirmationChange {
  visit: Tables<"appointments">;
  current: ClientConfirmation | undefined;
  /** Leave out to undo. */
  method?: string;
}

export function useRecordClientConfirmation(onSaved: () => void) {
  const { session } = useAuth();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async ({ visit, current, method }: ConfirmationChange) => {
      const actor = session?.user.id;
      if (!actor) throw new Error("Sign in before updating the schedule.");
      const { error } = await supabase.rpc("record_client_confirmation", {
        p_actor_id: actor,
        p_appointment_id: visit.id,
        p_expected_version: visit.version,
        p_confirmation_version: current?.version ?? 0,
        p_confirmed: method !== undefined,
        p_method: method,
      });
      if (error) throw error;
    },
    onSuccess: (_data, { method }) => {
      toast.success(method === undefined ? "Client confirmation undone" : "Client confirmed");
      onSaved();
    },
    onError: (error: { code?: string; message?: string }) =>
      toast.error(error.code === "PT409"
        ? "This visit changed. Review it and try again."
        : (error.message ?? "Couldn't save. Refresh before trying again.")),
    onSettled: (_data, _error, { visit }) =>
      refreshScheduleFacts(cache, session?.user.id ?? "", visit.pet_id, visit.client_id),
  });
}
