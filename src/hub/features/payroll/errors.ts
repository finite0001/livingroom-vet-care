import { ZodError } from "zod";

/** Shown instead of a parser's own text, which means nothing to the person reading it. */
export const UNREADABLE = "The app could not read the answer. Try again, and check the saved records before repeating a change.";

/** True when the server answered in a shape the screen does not know. */
export const unreadable = (error: unknown) => error instanceof ZodError || error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError");

/** The sentence to show for a failure. Never the raw answer, and nothing is logged. */
export function errorText(error: unknown, fallback = "Something went wrong. Check the saved records before trying again."): string {
  if (unreadable(error)) return UNREADABLE;
  return error instanceof Error && error.message ? error.message : fallback;
}
