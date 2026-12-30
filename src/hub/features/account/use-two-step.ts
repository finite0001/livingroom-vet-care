import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hub/contexts/auth-context";
import { supabase } from "@/integrations/supabase/client";

export interface TwoStepState {
  /** This sign-in already passed the code (assurance level aal2). */
  passed: boolean;
  /** The authenticator app that is set up, if any. */
  factorId: string | null;
}

async function readTwoStep(): Promise<TwoStepState> {
  const level = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (level.error) throw level.error;
  const factors = await supabase.auth.mfa.listFactors();
  if (factors.error) throw factors.error;
  return { passed: level.data.currentLevel === "aal2", factorId: factors.data.totp[0]?.id ?? null };
}

export function useTwoStep() {
  const { session } = useAuth();
  const user = session?.user.id;
  // Keyed by the token too: entering a code replaces it.
  return useQuery({ queryKey: ["two-step", user, session?.access_token], queryFn: readTwoStep, enabled: Boolean(user) });
}
