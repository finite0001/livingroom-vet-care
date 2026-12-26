import {
  Activity,
  Banknote,
  Building2,
  CalendarCheck2,
  BellRing,
  CalendarDays,
  CalendarRange,
  Clock,
  ClipboardList,
  FileSignature,
  FileText,
  FolderOpen,
  Home,
  Inbox,
  LayoutDashboard,
  ListChecks,
  MessageSquare,
  Package,
  Send,
  Phone,
  PawPrint,
  Pill,
  PillBottle,
  Settings,
  Stethoscope,
  Ticket,
  UserCog,
  Users,
  type LucideIcon,
} from "lucide-react";
import { cloudtalkEnabled } from "../../../config/cloudtalk.ts";

export type NavArea = "today" | "messages" | "care" | "medicine" | "team" | "setup";

/** Whole class names, so Tailwind finds them and keeps their styles in the build. */
export const areaClass: Record<NavArea, string> = {
  today: "area-today",
  messages: "area-messages",
  care: "area-care",
  medicine: "area-medicine",
  team: "area-team",
  setup: "area-setup",
};

/**
 * Single source of truth for hub navigation. Both DesktopSidebar and
 * BottomTabBar consume this list so labels, paths and icons cannot drift.
 * Every item has a distinct icon.
 */
export interface NavItem {
  path: string;
  /** The page's one name: menu, page heading, browser tab and links all read it. */
  label: string;
  icon: LucideIcon;
  section: "workspace" | "tools" | "admin" | "settings";
  /** The part of the clinic this belongs to: sets its group and its color. */
  area: NavArea;
  /** Only the exact path lights this item (no child segments). */
  exact?: boolean;
  /**
   * Extra routes that belong to this item — usually detail pages whose URL
   * does not sit under `path` (e.g. `/hub/patient/:id` for Patients). A
   * prefix ending in "/" matches anything below it; otherwise it matches the
   * path itself and its child segments.
   */
  activePrefixes?: string[];
  /** Whether this item appears in the mobile bottom-tab bar. */
  tab?: boolean;
  /** Set-up pages only veterinarians and administrators can change; others are not shown them. */
  reviewersOnly?: boolean;
}

export const navItems: NavItem[] = [
  // Workspace
  { path: "/hub", label: "Home", icon: Home, section: "workspace", area: "today", exact: true, tab: true },
  { path: "/hub/chats", label: "Messages", icon: MessageSquare, section: "workspace", area: "messages", tab: true, activePrefixes: ["/hub/conversation/", "/hub/inbox/"] },
  ...(cloudtalkEnabled ? [{ path: "/hub/call", label: "Phone", icon: Phone, section: "workspace" as const, area: "messages" as const, activePrefixes: ["/hub/voicemails"] }] : []),
  { path: "/hub/tickets", label: "Tickets", icon: Ticket, section: "workspace", area: "today", tab: true, activePrefixes: ["/hub/ticket/"] },
  { path: "/hub/schedule", label: "Schedule", icon: CalendarDays, section: "workspace", area: "today", tab: true },
  { path: "/hub/tasks", label: "Daily tasks", icon: ListChecks, section: "workspace", area: "today" },
  { path: "/hub/inventory", label: "Inventory", icon: Package, section: "workspace", area: "medicine" },
  { path: "/hub/inquiries", label: "Website inquiries", icon: Inbox, section: "workspace", area: "messages" },
  { path: "/hub/clients", label: "Clients", icon: Users, section: "workspace", area: "care", activePrefixes: ["/hub/client/"] },
  { path: "/hub/patients", label: "Patients", icon: PawPrint, section: "workspace", area: "care", activePrefixes: ["/hub/patient/", "/hub/whogot"] },
  { path: "/hub/time", label: "My time", icon: Clock, section: "workspace", area: "team", activePrefixes: ["/hub/timesheet"] },
  { path: "/hub/team/time-off", label: "Time & leave", icon: CalendarCheck2, section: "workspace", area: "team" },
  { path: "/hub/team/people", label: "Pay & benefits", icon: Banknote, section: "workspace", area: "team", activePrefixes: ["/hub/team/payroll"] },

  // Tools
  { path: "/hub/tools/task-templates", label: "Task checklists", icon: ClipboardList, section: "tools", area: "setup", reviewersOnly: true },
  { path: "/hub/tools/appointment-catalog", label: "Visit types", icon: CalendarRange, section: "tools", area: "setup", reviewersOnly: true },
  { path: "/hub/tools/form-library", label: "Forms & waivers", icon: FileSignature, section: "tools", area: "setup" },
  { path: "/hub/tools/record-requests", label: "Records requests", icon: FolderOpen, section: "tools", area: "care" },
  { path: "/hub/tools/care-reminders", label: "Care reminders", icon: BellRing, section: "tools", area: "care" },
  { path: "/hub/deliveries", label: "Sent & scheduled", icon: Send, section: "tools", area: "messages" },
  { path: "/hub/tools/templates", label: "Message templates", icon: FileText, section: "tools", area: "setup" },
  { path: "/hub/clinic-settings", label: "Clinic settings", icon: Building2, section: "tools", area: "setup" },
  { path: "/hub/tools/refills", label: "Refills", icon: Pill, section: "tools", area: "medicine" },
  { path: "/hub/tools/pharmacies", label: "Pharmacy orders", icon: PillBottle, section: "tools", area: "medicine" },
  { path: "/hub/procedures", label: "Procedures", icon: Stethoscope, section: "tools", area: "care" },

  // Admin
  { path: "/hub/admin/operations", label: "Operations", icon: Activity, section: "admin", area: "setup", activePrefixes: ["/hub/admin/outbox", "/hub/tools/ezyvet"] },
  { path: "/hub/admin", label: "Reports", icon: LayoutDashboard, section: "admin", area: "setup", exact: true },
  { path: "/hub/admin/staff", label: "Staff accounts", icon: UserCog, section: "admin", area: "setup" },

  // Settings (rendered in the sidebar footer)
  { path: "/hub/settings", label: "Settings", icon: Settings, section: "settings", area: "setup" },
];

/** Pages people reach from another page instead of the menu, named here for the same reason. */
const subPageNames: Record<string, string> = {
  "/hub/inbox/review": "Unknown senders",
  "/hub/inbox/processing": "Message import problems",
  "/hub/voicemails": "Voicemail",
  "/hub/team/payroll": "Payroll",
};

/** Sidebar and "More" groups, in the order staff meet them during a day. */
const areaLabels: [NavArea, string][] = [
  ["today", "Today"],
  ["messages", "Messages"],
  ["care", "Clients & pets"],
  ["medicine", "Medicine"],
  ["team", "Team"],
  ["setup", "Setup"],
];

export interface NavGroup {
  key: string;
  label: string;
  area: NavArea;
  items: NavItem[];
}

/** The destinations this person uses, grouped by area. Settings sits apart. */
export function navGroups(isAdmin: boolean, isVeterinarian = false): NavGroup[] {
  const isReviewer = isAdmin || isVeterinarian;
  const groups: NavGroup[] = areaLabels.map(([area, label]) => ({
    key: area,
    label,
    area,
    items: navItems.filter((i) => i.area === area && i.section !== "admin" && i.section !== "settings" && (isReviewer || !i.reviewersOnly)),
  }));
  if (isAdmin) groups.push({ key: "admin", label: "Admin", area: "setup", items: adminItems });
  return groups;
}

export const workspaceItems = navItems.filter((i) => i.section === "workspace");
export const toolItems = navItems.filter((i) => i.section === "tools");
export const adminItems = navItems.filter((i) => i.section === "admin");
export const settingsItem = navItems.find((i) => i.section === "settings")!;
export const tabItems = navItems.filter((i) => i.tab);

/** `pathname` is `path` itself or (unless `exact`) one of its child segments. */
function matchesSegment(pathname: string, path: string, exact?: boolean): boolean {
  if (pathname === path) return true;
  if (exact) return false;
  return pathname.startsWith(path.endsWith("/") ? path : `${path}/`);
}

/**
 * Shared active-state rule for the sidebar and the bottom-tab bar. Matches on
 * whole path segments, so `/hub/client` does not light up on `/hub/clients`.
 */
export function isNavItemActive(item: Pick<NavItem, "path" | "exact" | "activePrefixes">, pathname: string): boolean {
  if (matchesSegment(pathname, item.path, item.exact)) return true;
  return item.activePrefixes?.some((prefix) => matchesSegment(pathname, prefix)) ?? false;
}

/**
 * The one name of a page. Headings (`<PageHeader path>`), browser titles and
 * links to a page read it from here, so renaming a page is a single edit above.
 */
export function pageName(path: string): string {
  const name = navItems.find((entry) => entry.path === path)?.label ?? subPageNames[path];
  if (!name) throw new Error(`No menu entry for ${path}`);
  return name;
}

/** The navigation item that owns a page, or undefined for pages outside the menu. */
export function activeNavItem(pathname: string): NavItem | undefined {
  return navItems.find((item) => isNavItemActive(item, pathname));
}
