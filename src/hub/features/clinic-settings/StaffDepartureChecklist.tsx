import { useQuery } from "@tanstack/react-query";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { clinicSettingsKey, notInstalled, readStaffDeparture } from "@/shared/clinic-settings-api";
import { departureLines, type DepartureLine } from "./departure-lines";

interface StaffDepartureChecklistProps { actor: string; staffId: string }

/**
 * What ends when this person's access is turned off, shown before it happens.
 * It never blocks: turning off access must work at once, even if this list cannot load.
 */
export function StaffDepartureChecklist({ actor, staffId }: StaffDepartureChecklistProps) {
  const departure = useQuery({
    queryKey: [...clinicSettingsKey, "departure", actor, staffId],
    queryFn: () => readStaffDeparture(actor, staffId),
    staleTime: 0,
    retry: (count, error) => !notInstalled(error) && count < 1,
  });
  if (notInstalled(departure.error)) return null;
  if (departure.isError) {
    return <LoadErrorState compact label="What will stop" detail="You can still turn off access now and review this afterward." onRetry={() => void departure.refetch()} />;
  }
  if (!departure.data) return <LoadingState compact label="Checking what will stop…" />;
  const { toDo, stops } = departureLines(departure.data);
  if (!toDo.length && !stops.length) return <p className="text-sm text-muted-foreground">Nothing else depends on their account.</p>;
  return (
    <div className="max-h-[50dvh] space-y-4 overflow-y-auto rounded-md border p-4 text-sm">
      <LineList title="Needs someone after this" lines={toDo} />
      <LineList title="Also ends" lines={stops} />
    </div>
  );
}

interface LineListProps { title: string; lines: DepartureLine[] }
function LineList({ title, lines }: LineListProps) {
  if (!lines.length) return null;
  return (
    <div className="space-y-2">
      <h3 className="font-medium">{title}</h3>
      <ul className="space-y-3">
        {lines.map((line) => (
          <li key={line.title}>
            <p className="break-words font-medium">{line.title}</p>
            <p className="break-words text-muted-foreground">{line.detail}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
