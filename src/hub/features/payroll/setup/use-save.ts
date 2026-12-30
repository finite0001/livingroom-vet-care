import { errorText } from "../errors.ts";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { refreshStaffFacts } from "@/hub/lib/refresh-staff";

const plain = (message: string) =>
  /two-step sign-in required/i.test(message)
    ? "Saving payroll needs two-step sign-in."
    : message;

/** One save at a time. The request id is kept after a failure, so a retry is the same request, and renewed after success. */
export function useSave() {
  const cache = useQueryClient();
  const requestId = useRef<string>(crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  async function run<T>(work: (requestId: string) => Promise<T>, message: string | ((answer: T) => string) = "Saved.") {
    setPending(true);
    setError("");
    setDone("");
    try {
      const answer = await work(requestId.current);
      requestId.current = crypto.randomUUID();
      setDone(typeof message === "function" ? message(answer) : message);
      await refreshStaffFacts(cache);
      return true;
    } catch (e) {
      // A schema error means the answer was not understood, not that the person typed something wrong.
      setError(plain(errorText(e)));
      return false;
    } finally {
      setPending(false);
    }
  }
  return { pending, error, done, run };
}
export type Save = ReturnType<typeof useSave>;
