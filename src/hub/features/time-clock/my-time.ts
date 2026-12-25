import { activeNavItem } from "../../components/layout/nav-items.ts";
import { LONG_SHIFT_HOURS } from "../../lib/staff-settings.ts";

/** The clock and the timesheet are one page; its name comes from the menu. */
export const myTimeName = activeNavItem("/hub/time")?.label ?? "My time";

export function isLikelyForgotten(elapsedSeconds: number): boolean {
  return elapsedSeconds > LONG_SHIFT_HOURS * 3600;
}

/** The correction form, filled in with a shift when one is given. */
export function fixTimeHref(entryId?: string): string {
  return `/hub/team/time-off?tab=time${entryId ? `&fix=${encodeURIComponent(entryId)}` : ""}`;
}
