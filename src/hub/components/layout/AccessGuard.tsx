import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hub/contexts/auth-context";
import { signInProblem } from "@/hub/lib/sign-in-problem";
import { cn } from "@/lib/utils";

interface AccessGuardProps {
  children: ReactNode;
}

/**
 * Keeps the open page, and whatever is typed in it, while access is being
 * confirmed again. Saving is blocked in one place, by staffFetch.
 */
export function AccessGuard({ children }: AccessGuardProps) {
  const { accessState, user } = useAuth();
  const queries = useQueryClient();
  const previous = useRef(accessState);
  useEffect(() => {
    // Anything that failed to load in the meantime loads again.
    if (previous.current !== "confirmed" && accessState === "confirmed") void queries.invalidateQueries();
    previous.current = accessState;
  }, [accessState, queries]);
  const signedOut = accessState === "signed-out";
  return (
    <>
      <div className={cn(signedOut ? "hidden" : "contents")} aria-hidden={signedOut || undefined}>
        {children}
      </div>
      {accessState === "unconfirmed" && (
        <p role="status" className="fixed inset-x-4 top-2 z-[90] mx-auto max-w-md rounded-xl border border-warning bg-card px-4 py-2 text-center text-sm text-foreground shadow-lg">
          Can't confirm your access, retrying. Your work is still here. Saving is paused.
        </p>
      )}
      {signedOut && <SignInAgain key={user?.id} email={user?.email ?? ""} />}
    </>
  );
}

interface SignInAgainProps {
  email: string;
}
function SignInAgain({ email: signedOutEmail }: SignInAgainProps) {
  const { signIn, signOut } = useAuth();
  const [email, setEmail] = useState(signedOutEmail);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const passwordBox = useRef<HTMLInputElement>(null);
  const someoneElse = email.trim().toLowerCase() !== signedOutEmail.toLowerCase();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const { error } = await signIn(email.trim(), password).catch((cause: unknown) => ({
      error: cause instanceof Error ? cause.message : "Try again.",
    }));
    // On success this stays until the access check finishes and closes it.
    if (!error) return;
    setError(signInProblem(new Error(error)).message);
    setPassword("");
    setBusy(false);
  };

  return (
    <Dialog.Root open>
      <Dialog.Portal>
        <Dialog.Content
          onOpenAutoFocus={(event) => { event.preventDefault(); passwordBox.current?.focus(); }}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          className="pointer-events-auto fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-background p-4"
        >
          <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-card p-6 shadow-lg">
            <div className="space-y-1">
              <Dialog.Title className="text-xl font-semibold text-foreground">Sign in again</Dialog.Title>
              <Dialog.Description className="text-sm text-muted-foreground">
                You were signed out. Sign in to go back to your page. What you typed is still there.
              </Dialog.Description>
            </div>
            <div className="space-y-2">
              <Label htmlFor="again-email">Email</Label>
              <Input id="again-email" type="email" autoComplete="username" required value={email} disabled={busy} onChange={(event) => setEmail(event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="again-password">Password</Label>
              <Input id="again-password" type="password" autoComplete="current-password" ref={passwordBox} required value={password} disabled={busy} onChange={(event) => setPassword(event.target.value)} />
            </div>
            {someoneElse && <p className="text-sm text-foreground">Signing in as someone else clears the page that was open.</p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy}>{busy ? "Signing in..." : "Sign in"}</Button>
            <Button type="button" variant="ghost" className="w-full" disabled={busy} onClick={() => void signOut().catch(() => { window.location.assign("/hub/login"); })}>
              Leave and lose unsaved work
            </Button>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
