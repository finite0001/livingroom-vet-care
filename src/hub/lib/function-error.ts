/**
 * The message a server function sent back. Supabase only says "non-2xx status code"
 * and leaves the function's own explanation in the response.
 */
export async function functionErrorMessage(error: unknown, fallback: string): Promise<string> {
  const response = error && typeof error === "object" && "context" in error ? error.context : null;
  if (!(response instanceof Response)) return fallback;
  try {
    const body: unknown = await response.clone().json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string" && body.error.trim())
      return body.error;
  } catch {
    /* The body was not readable; use the plain fallback. */
  }
  return fallback;
}
