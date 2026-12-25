import type { QueryClient } from "@tanstack/react-query";

/** Every saved read that shows staff names, roles, hours or leave. */
const staffQueryKeys = [
  "time-clock",
  "workforce",
  "staff-people",
  "admin-staff",
  "admin-metrics",
  "profiles",
  "service-clinicians",
  "refill-assignee-search",
  // Price permissions and reminder approvals depend on who is active.
  "clinic-settings",
];

/** Call after any confirmed clock, leave, pay or staff-account change. */
export function refreshStaffFacts(cache: QueryClient) {
  return Promise.all(
    staffQueryKeys.map((key) => cache.invalidateQueries({ queryKey: [key] })),
  );
}
