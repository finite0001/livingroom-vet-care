import { useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { DesktopSidebar } from "./DesktopSidebar";
import { UserHeader } from "./UserHeader";
import { BottomTabBar } from "./BottomTabBar";
import { GuidedModeProvider } from "./guided-mode";
import { activeNavItem, areaClass } from "./nav-items";
import { ErrorBoundary } from "../ErrorBoundary";
import { ControlledStockEntryProvider } from "../../features/controlled-drugs/entry/ControlledStockEntryProvider";
import { usePhoneStatus } from "../../features/cloudtalk/phone-status";
import { WitnessRecoveryNotice } from "../../features/controlled-drugs/witness/WitnessWorkspace";

export function AppShell() {
  const location = useLocation();
  const [navHidden, setNavHidden] = useState(false);
  const area = activeNavItem(location.pathname)?.area ?? "today";
  const phone = usePhoneStatus();
  // Room to scroll the last control clear of the floating phone button.
  const bottomRoom = phone.floating
    ? "pb-[calc(8rem+env(safe-area-inset-bottom))] md:pb-20"
    : navHidden ? "pb-0" : "pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0";
  const isConversation = /^\/hub\/conversation\/[^/]+$/.test(location.pathname);

  return (
    <GuidedModeProvider>
      <ControlledStockEntryProvider>
      <div className="relative flex h-dvh flex-col overflow-hidden bg-background">
        <a href="#main-content" className="sr-only focus:not-sr-only focus:relative focus:self-start focus:shrink-0 focus:z-[100] focus:px-4 focus:py-2 focus:bg-primary focus:text-primary-foreground focus:rounded-lg focus:text-sm focus:font-medium">
          Skip to main content
        </a>
        <div className="flex min-h-0 flex-1">
          <DesktopSidebar collapsed={navHidden} />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <UserHeader navHidden={navHidden} onToggleNav={() => setNavHidden((v) => !v)} />
            <main
              id="main-content"
              key={location.pathname}
              className={`${areaClass[area]} mx-auto min-w-0 w-full max-w-screen-xl flex-1 animate-fade-in ${isConversation ? "min-h-0 overflow-hidden" : "min-h-0 overflow-y-auto"} ${bottomRoom}`}
            >
              <ErrorBoundary>
                <WitnessRecoveryNotice />
                <Outlet />
              </ErrorBoundary>
            </main>
            {!navHidden && (
              <div className="md:hidden">
                <BottomTabBar />
              </div>
            )}
          </div>
        </div>
      </div>
      </ControlledStockEntryProvider>
    </GuidedModeProvider>
  );
}
