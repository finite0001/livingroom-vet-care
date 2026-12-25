import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

/** Names for staff ids in saved history, including people who have since left. */
export function useStaffNames(ids: string[]): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({});
  const wanted = [...new Set(ids)].sort().join(",");
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void supabase.from("profiles").select("id,full_name").in("id", wanted.split(",")).then(({ data, error }) => {
      // Without a name the screen says "staff"; the record itself is unaffected.
      if (error || !live) return;
      setNames(Object.fromEntries((data ?? []).filter((row) => row.full_name).map((row) => [row.id, row.full_name])));
    });
    return () => { live = false; };
  }, [wanted]);
  return names;
}
