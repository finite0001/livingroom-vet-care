import { useEffect } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { toast } from "sonner";
import { useAuth } from "@/hub/contexts/auth-context";
import { AccessGuard } from "./AccessGuard";
import { StaffUnavailable } from "./StaffUnavailable";
import type { LoginRedirectState } from "@/hub/lib/safe-redirect";

interface Props {
  requiredRole?: string;
}

export function ProtectedRoute({ requiredRole }: Props) {
  const { user, profile, roles, authError, loading, hasRole, signOut } = useAuth();
  const location = useLocation();

  // A staff member whose account was deactivated mid-session still holds a valid
  // token. DB RLS blocks their data, but without this they'd sit in the Hub UI
  // (and see admin buttons). End the session and bounce them to login.
  const deactivated = !!user && profile?.is_active === false;
  useEffect(() => {
    if (!loading && deactivated) void signOut().catch(() => { /* Access remains denied if server sign-out fails. */ });
  }, [loading, deactivated, signOut]);

  // Staff who follow an admin link land on Home; say why instead of silently
  // swapping the page under them.
  const roleDenied = !loading && !!user && !deactivated && !!profile && roles.length > 0 && !authError && !!requiredRole && !hasRole(requiredRole);
  useEffect(() => {
    if (roleDenied) toast.info("That page is for administrators", { id: "hub-admin-only" });
  }, [roleDenied]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!user || deactivated) {
    // Remember where they were headed so sign-in can return them there.
    const state: LoginRedirectState = { from: `${location.pathname}${location.search}${location.hash}` };
    return <Navigate to="/hub/login" replace state={state} />;
  }

  if (!profile || !roles.length || authError) return <StaffUnavailable />;

  if (roleDenied) {
    return <Navigate to="/hub" replace />;
  }

  // Keyed by person: nobody ever sees a page the previous person left open.
  return <AccessGuard key={user.id}><Outlet /></AccessGuard>;
}
