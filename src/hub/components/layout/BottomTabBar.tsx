import { useState } from "react";
import { LogOut, MoreHorizontal } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hub/contexts/auth-context";
import { useUnreadCount } from "@/hub/hooks/use-conversations";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  adminItems,
  isNavItemActive,
  settingsItem,
  tabItems,
  toolItems,
  workspaceItems,
  type NavItem,
} from "./nav-items";

const moreItems: NavItem[] = [
  ...workspaceItems.filter((i) => !i.tab),
  ...toolItems,
  settingsItem,
];

export function BottomTabBar() {
  const location = useLocation();
  const navigate = useNavigate();
  const { hasRole, signOut } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const [moreOpen, setMoreOpen] = useState(false);
  const {
    data: unreadCount,
    isError: unreadError,
    isPending: unreadPending,
  } = useUnreadCount();

  const isActive = (item: NavItem) => isNavItemActive(item, location.pathname);

  const isMoreActive = [...moreItems, ...(isAdmin ? adminItems : [])].some(isActive);

  return (
    <>
      <nav
        className="fixed bottom-0 left-0 right-0 z-50 flex h-[calc(4rem+env(safe-area-inset-bottom))] items-center justify-around border-t border-border bg-card/95 shadow-[0_-2px_12px_-2px_hsl(var(--charcoal)/0.08)] backdrop-blur-sm pb-[env(safe-area-inset-bottom)]"
        aria-label="Hub navigation"
      >
        {tabItems.map((tab) => {
          const active = isActive(tab);
          const badge = tab.path === "/hub/chats" ? (unreadCount ?? 0) : 0;
          const label = tab.mobileLabel ?? tab.label;
          return (
            <button
              key={tab.path}
              onClick={() => navigate(tab.path)}
              aria-label={
                tab.path === "/hub/chats"
                  ? `${label}, ${unreadError ? "unread count unavailable" : unreadPending ? "loading unread count" : `${unreadCount} unread for you`}`
                  : label
              }
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex min-w-[44px] min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-full px-3 transition-all duration-200",
                active
                  ? "rounded-full bg-primary/15 text-terracotta-dark"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <tab.icon
                className={cn("h-5 w-5", active && "text-primary")}
                aria-hidden="true"
              />
              <span
                className={cn(
                  "text-[11px]",
                  active ? "font-semibold" : "font-medium",
                )}
              >
                {label}
              </span>
              {tab.path === "/hub/chats" && unreadError && (
                <span className="absolute right-1 top-0.5 text-xs text-muted-foreground">
                  ?
                </span>
              )}
              {!(tab.path === "/hub/chats" && unreadError) && badge > 0 && (
                <span className="absolute top-0.5 right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary text-primary-foreground text-[9px] font-bold px-1">
                  {badge > 99 ? "99+" : badge}
                </span>
              )}
            </button>
          );
        })}

        <button
          onClick={() => setMoreOpen(true)}
          aria-label="More"
          className={cn(
            "relative flex min-w-[44px] min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-full px-3 transition-all duration-200",
            isMoreActive
              ? "rounded-full bg-primary/15 text-terracotta-dark"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
          <span
            className={cn(
              "text-[11px]",
              isMoreActive ? "font-semibold" : "font-medium",
            )}
          >
            More
          </span>
        </button>
      </nav>

      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent side="bottom" className="rounded-t-3xl max-h-[70vh]">
          <SheetHeader className="pb-2">
            <SheetTitle className="text-base">More</SheetTitle>
          </SheetHeader>
          <div className="grid grid-cols-3 gap-2 pb-4">
            {moreItems.map((item) => (
              <button
                key={item.path}
                onClick={() => {
                  navigate(item.path);
                  setMoreOpen(false);
                }}
                className={cn(
                  "flex flex-col items-center gap-1.5 rounded-2xl p-3 transition-colors",
                  isActive(item)
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-accent",
                )}
              >
                <item.icon className="h-5 w-5" />
                <span className="text-[11px] font-medium text-center leading-tight">
                  {item.mobileLabel ?? item.label}
                </span>
              </button>
            ))}
            {isAdmin &&
              adminItems.map((item) => (
                <button
                  key={item.path}
                  onClick={() => {
                    navigate(item.path);
                    setMoreOpen(false);
                  }}
                  className={cn(
                    "flex flex-col items-center gap-1.5 rounded-2xl p-3 transition-colors",
                    isActive(item)
                      ? "bg-primary/10 text-primary"
                      : "text-muted-foreground hover:bg-accent",
                  )}
                >
                  <item.icon className="h-5 w-5" />
                  <span className="text-[11px] font-medium text-center leading-tight">
                    {item.mobileLabel ?? item.label}
                  </span>
                </button>
              ))}
          </div>
          <button
            type="button"
            onClick={() => {
              setMoreOpen(false);
              void signOut().catch(() => {
                window.location.assign("/hub/login");
              });
            }}
            className="guided-touch flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl border border-border px-4 py-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Sign out
          </button>
        </SheetContent>
      </Sheet>
    </>
  );
}
