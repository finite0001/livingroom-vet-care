import { useId, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";

interface CodeFormProps {
  factorId: string;
  button: string;
  /** Runs after the code was accepted. Throw to show why the next step failed. */
  onAccepted?: () => unknown;
}

/** Six digits from the authenticator app. Accepting them raises this sign-in to aal2. */
export function CodeForm({ factorId, button, onAccepted }: CodeFormProps) {
  const id = useId();
  const cache = useQueryClient();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation(); // this form may sit in a dialog opened from another form
    setBusy(true);
    setError("");
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
      if (error) throw new Error(/invalid|expired/i.test(error.message) ? "That code did not work. Type the newest code from your app." : error.message);
      setCode("");
      await onAccepted?.();
      // Anything that was refused for want of a code loads again.
      void cache.invalidateQueries();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="max-w-48 space-y-1">
        <Label htmlFor={id}>6-digit code</Label>
        <Input id={id} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={busy}>{busy ? "Checking…" : button}</Button>
    </form>
  );
}
