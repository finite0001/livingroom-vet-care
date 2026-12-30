import { useQuery } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/hub/contexts/auth-context";
import { auditorStatus } from "@/hub/features/account/auditor";

/** Signed in but not staff. An accountant goes to their view; anyone else is told there is no access. */
export function StaffUnavailable() {
  const { user, authError, refreshProfile, signOut } = useAuth();
  const auditor = useQuery({ queryKey: ["auditor-status", user?.id], queryFn: auditorStatus, enabled: Boolean(user), retry: false });
  if (auditor.isLoading)
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  if (auditor.data && auditor.data !== "none") return <Navigate to="/hub/team/payroll/accountant" replace />;
  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="max-w-sm space-y-4 text-foreground">
        <h1 className="text-xl font-semibold">Staff access unavailable</h1>
        <p role="alert" className="text-sm text-muted-foreground">{authError || "An active staff profile is required. Contact an administrator."}</p>
        <button className="mr-4 text-primary underline" onClick={() => void refreshProfile()}>Retry</button>
        <button className="text-primary underline" onClick={() => void signOut().catch(() => { window.location.assign("/hub/login"); })}>Back to sign in</button>
      </div>
    </main>
  );
}
