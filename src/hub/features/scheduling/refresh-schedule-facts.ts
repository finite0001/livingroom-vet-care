import type { QueryClient } from "@tanstack/react-query";
/**
 * The one refresh after any visit, task or ticket change, so every screen that
 * shows it updates. Add a new key here, not at the place that saves.
 * Never replaces a mounted clinical draft.
 */
export function refreshScheduleFacts(
  cache: QueryClient,
  actorId: string,
  petId?: string | null,
  clientId?: string,
) {
  for (const queryKey of [
    ["schedule"],
    ["care-appointment-reminders"],
    ["saved-appointment-reminders", actorId],
    ["encounter-appointment-reminder-review", actorId],
    ["operational", actorId],
    ["today"],
    ["tickets"],
    ["ticket"],
    ["next-visits"],
    ...(clientId
      ? [
          ["related-pet-visits", actorId, clientId],
          ["household-360", actorId, clientId],
          ["timeline-360", actorId, "household", clientId],
        ]
      : []),
    ...(petId
      ? [
          ["patient-360", actorId, petId],
          ["timeline-360", actorId, "patient", petId],
        ]
      : []),
  ]) {
    void cache.invalidateQueries({ queryKey });
  }
}
