/** Shown with a link to the sign-off in Clinic settings. */
export const signoffMissing =
  "The practice has not signed off its records-release form and steps yet, so nobody can confirm this package. Your account is fine. A named veterinarian needs to sign it off, then try again.";

/** Plain words for a refused or unconfirmed records-request save. */
export function requestActionError(error: unknown): string {
  const code =
    error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "";
  if (code === "PT409")
    return "The saved record or selected source changed. Your draft is retained; reload and review the latest record.";
  const message = error && typeof error === "object" && "message" in error ? String(error.message) : "";
  if (code === "42501" && /release (acceptance|form and workflow)/i.test(message))
    return signoffMissing;
  if (code === "42501")
    return "Your current account cannot make this change. Keep your draft and review your access.";
  if (code === "23505")
    return "This conflicts with saved work. Reload and review the existing record.";
  if (code === "23514" && /^No eligible sources/.test(message))
    return "This pet's chart has nothing to send for the records asked for. Choose Edit request to change what to include, or cancel the request.";
  if (code === "23514")
    return "Review the selected source, calendar dates and rationale before saving.";
  return "Could not confirm the save. Keep this review unchanged and retry it, or check its saved action.";
}
