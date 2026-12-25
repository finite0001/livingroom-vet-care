import { denverDayStart, denverLocal, shiftDay } from "../../scheduling/time.ts";

const maximum = 31 * 86400000;
export interface ReportRange { readonly from_at: string; readonly to_at: string }
/** Today in Boulder, for the date limits on the form. */
export function reportToday(now: Date): string { return denverLocal(now).slice(0, 10); }
/**
 * Whole Boulder days, both included, as the exact half-open range that is sent.
 * Today has not ended, so a report through today stops at `now`.
 */
export function reportRange(fromDay: string, throughDay: string, now: Date): ReportRange {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDay) || !/^\d{4}-\d{2}-\d{2}$/.test(throughDay)) throw new Error("Choose the first and last day.");
  if (throughDay > reportToday(now)) throw new Error("The last day cannot be in the future.");
  if (fromDay > throughDay) throw new Error("The first day must be on or before the last day.");
  const from_at = denverDayStart(fromDay), end = denverDayStart(shiftDay(throughDay, 1));
  const to_at = Date.parse(end) > now.getTime() ? now.toISOString() : end, length = Date.parse(to_at) - Date.parse(from_at);
  if (length <= 0) throw new Error("Today has only just begun. Choose an earlier first day.");
  if (length > maximum) throw new Error(length <= maximum + 3600000
    ? "Those days include the night the clocks went back, which makes them one hour longer than the 31-day limit. Choose one day fewer."
    : "A report can cover up to 31 days. Choose fewer days.");
  return { from_at, to_at };
}
