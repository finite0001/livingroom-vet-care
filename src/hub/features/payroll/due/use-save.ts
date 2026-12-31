import { errorText } from "../errors.ts";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { refreshStaffFacts } from "@/hub/lib/refresh-staff";

/** One save at a time. The request number is kept after a failure and renewed after a success. */
export function useSave() {
  const cache = useQueryClient();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  async function save(work: (id: string) => Promise<unknown>) {
    setPending(true);
    setError("");
    setSaved(false);
    try {
      await work(requestId);
      setRequestId(crypto.randomUUID());
      setSaved(true);
      await refreshStaffFacts(cache);
      return true;
    } catch (e) {
      setError(errorText(e, "Could not save."));
      return false;
    } finally {
      setPending(false);
    }
  }
  return { save, pending, error, saved };
}
