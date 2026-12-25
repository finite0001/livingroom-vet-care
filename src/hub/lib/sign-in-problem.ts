export interface SignInProblem {
  wrongPassword: boolean;
  message: string;
}
/** What to tell someone whose sign-in did not work, on the sign-in page and over a held page. */
export function signInProblem(cause: unknown): SignInProblem {
  const message = cause instanceof Error ? cause.message : "";
  return /invalid login credentials/i.test(message)
    ? { wrongPassword: true, message: "That email and password don't match." }
    : { wrongPassword: false, message: `We couldn't sign you in. ${message || "Try again."}` };
}
