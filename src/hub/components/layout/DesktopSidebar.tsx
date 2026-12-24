import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  LogOut,
} from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hub/contexts/auth-context";
import { useUnreadCount } from "@/hub/hooks/use-conversations";
import {
  areaClass,
  isNavItemActive,
  navGroups,
  settingsItem,
  type NavItem,
} from "./nav-items";

export function DesktopSidebar({ collapsed = false }: { collapsed?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { hasRole, signOut } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const {
    data: unreadCount,
    isError: unreadError,
    isPending: unreadPending,
  } = useUnreadCount();

  // Setup and admin screens are used rarely, so they start folded away.
  const [folded, setFolded] = useState<Record<string, boolean>>({ setup: true, admin: true });

  // Keep "you are here" in view: the menu can be taller than the window.
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [location.pathname, collapsed]);

  const renderItem = (item: NavItem & { badge?: number }) => {
    const active = isNavItemActive(item, location.pathname);
    return (
      <button
        key={item.path}
        onClick={() => navigate(item.path)}
        aria-current={active ? "page" : undefined}
        aria-label={
          item.path === "/hub/chats"
            ? `${item.label}, ${unreadError ? "unread count unavailable" : unreadPending ? "loading unread count" : `${unreadCount} unread for you`}`
            : undefined
        }
        className={cn(
          "relative flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
          areaClass[item.area],
          active
            ? "bg-sidebar-primary font-semibold text-sidebar-primary-foreground"
            : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
        )}
      >
        <item.icon className={cn("h-[18px] w-[18px] shrink-0", active ? "text-area" : "text-area-bright")} aria-hidden="true" />
        <span className="flex-1 text-left">{item.label}</span>
        {item.path === "/hub/chats" && unreadError && (
          <span className="text-xs">?</span>
        )}
        {!(item.path === "/hub/chats" && unreadError) &&
          (item.badge ?? 0) > 0 && (
            <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-terracotta px-1.5 text-[11px] font-bold text-primary-foreground">
              {item.badge! > 99 ? "99+" : item.badge}
            </span>
          )}
      </button>
    );
  };

  if (collapsed) return null;

  return (
    <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar">
      <div className="flex h-14 items-center gap-2.5 border-b border-sidebar-border px-4">
        <img
          src="/brand/living-room-vet-mark.svg"
          alt=""
          aria-hidden="true"
          width={36}
          height={36}
          className="h-9 w-9 shrink-0 rounded-lg bg-sidebar-primary object-contain p-1"
        />
        <span className="font-heading text-base font-semibold text-sidebar-accent-foreground">
          Hub
        </span>
        <span className="sr-only">The Living Room Vet staff hub</span>
      </div>
      <nav
        ref={navRef}
        className="flex-1 space-y-2 overflow-y-auto px-3 py-2"
        aria-label="Hub navigation"
      >
        {navGroups(isAdmin, hasRole("DVM")).map((group) => {
          const holdsPage = group.items.some((item) => isNavItemActive(item, location.pathname));
          const open = holdsPage || !folded[group.key];
          return (
            <div key={group.key}>
              <button
                type="button"
                aria-expanded={open}
                disabled={holdsPage}
                onClick={() => setFolded((v) => ({ ...v, [group.key]: open }))}
                className="flex w-full items-center justify-between rounded-lg px-3 py-1 text-xs font-semibold text-sidebar-foreground/75 transition-colors enabled:hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
              >
                {group.label}
                {!holdsPage && (
                  <ChevronDown
                    className={cn("h-3.5 w-3.5 transition-transform duration-200", open && "rotate-180")}
                    aria-hidden="true"
                  />
                )}
              </button>
              {open && (
                <div className="space-y-0.5">
                  {group.items.map((item) =>
                    item.path === "/hub/chats"
                      ? renderItem({ ...item, badge: unreadCount })
                      : renderItem(item),
                  )}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      <div className="space-y-0.5 border-t border-sidebar-border px-3 py-2">
        {renderItem(settingsItem)}
        <button
          onClick={() => signOut()}
          className="flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-sm font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <LogOut className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
          <span className="flex-1 text-left">Sign Out</span>
        </button>
      </div>
    </aside>
  );
}
