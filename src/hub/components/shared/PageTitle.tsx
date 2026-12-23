import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { activeNavItem, areaClass } from "@/hub/components/layout/nav-items";
import { cn } from "@/lib/utils";

interface PageTitleProps {
  children: ReactNode;
  className?: string;
}

/**
 * The one page heading for hub screens. The colored icon is the same one shown
 * in the menu, so people can see at a glance which area they are in.
 */
export function PageTitle({ children, className }: PageTitleProps) {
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
      <span className="min-w-0">{children}</span>
    </h1>
  );
}
