import { useLocation } from "react-router-dom";
import { useAuth } from "@/hub/contexts/auth-context";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { ClockInOutButton } from "./ClockInOutButton";
import { GuidedModeToggle } from "./guided-mode";
import { GlobalSearch } from "@/hub/components/shared/GlobalSearch";

interface UserHeaderProps {
  navHidden?: boolean;
  onToggleNav?: () => void;
}

export function UserHeader({ navHidden = false, onToggleNav }: UserHeaderProps) {
  const { profile, loading } = useAuth();
  const { pathname } = useLocation();
  // Guided mode only changes what Home and Schedule show.
  const showGuided = pathname === "/hub" || pathname === "/hub/schedule";

  if (loading || !profile) {
    return (
      <div className="flex items-center gap-3 border-b border-border bg-card px-4 py-2 shadow-card">
        <Skeleton className="hidden h-8 w-8 rounded-lg md:block" />
        <Skeleton className="h-8 w-8 rounded-full" />
        <Skeleton className="h-4 w-24" />
      </div>
    );
  }

  const initials = `${profile.first_name?.[0] ?? ""}${profile.last_name?.[0] ?? ""}`;

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-card px-3 py-2 shadow-card md:flex-nowrap md:gap-3 md:px-4">
      <button
        onClick={onToggleNav}
        className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground transition-colors md:flex"
        aria-label={navHidden ? "Show navigation" : "Hide navigation"}
      >
        {navHidden ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
      </button>

      <div className="flex min-w-0 max-w-full items-center gap-2 md:gap-3">
        <Avatar className="h-8 w-8">
          <AvatarFallback className="bg-accent text-xs font-semibold text-accent-foreground">{initials}</AvatarFallback>
        </Avatar>
        <span className="sr-only truncate text-sm font-medium text-foreground sm:not-sr-only sm:truncate" title={profile.full_name}>{profile.full_name}</span>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <GlobalSearch />
        {showGuided && <GuidedModeToggle />}
        <ClockInOutButton />
      </div>
    </div>
  );
}
