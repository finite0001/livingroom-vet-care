import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface PageShellProps {
  children: ReactNode;
  className?: string;
}

/**
 * The one outer container for a hub page. Start it with PageHeader. Keep the
 * default width so titles line up from page to page; narrow the content inside
 * instead. AppShell already provides the page's <main>, so do not add another.
 */
export function PageShell({ children, className }: PageShellProps) {
  return (
    <div className={cn("mx-auto w-full max-w-6xl space-y-4 p-4 md:p-6", className)}>
      {children}
    </div>
  );
}
