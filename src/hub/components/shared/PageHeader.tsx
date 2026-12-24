import { PageTitle } from "@/hub/components/shared/PageTitle";
import type { ReactNode } from "react";

interface HeaderContent {
  /** One or two plain sentences. May hold a link. */
  description?: ReactNode;
  /** The page's main action first, as a default-size Button. */
  actions?: ReactNode;
}

interface MenuPageHeader extends HeaderContent {
  /** This page's path in nav-items.ts, which supplies its name everywhere. */
  path: string;
  title?: never;
}

interface CustomPageHeader extends HeaderContent {
  path?: never;
  /** Only for pages that are not in the menu. */
  title: ReactNode;
}

/**
 * The one header for hub screens. Put it first inside PageShell, so the title,
 * its icon and the main action sit in the same place on every page. Pages in
 * the menu pass `path`; it also sets the browser tab, so skip usePageTitle.
 */
export function PageHeader({ path, title, description, actions }: MenuPageHeader | CustomPageHeader) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        {path ? <PageTitle path={path} /> : <PageTitle>{title}</PageTitle>}
        {description && (
          <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{description}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
