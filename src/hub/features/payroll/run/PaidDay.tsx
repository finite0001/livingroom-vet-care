import { Link } from "react-router-dom";
import { shortDay } from "../model";
import { otherYear, ROUTES } from "./model";

export interface DayLimits {
  runId: string;
  payday: string | null;
  today: string;
}

interface DayProblemProps extends DayLimits {
  day: string;
  min?: string;
  minIs?: string;
}

/** Why this day cannot be recorded, in plain words. Tax forms go by the year the money was handed over. */
export function DayProblem({ runId, payday, today, day, min, minIs }: DayProblemProps) {
  const text = day > today ? "That day is in the future." : min && day < min ? `It cannot be before ${shortDay(min)}, ${minIs}.` : "";
  if (text) return <p role="alert" className="text-sm text-destructive">{text}</p>;
  if (!otherYear(day, payday)) return null;
  const year = day.slice(0, 4);
  return (
    <div role="alert" className="space-y-1 text-sm text-destructive">
      <p>
        The payday is in {payday!.slice(0, 4)}, but that day is in {year}. Tax forms go by the year the money was paid, so this payment must be reversed and entered again with a payday in{" "}
        {year}.
      </p>
      <Link className="inline-flex min-h-11 items-center underline" to={`${ROUTES.run(runId)}?reverse=1`}>
        Reverse this payment
      </Link>
    </div>
  );
}
