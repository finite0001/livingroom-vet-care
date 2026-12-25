import type { QueryClient } from "@tanstack/react-query";

/**
 * The one refresh for "something on this patient's record was saved".
 *
 * Every clinical save calls this, so the sticky header, next steps, timeline
 * and record-release choices always agree. Add a query here, not in a screen.
 * Call only after a confirmed or recovered change, never from a query loader.
 */
export function patientRecordChanged(cache: QueryClient, petId?: string) {
  // Not awaited, so a slow summary never holds back a save confirmation.
  for (const key of ["patient-360", "household-360", "timeline-360", "today", "native-refills", "prescription-allowance"])
    void cache.invalidateQueries({ queryKey: [key] });
  // Shared chart/stock mutations can carry only a record ID. Invalidate all
  // mounted patient release queries when their patient cannot be inferred.
  const scope = petId ? [petId] : [];
  return Promise.all(
    ["release-candidates-v9", "release-candidates-v10", "release-candidates-v11", "release-candidates-v13", "patient-record-releases"]
      .map((key) => cache.invalidateQueries({ queryKey: [key, ...scope] })),
  );
}
