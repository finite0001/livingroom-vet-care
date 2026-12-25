/** The one place that turns a failure into words for staff. */

function parts(error: unknown): { message: string; code: string } {
  if (!error || typeof error !== "object") return { message: typeof error === "string" ? error : "", code: "" };
  const { message, code } = error as { message?: unknown; code?: unknown };
  // The Supabase client puts the error's class name in front of a refused request.
  return { message: String(message ?? "").replace(/^(?:TypeError|Error): /, ""), code: String(code ?? "") };
}

const connection = /failed to fetch|load failed|networkerror|network|fetch failed|timeout|timed out|connection/i;
const technical = /violates|constraint|schema cache|does not exist|duplicate key|null value|syntax|JWT|PGRST|permission denied|row-level security|invalid input|statement|deadlock|serializ|undefined|is not a function|JSON|unexpected token|cannot read|upstream|gateway|internal server/i;

/** Codes our own database functions use for sentences written for staff. */
const written = /^(PT\d{3}|P0001|P0002|22023|23503|23505|23514|23P01|28000|40001|42501|55000)$/;
/** Refused in this browser before it was sent. See staffFetch. */
const neverSent = /^Not sent\./;

/** No answer came back, so the change may or may not have been saved. */
export function outcomeUnknown(error: unknown): boolean {
  const { message, code } = parts(error);
  if (code || neverSent.test(message)) return false;
  // Our own checks throw errors or send a code. Anything else is the server failing.
  if (!(error instanceof Error)) return true;
  return !message || connection.test(message) || /upstream|gateway|internal server/i.test(message);
}

interface Words {
  /** What the person was doing, as in "check in this visit". */
  action: string;
  /** Where to look to see whether it worked, as in "the schedule". */
  check: string;
}
export function plainError(error: unknown, { action, check }: Words): string {
  const { message, code } = parts(error);
  if (outcomeUnknown(error)) return `We couldn't confirm that. It may have saved. Check ${check} before you try again.`;
  if (code === "PT409" && !message) return `This changed while you were working. Check ${check}, then try again.`;
  if (/^(PGRST30[0-3])$/.test(code)) return "Your sign-in needs to be renewed. Sign in again, then try once more.";
  if (/permission denied|row-level security/i.test(message)) return `Your account can't ${action}. Ask an administrator.`;
  if ((code && !written.test(code)) || technical.test(message) || !message) return `We couldn't ${action}. Nothing was changed. Try again, and tell an administrator if it keeps happening.`;
  return message;
}

/** A page of the app could not load because a newer version replaced it. */
export function appWasUpdated(error: unknown): boolean {
  return /dynamically imported module|importing a module script|error loading dynamically|ChunkLoadError|preload CSS/i.test(parts(error).message + (error instanceof Error ? error.name : ""));
}
