import { money } from "../model";
import type { DueCredit } from "./api";
import { niceDate } from "./dates";
import { Card } from "./ui";

/** Tax that a correction gave back and no payment has used yet. */
export function Credits({ credits }: { credits: DueCredit[] }) {
  if (!credits.length) return null;
  return (
    <Card>
      <h2 className="font-display text-lg">Tax credits</h2>
      <ul className="space-y-2 text-sm">
        {credits.map((c) => (
          <li key={`${c.agency}-${c.returnPeriodEnd}`}>
            {money(c.leftCents)} is left with {c.agencyName}, for the period ending {niceDate(c.returnPeriodEnd)}.{" "}
            {c.needsAmendedReturn ? <strong className="text-destructive">Needs an amended return.</strong> : "It comes off a later payment in the same period."}
          </li>
        ))}
      </ul>
    </Card>
  );
}
