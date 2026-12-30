import { useQuery } from "@tanstack/react-query";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { useAuth } from "@/hub/contexts/auth-context";
import AccountantPage from "@/hub/features/payroll/audit/AccountantPage";
import { auditorStatus } from "./auditor";
import { TwoStepPrompt } from "./TwoStepPrompt";
import { useTwoStep } from "./use-two-step";

/** An accountant has to enter their code before any record can be read. */
export default function AccountantGate() {
  const user = useAuth().session?.user.id;
  const step = useTwoStep();
  const status = useQuery({
    queryKey: ["auditor-status", user],
    queryFn: auditorStatus,
    enabled: Boolean(user) && step.data?.passed === false,
    retry: false,
  });
  if (step.isPending || status.isLoading)
    return (
      <PageShell>
        <LoadingState label="Checking your access…" />
      </PageShell>
    );
  if (step.data && !step.data.passed && status.data === "needs-code")
    return (
      <PageShell>
        <PageHeader title="Accountant's view" description="Enter your code to read the payroll records." />
        <TwoStepPrompt />
      </PageShell>
    );
  return <AccountantPage />;
}
