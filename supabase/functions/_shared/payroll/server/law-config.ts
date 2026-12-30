// Two choices of ours for the yearly tax-law check. Neither is a legal deadline
// or has any legal meaning; change them freely.

/**
 * Month and day, in the year before, when the "Ready for <year>" list opens.
 * October is when the first of next year's values are published and when the
 * watcher (.github/workflows/tax-watch.yml) starts running weekly.
 */
export const CHECKLIST_OPENS_ON = "10-01";

/** Days someone has to review a change that can take effect mid-year before paydays are stopped. */
export const LAW_REVIEW_GRACE_DAYS = 14;
