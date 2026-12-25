import type { QueryClient } from "@tanstack/react-query";

/** Call after any text-consent save, so messages, visits and Home agree on who can be texted. */
export function refreshConsent(cache: QueryClient) {
  return Promise.all(
    ["sms-consent", "website-inquiries", "today", "saved-appointment-reminders", "household-360", "patient-360"]
      .map((key) => cache.invalidateQueries({ queryKey: [key] })),
  );
}
