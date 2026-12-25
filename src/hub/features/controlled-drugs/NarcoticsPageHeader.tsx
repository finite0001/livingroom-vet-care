import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/hub/components/shared/PageHeader";

interface NarcoticsPageHeaderProps {
  readonly title: string;
  readonly description?: string;
  /** This page's own links, shown before the shared tools. */
  readonly children?: ReactNode;
  /** Off where the page is itself one of the tools. */
  readonly tools?: boolean;
  readonly label?: string;
}
/** Shared hub header, then the page's links and the two narcotics tools below the title. */
export function NarcoticsPageHeader({ title, description, children, tools = true, label = "Narcotics tools" }: NarcoticsPageHeaderProps) {
  return <div className="space-y-3"><PageHeader title={title} description={description} />
    <nav aria-label={label} className="flex flex-wrap gap-2">{children}
      {tools && <><Button asChild variant="outline" className="min-h-11"><Link to="/hub/inventory/narcotics/reports">Reports and supporting files</Link></Button>
        <Button asChild variant="outline" className="min-h-11"><Link to="/hub/inventory/narcotics/recovery">Backup and recovery</Link></Button></>}
    </nav></div>;
}
