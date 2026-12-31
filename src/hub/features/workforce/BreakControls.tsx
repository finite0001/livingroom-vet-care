import { Coffee, Utensils } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { formatDenverTime } from "../scheduling/time";
import type { useShiftBreaks } from "./BreakState";

interface BreakControlsProps {
  shiftBreaks: ReturnType<typeof useShiftBreaks>;
  now: number;
}
export function BreakControls({ shiftBreaks, now }: BreakControlsProps) {
  const { query, pending, send, openMeal } = shiftBreaks;
  if (query.isPending) return <Skeleton className="h-14 w-full max-w-xs" />;
  if (query.isError)
    return (
      <LoadErrorState
        label="Your breaks"
        className="py-2"
        detail="You can still clock in and out. Tell a manager about any meal you could not record."
        onRetry={() => void query.refetch()}
      />
    );
  const { entry, breaks, rest_due } = query.data;
  if (!entry) return null;
  const run = async (
    action: string,
    data: unknown,
    success: string,
    id?: string,
  ) => {
    try {
      await send(action, data, id);
      toast.success(success);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save. Try again.");
    }
  };
  const missed = breaks.filter((b) => b.kind === "MISSED_REST").length;
  const mealMinutes = openMeal
    ? Math.max(0, Math.floor((now - Date.parse(openMeal.starts_at)) / 60000))
    : 0;
  const onShift = !entry.clock_out_at;
  return (
    <section
      aria-label="Breaks"
      className="flex w-full max-w-xs flex-col gap-3"
    >
      {!onShift && (
        <p className="text-center text-sm text-muted-foreground">
          Breaks for your last shift, {formatDenverTime(entry.clock_in_at)} –{" "}
          {formatDenverTime(entry.clock_out_at!)}
        </p>
      )}
      {openMeal ? (
        <>
          <p role="status" className="text-center text-sm">
            On a meal since {formatDenverTime(openMeal.starts_at)} ·{" "}
            {mealMinutes} min
          </p>
          <Button
            className="h-14 w-full gap-2 text-base"
            disabled={pending}
            onClick={() =>
              void run("end_meal", {}, "Meal ended", openMeal.id)
            }
          >
            <Utensils className="h-4 w-4" aria-hidden="true" />
            {pending ? "Saving…" : "End meal"}
          </Button>
          <p className="text-center text-xs text-muted-foreground">
            Under 30 minutes counts as paid time.
          </p>
        </>
      ) : (
        onShift && (
          <Button
            variant="outline"
            className="h-14 w-full gap-2 text-base"
            disabled={pending}
            onClick={() =>
              void run("start_meal", { entry_id: entry.id }, "Meal started")
            }
          >
            <Utensils className="h-4 w-4" aria-hidden="true" />
            {pending ? "Saving…" : "Start unpaid meal"}
          </Button>
        )
      )}
      {rest_due > missed && (
        <Button
          variant="ghost"
          className="h-12 w-full gap-2"
          disabled={pending}
          onClick={() =>
            void run(
              "report_missed_rest",
              { entry_id: entry.id },
              "Missed rest break reported",
            )
          }
        >
          <Coffee className="h-4 w-4" aria-hidden="true" />I missed a paid rest
          break
        </Button>
      )}
      {breaks.length > 0 && (
        <ul className="space-y-1 text-center text-xs text-muted-foreground">
          {breaks
            .filter((b) => b.kind === "MEAL" && b.ends_at)
            .map((b) => (
              <li key={b.id}>
                Meal {formatDenverTime(b.starts_at)} –{" "}
                {formatDenverTime(b.ends_at!)}
              </li>
            ))}
          {missed > 0 && (
            <li>
              {missed} missed rest {missed === 1 ? "break" : "breaks"} reported
            </li>
          )}
          <li>Something wrong? Ask a manager to correct it.</li>
        </ul>
      )}
    </section>
  );
}
