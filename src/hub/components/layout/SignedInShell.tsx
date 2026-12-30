import { useEffect, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { AccessGuard } from "./AccessGuard";
import { AppShell } from "./AppShell";

interface SignedInShellProps {
  /** Staff see the page without the hub menu too: the accountant's view. */
  bare?: boolean;
}

/**
 * For the two pages an outside accountant also uses. Requires sign-in, not a
 * staff account. Everything else stays behind ProtectedRoute.
 */
export function SignedInShell({ bare = false }: SignedInShellProps) {
  const { user, profile, roles, loading, signOut } = useAuth();
  const location = useLocation();
  // Entering a code rechecks access; that must not throw the page away.
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (!loading && user) setSettled(user.id);
  }, [loading, user]);

  if (!user && !loading) return <Navigate to="/hub/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  if (!user || (loading && settled !== user.id))
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  const staff = Boolean(profile?.is_active && roles.length);
  if (staff && !bare)
    return (
      <AccessGuard key={user.id}>
        <AppShell />
      </AccessGuard>
    );
  return (
    <main key={user.id} className="min-h-screen bg-background text-foreground">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap justify-end gap-2 px-4 pt-3 md:px-6">
        <Button variant="ghost" onClick={() => void signOut().catch(() => { window.location.assign("/hub/login"); })}>Sign out</Button>
      </div>
      <Outlet />
    </main>
  );
}
