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
  areaClass,
  isNavItemActive,
  navGroups,
  settingsItem,
  tabItems,
  type NavItem,
} from "./nav-items";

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

  // Everything that is not already a tab, under the same headings as the sidebar.
  const moreGroups = navGroups(isAdmin)
    .map((group) => ({
      ...group,
      items: group.key === "setup"
        ? [...group.items, settingsItem]
        : group.items.filter((item) => !item.tab),
    }))
    .filter((group) => group.items.length > 0);
  const isMoreActive = moreGroups.some((group) => group.items.some(isActive));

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
                areaClass[tab.area],
                active
                  ? "bg-area-soft text-area"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <tab.icon
                className="h-5 w-5"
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
              ? "bg-accent text-accent-foreground"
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
        <SheetContent
          side="bottom"
          className="flex max-h-[85vh] flex-col gap-3 rounded-t-3xl px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-5 supports-[height:100dvh]:max-h-[85dvh]"
        >
          <SheetHeader className="shrink-0">
            <SheetTitle className="text-base">More</SheetTitle>
          </SheetHeader>
          <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-1">
            {moreGroups.map((group) => (
              <section key={group.key} aria-label={group.label}>
                <h3 className="px-1 text-xs font-semibold text-muted-foreground">{group.label}</h3>
                <div className="mt-1 grid grid-cols-2 gap-1">
                  {group.items.map((item) => {
                    const active = isActive(item);
                    return (
                      <button
                        key={item.path}
                        type="button"
                        aria-current={active ? "page" : undefined}
                        onClick={() => {
                          navigate(item.path);
                          setMoreOpen(false);
                        }}
                        className={cn(
                          "flex min-h-11 min-w-0 items-center gap-2.5 rounded-xl p-1 text-left text-foreground transition-colors hover:bg-accent",
                          areaClass[item.area],
                          active && "bg-area-soft font-semibold text-area",
                        )}
                      >
                        <span className="area-tile h-9 w-9 rounded-lg" aria-hidden="true">
                          <item.icon className="h-5 w-5" />
                        </span>
                        <span className="min-w-0 text-sm font-medium leading-tight [overflow-wrap:anywhere]">
                          {item.mobileLabel ?? item.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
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
            className="guided-touch flex min-h-[44px] w-full shrink-0 items-center justify-center gap-2 rounded-2xl border border-border px-4 py-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Sign out
          </button>
        </SheetContent>
      </Sheet>
    </>
  );
}
