import { Button } from "@/components/ui/button";
import { useParams } from "react-router-dom";
import { Link } from "react-router-dom";
import { PageShell } from "@/hub/components/shared/PageShell";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { FinishRun } from "./FinishRun";
import { ROUTES } from "./model";

/** Route: /hub/team/payroll/run/:runId (pay managers, and the second person who approves). */
export default function FinishRunPage() {
  const { runId = "" } = useParams();
  return (
    <PageShell>
      <PageHeader
        title="Finish a pay run"
        description={
          <Button asChild variant="outline"><Link to={ROUTES.periods}>
            Back to pay periods
          </Link></Button>
        }
      />
      <FinishRun key={runId} runId={runId} />
    </PageShell>
  );
}
