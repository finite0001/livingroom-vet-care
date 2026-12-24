import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { usePageTitle } from "@/hooks/use-page-title";
import { activeNavItem, areaClass, pageName } from "@/hub/components/layout/nav-items";
import { cn } from "@/lib/utils";

export interface MenuPageTitle {
  /** This page's path in nav-items.ts. The heading, browser tab, icon and color all come from there. */
  path: string;
  children?: never;
}

export interface CustomPageTitle {
  path?: never;
  /** For pages that are not in the menu, such as one patient or one ticket. */
  children: ReactNode;
}

type PageTitleProps = (MenuPageTitle | CustomPageTitle) & { className?: string };

function MenuName({ path }: MenuPageTitle) {
  const name = pageName(path);
  usePageTitle(name);
  return <>{name}</>;
}

/**
 * The one page heading for hub screens. The colored icon is the same one shown
 * in the menu, so people can see at a glance which area they are in.
 */
export function PageTitle({ path, children, className }: PageTitleProps) {
  const item = activeNavItem(useLocation().pathname);
  return (
    <h1
      className={cn(
        "flex min-w-0 items-center gap-3 font-heading text-xl font-semibold text-foreground md:text-2xl",
        className,
      )}
    >
      {item && (
        <span className={cn("area-tile h-9 w-9 rounded-lg", areaClass[item.area])} aria-hidden="true">
          <item.icon className="h-5 w-5" />
        </span>
      )}
      <span className="min-w-0">{path ? <MenuName path={path} /> : children}</span>
    </h1>
  );
}
