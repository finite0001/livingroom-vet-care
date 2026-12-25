import { useEffect, useState, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { User, Session } from "@supabase/supabase-js";
import { forgetSavedSignIn, supabase } from "@/integrations/supabase/client";
import { clearInvoiceEmailSession } from "./session-draft-retention";
import { couldNotCheck, createAuthRequestState, deliberatelySignedOutSince, noteDeliberateSignOut, reopenChecks, setAccessState as setAccessGate } from "./auth-request-state";
import type { AccessState, AuthRequest } from "./auth-request-state";
import { AuthContext, type Profile } from "./auth-context";
import { createReviewStaffSessions } from "../features/controlled-drugs/record-review/staff-session";
import { ReviewStaffSessionContext } from "../features/controlled-drugs/record-review/staff-session-context";
import type { ReviewIdentity } from "../features/controlled-drugs/record-review/raw-rpc";

const recheckEvery = 10_000;

const signedOutHereOnly = "You're signed out on this device. We couldn't reach the server, so this sign-in may stay open there until it expires.";

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [reviewSessions] = useState(() => createReviewStaffSessions());
  const authIntent = useRef(0), observedSession = useRef<Session | null>(null);
  const pendingSignIns = useRef(0);
  const advanceAuthIntent = useCallback(() => ++authIntent.current, []);
  // The change that came from the library's own signed-out event.
  const closedByLibrary = useRef(0);

  const [authError, setAuthError] = useState<string | null>(null);
  const [accessState, setAccessStateValue] = useState<AccessState>("confirmed");
  const [signOutNotice, setSignOutNotice] = useState<string | null>(null);
  const signedInAt = useRef(0);
  const requests = useRef(createAuthRequestState());
  // The page and the request gate always change together.
  const setAccessState = useCallback((next: AccessState) => { setAccessGate(next); setAccessStateValue(next); }, []);
  const invalidateRequests = useCallback(() => { requests.current.invalidate(); }, []);

  // Signed out. If the sign-in ran out by itself, keep this person's page, hidden, until
  // they sign in again. A deliberate sign-out, here or in another tab, always closes it.
  const endSession = useCallback(() => {
    reviewSessions.suspend();
    const keptFor = deliberatelySignedOutSince(signedInAt.current) ? null : requests.current.expire();
    clearInvoiceEmailSession(keptFor);
    if (keptFor) { setAccessState("signed-out"); return; }
    if (requests.current.begin(null).identityChanged) queryClient.clear();
    setSession(null);
    setUser(null);
    setProfile(null);
    setRoles([]);
    setAuthError(null);
    setLoading(false);
    setAccessState("confirmed");
  }, [queryClient, reviewSessions, setAccessState]);

  const fetchProfile = useCallback(async (request: AuthRequest, reviewIdentity: ReviewIdentity | null) => {
    if (!requests.current.isCurrent(request) || !request.userId) return;
    const userId = request.userId;
    if (!request.preserveAccess) {
      setLoading(true);
      setProfile(null);
      setRoles([]);
      setAuthError(null);
    }
    // No answer is not an answer of "no": keep the page, hold saves, and ask again.
    // The controlled-drug review session is suspended either way.
    let unanswered = false;
    try {
      if (request.preserveAccess) {
        // Without a renewed sign-in these reads would go out as nobody and come back empty.
        const { data, error } = await supabase.auth.getSession();
        if (error) { unanswered = true; throw error; }
        if (!data.session) {
          if (requests.current.isCurrent(request)) endSession();
          return;
        }
      }
      const [profileRes, rolesRes] = await Promise.all([
        supabase.from("profiles").select("id, first_name, last_name, full_name, role, is_active").eq("id", userId).maybeSingle(),
        supabase.from("user_roles").select("role").eq("user_id", userId),
      ]);
      const failed = [profileRes, rolesRes].filter((result) => result.error);
      if (failed.length) {
        unanswered = failed.every((result) => couldNotCheck(result.status));
        throw failed[0].error;
      }
      if (!profileRes.data || !rolesRes.data?.length) throw new Error("Your staff access could not be verified. Contact an administrator or retry.");
      if (!requests.current.resolve(request, profileRes.data.is_active)) return;
      reviewSessions.allow(reviewIdentity, profileRes.data.is_active);
      if (!profileRes.data.is_active) clearInvoiceEmailSession(null);
      setAuthError(null);
      setProfile(profileRes.data);
      setRoles(profileRes.data.is_active ? rolesRes.data.map((row) => row.role) : []);
      setAccessState("confirmed");
    } catch {
      if (unanswered && request.preserveAccess) {
        if (!requests.current.isCurrent(request)) return;
        reviewSessions.allow(reviewIdentity, false);
        setAccessState("unconfirmed");
        return;
      }
      if (!requests.current.resolve(request, false)) return;
      reviewSessions.allow(reviewIdentity, false);
      setAccessState("confirmed");
      clearInvoiceEmailSession(null);
      setProfile(null);
      setRoles([]);
      setAuthError("Your staff access could not be verified. Contact an administrator or retry.");
    } finally {
      if (requests.current.isCurrent(request)) setLoading(false);
    }
  }, [reviewSessions, setAccessState, endSession]);

  useEffect(() => {
    let alive = true;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!alive) return;
      observedSession.current = nextSession;
      if (_event === "SIGNED_OUT") { closedByLibrary.current = advanceAuthIntent(); endSession(); return; }
      let reviewIdentity: ReviewIdentity | null = null;
      // SDK events do not identify which overlapping password call produced
      // them. Only a current explicit result may resume during that interval.
      if (pendingSignIns.current > 0) reviewSessions.suspend();
      else reviewIdentity = reviewSessions.offer(nextSession);
      if (nextSession) { signedInAt.current = Date.now(); setSignOutNotice(null); }
      clearInvoiceEmailSession(nextSession?.user.id ?? null);
      const request = requests.current.begin(nextSession?.user.id ?? null);
      if (request.identityChanged) queryClient.clear();
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      if (!request.preserveAccess) {
        setProfile(null);
        setRoles([]);
        setAuthError(null);
        setLoading(Boolean(nextSession));
        setAccessState("confirmed");
      } else {
        // The hidden page stays hidden, but its own access check may now be sent.
        reopenChecks();
      }
      if (nextSession) {
        // Do not call Supabase inside its auth callback: the auth lock is held.
        setTimeout(() => {
          if (alive && requests.current.isCurrent(request)) void fetchProfile(request, reviewIdentity);
        }, 0);
      }
    });
    // INITIAL_SESSION owns initialization; a second getSession request can race it.
    return () => {
      alive = false;
      advanceAuthIntent();
      reviewSessions.clear();
      invalidateRequests();
      subscription.unsubscribe();
    };
  }, [fetchProfile, invalidateRequests, queryClient, reviewSessions, advanceAuthIntent, setAccessState, endSession]);

  const signIn = useCallback(async (email: string, password: string) => {
    const intent = advanceAuthIntent();
    reviewSessions.suspend();
    pendingSignIns.current++;
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (intent !== authIntent.current) return { error: "This sign-in attempt was replaced. Sign in again." };
      if (!error && data.session) {
        if (data.session.access_token !== observedSession.current?.access_token || data.session.user.id !== observedSession.current?.user.id)
          return { error: "Your staff session changed. Sign in again." };
        const reviewIdentity = reviewSessions.resume(data.session);
        const request = requests.current.begin(data.session.user.id);
        void fetchProfile(request, reviewIdentity);
      }
      return { error: error?.message ?? null };
    } finally {
      pendingSignIns.current--;
    }
  }, [fetchProfile, reviewSessions, advanceAuthIntent]);

  const signUp = useCallback(async () => {
    return { error: "Staff accounts are invitation-only. Ask an administrator to create your account." };
  }, []);

  const signOut = useCallback(async () => {
    const intent = advanceAuthIntent();
    reviewSessions.suspend();
    requests.current.invalidate();
    clearInvoiceEmailSession(null);
    noteDeliberateSignOut();
    // Offline, do not leave the page open while the library keeps trying.
    let error: Error | null = globalThis.navigator?.onLine === false ? new Error("Offline") : (await supabase.auth.signOut()).error;
    if (intent !== authIntent.current) {
      // The library removes the saved sign-in even when the server did not answer. Say so,
      // unless somebody has signed in since.
      if (error && closedByLibrary.current === authIntent.current) setSignOutNotice(signedOutHereOnly);
      return;
    }
    if (error) {
      // The server did not hear us and the saved sign-in may still be here. Remove it
      // ourselves so a reload cannot reopen the hub.
      try {
        await forgetSavedSignIn();
        if (intent !== authIntent.current) return;
        setSignOutNotice(signedOutHereOnly);
        error = (await supabase.auth.signOut({ scope: "local" })).error;
      } catch (cause) { error = cause instanceof Error ? cause : new Error("Sign out failed"); }
      // The library's signed-out event has already closed everything.
      if (intent !== authIntent.current) return;
    }
    if (!error) { endSession(); return; }
    setSignOutNotice(null);
    setAccessState("confirmed");
    setProfile(null);
    setRoles([]);
    setLoading(false);
    setAuthError("Sign out failed. Your sign-in may still be saved on this device. Try again before you leave it.");
    throw error;
  }, [reviewSessions, advanceAuthIntent, setAccessState, endSession]);

  const refreshProfile = useCallback(async () => {
    const request = user ? requests.current.refresh(user.id) : null;
    if (request) await fetchProfile(request, reviewSessions.revalidate());
  }, [user, fetchProfile, reviewSessions]);

  // One recheck at a time, until the server answers.
  useEffect(() => {
    let checking = false;
    const recheck = () => {
      if (checking) return;
      checking = true;
      void refreshProfile().finally(() => { checking = false; });
    };
    const timer = accessState === "unconfirmed" ? setInterval(recheck, recheckEvery) : undefined;
    return () => clearInterval(timer);
  }, [accessState, refreshProfile]);

  const hasRole = useCallback((role: string) => roles.includes(role), [roles]);

  return (
    <ReviewStaffSessionContext.Provider value={reviewSessions.source}>
    <AuthContext.Provider value={{ user, session, profile, loading, roles, authError, accessState, signOutNotice, signIn, signUp, signOut, refreshProfile, hasRole }}>
      {children}
    </AuthContext.Provider>
    </ReviewStaffSessionContext.Provider>
  );
}
