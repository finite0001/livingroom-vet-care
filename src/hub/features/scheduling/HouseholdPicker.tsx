import { useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";

export interface Household {
  id: string;
  full_name: string | null;
  housecall_address: string | null;
}

interface HouseholdPickerProps {
  /** The chosen household, or null while there is none. */
  household: Household | null;
  locked: boolean;
  onChoose: (household: Household | null) => void;
}

const limit = 50;

/** One box to find and choose a household. */
export function HouseholdPicker({ household, locked, onChoose }: HouseholdPickerProps) {
  const [search, setSearch] = useState("");
  const refocus = useRef(false);
  const term = search.trim();
  const matches = useQuery({
    queryKey: ["schedule-household-search", term],
    enabled: !household && term.length > 0,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<Household[]> => {
      const { data, error } = await supabase.rpc("search_clients", { p_search: term, p_limit: limit });
      if (error) throw error;
      return data;
    },
  });
  // Only offer names that answer what is typed now, never the previous search.
  const found = term && !matches.isPlaceholderData ? matches.data : undefined;

  if (household)
    return (
      <div>
        <Label htmlFor="booking-client">Household</Label>
        <div className="flex gap-2">
          <Input id="booking-client" readOnly value={household.full_name ?? "Household"} />
          {!locked && (
            <Button type="button" variant="outline" onClick={() => { refocus.current = true; setSearch(""); onChoose(null); }}>
              Change
            </Button>
          )}
        </div>
      </div>
    );
  return (
    <div>
      <Label htmlFor="booking-client">Household</Label>
      <Input
        id="booking-client"
        ref={(input) => {
          // "Change" replaced itself with this box; carry the keyboard over.
          if (input && refocus.current) {
            refocus.current = false;
            input.focus();
          }
        }}
        type="search"
        required
        autoComplete="off"
        placeholder="Type a client's name"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (found?.length === 1) onChoose(found[0]);
        }}
      />
      {term && (matches.isError ? (
        <div role="alert" className="mt-2 text-sm">
          Households couldn't be searched.{" "}
          <Button type="button" variant="outline" onClick={() => void matches.refetch()}>Try again</Button>
        </div>
      ) : !found ? (
        <p role="status" className="mt-2 text-sm text-muted-foreground">Searching…</p>
      ) : !found.length ? (
        <p role="status" className="mt-2 text-sm text-muted-foreground">No household matches that name.</p>
      ) : (
        <>
          <ul aria-label="Matching households" className="mt-2 max-h-56 divide-y overflow-y-auto rounded-md border bg-card">
            {found.map((match) => (
              <li key={match.id}>
                <Button type="button" variant="ghost" className="h-auto w-full justify-start whitespace-normal rounded-none text-left"
                  onClick={() => onChoose(match)}>
                  {match.full_name ?? "Household"}
                </Button>
              </li>
            ))}
          </ul>
          {found.length === limit && (
            <p className="mt-1 text-sm text-muted-foreground">Showing the first {limit}. Type more of the name.</p>
          )}
        </>
      ))}
    </div>
  );
}
