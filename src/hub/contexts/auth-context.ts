import { createContext, useContext } from "react";
import type { User, Session } from "@supabase/supabase-js";
import type { StaffRole } from "@/hub/lib/roles";
import type { AccessState } from "./auth-request-state";

export interface Profile {
  id: string;
  first_name: string;
  last_name: string;
  full_name: string;
  role: StaffRole;
  is_active: boolean;
}

export interface AuthContextType {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  roles: string[];
  authError: string | null;
  /** "unconfirmed" and "signed-out" keep the page and its typed work; nothing can be saved until "confirmed". */
  accessState: AccessState;
  /** Something the person should know after signing out, shown on the sign-in page. */
  signOutNotice: string | null;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signUp: (email: string, password: string, firstName: string, lastName: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  hasRole: (role: string) => boolean;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
}
