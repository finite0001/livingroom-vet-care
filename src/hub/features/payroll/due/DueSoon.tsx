import { Button } from "@/components/ui/button";
import { errorText } from "../errors";
import { Link } from "react-router-dom";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { paths } from "./links";
import { groupDue } from "./model";
import { useDue } from "./use-due";
import { Card } from "./ui";

/** The top three things to do and how many there are, for the payroll home. Pay managers only. */
export function DueSoon() {
  const query = useDue();
  if (query.isPending) return <LoadingState compact label="Loading what is due…" />;
  if (query.isError) return <LoadErrorState compact label="What is due" detail={errorText(query.error)} onRetry={() => void query.refetch()} />;
  const groups = groupDue([...query.data.due.payments, ...query.data.due.filings], query.data.today);
  const now = [...groups.overdue, ...groups.soon];
  return (
    <Card>
      <h2 className="font-display text-lg">Due soon ({now.length})</h2>
      {now.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing is due in the next 14 days.</p>
      ) : (
        <ul className="space-y-2 text-sm">
          {now.slice(0, 3).map((item) => (
            <li key={item.key}>
              {item.dueDate < query.data.today && <strong className="text-destructive">Overdue. </strong>}
              {item.sentence}
            </li>
          ))}
        </ul>
      )}
      {query.data.due.problems.some((p) => p.setup) && <p className="text-sm">Needs setup before all dates can be shown.</p>}
      {query.data.due.problems.filter((p) => !p.setup).map((p) => (
        <p key={p.message} className="rounded-lg border border-warning p-3 text-sm">{p.message}</p>
      ))}
      <Button asChild variant="outline"><Link to={paths.due}>See everything due</Link></Button>
    </Card>
  );
}
