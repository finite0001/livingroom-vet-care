import { readSecondPeople } from "./api";
import { useRead } from "./fields";
import { approverLine } from "./model";

/** Names who can approve. Only pay managers may ask, so it is left out for anyone else. */
export function Approvers({ about = null, run = null, savedBy }: { about?: string | null; run?: string | null; savedBy?: string | null }) {
  const people = useRead(`second:${about}:${run}`, readSecondPeople(about, run));
  if (!people.data) return null;
  return <p className="text-sm">{approverLine(people.data, savedBy)}</p>;
}
