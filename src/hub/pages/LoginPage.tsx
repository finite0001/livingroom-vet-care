import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hub/contexts/auth-context";
import { supabase } from "@/integrations/supabase/client";
import { cameFromAuthLink } from "@/hub/lib/password-setup-link";
import { loginRedirectFrom, type LoginRedirectState } from "@/hub/lib/safe-redirect";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ wrongPassword: boolean; message: string } | null>(null);
  const [resetSent, setResetSent] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const arrived = location.state as LoginRedirectState | null;
  const [resetMode, setResetMode] = useState(arrived?.reset === true);
  // An emailed link, or finishing a password for another account, must never
  // drop somebody into the hub as whoever is already signed in here.
  const [stay] = useState(() => arrived?.stay === true || cameFromAuthLink());
  const { signIn, user, profile, roles } = useAuth();
  const signedIn = Boolean(user && profile?.is_active && roles.length);

  const showReset = (on: boolean) => {
    setError(null);
    setResetSent(false);
    setResetMode(on);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const { error } = await signIn(email.trim(), password);
      if (error) throw new Error(error);
      navigate(loginRedirectFrom(location.state), { replace: true });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "";
      setError(/invalid login credentials/i.test(message)
        ? { wrongPassword: true, message: "That email and password don't match." }
        : { wrongPassword: false, message: `We couldn't sign you in. ${message || "Try again."}` });
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/hub/reset-password`,
      });
      if (error) throw error;
      setResetSent(true);
    } catch (cause) {
      setError({ wrongPassword: false, message: `We couldn't send the link. ${cause instanceof Error ? cause.message : "Try again."}` });
    } finally {
      setLoading(false);
    }
  };

  if (signedIn && !stay && !resetMode && !loading && !error)
    return <Navigate to={loginRedirectFrom(location.state)} replace />;

  const errorMessage = error && (
    <p role="alert" className="text-sm text-destructive">
      {error.message}
      {error.wrongPassword && (
        <>
          {" "}Try again or{" "}
          <button type="button" className="font-medium underline" onClick={() => showReset(true)}>reset your password</button>.
        </>
      )}
    </p>
  );

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center px-4 overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-background to-primary/10" />
      <div className="absolute top-0 right-0 w-96 h-96 bg-primary/5 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2" />
      <div className="absolute bottom-0 left-0 w-72 h-72 bg-primary/8 rounded-full blur-3xl translate-y-1/2 -translate-x-1/2" />

      <div className="relative z-10 w-full max-w-sm space-y-8">
        <div className="flex flex-col items-center gap-3">
          <div className="rounded-2xl bg-card p-3 shadow-lg border border-border">
            <img src="/brand/living-room-vet-mark.svg" alt="The Living Room Vet logo" width={96} height={68} className="h-16 w-24 object-contain" />
          </div>
          <div className="text-center">
            <h1 className="text-xl font-bold text-foreground">The Living Room Vet</h1>
            <p className="text-sm text-muted-foreground mt-1">Staff Communications Hub</p>
          </div>
        </div>

        {resetMode ? (
          <div className="rounded-2xl bg-card border border-border p-6 shadow-lg space-y-4">
            {resetSent ? (
              <div className="text-center space-y-3">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
                  <svg className="h-6 w-6 text-primary" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                  </svg>
                </div>
                <h2 className="text-base font-semibold text-foreground">Check your email</h2>
                <p className="text-sm text-muted-foreground">If an account exists, a password reset link will be sent to <strong className="text-foreground">{email}</strong></p>
                <Button variant="ghost" size="sm" onClick={() => showReset(false)}>
                  Back to sign in
                </Button>
              </div>
            ) : (
              <form onSubmit={handleResetPassword} className="space-y-4">
                <div className="text-center">
                  <h2 className="text-base font-semibold text-foreground">Reset your password</h2>
                  <p className="text-sm text-muted-foreground mt-1">Enter your email and we'll send a reset link</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="reset-email">Email</Label>
                  <Input id="reset-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@example.com" />
                </div>
                {errorMessage}
                <Button type="submit" className="w-full" disabled={loading}>
                  {loading ? "Sending..." : "Send reset link"}
                </Button>
                <Button type="button" variant="ghost" size="sm" className="w-full" onClick={() => showReset(false)}>
                  Back to sign in
                </Button>
              </form>
            )}
          </div>
        ) : (
          <div className="rounded-2xl bg-card border border-border p-6 shadow-lg">
            <form onSubmit={handleLogin} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@example.com" />
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password">Password</Label>
                  <button type="button" onClick={() => showReset(true)} className="text-xs text-primary hover:text-primary/80 font-medium">
                    Forgot password?
                  </button>
                </div>
                <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required placeholder="••••••••" />
              </div>
              {errorMessage}
              <Button type="submit" className="w-full shadow-sm hover:shadow-md transition-all" disabled={loading}>
                {loading ? "Signing in..." : "Sign in"}
              </Button>
              <p className="text-center text-xs text-muted-foreground">
                Staff accounts are created by an administrator.
              </p>
            </form>
          </div>
        )}

        <p className="text-center text-sm text-muted-foreground">
          <a href="/" className="font-medium text-primary hover:text-primary/80 underline-offset-4 hover:underline">
            ← Back to main site
          </a>
        </p>
      </div>
    </div>
  );
}
