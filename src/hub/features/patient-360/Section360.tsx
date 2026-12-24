import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ANCHOR_OFFSET, sectionAnchor } from "./model";

interface Section360Props {
  id: string;
  children: ReactNode;
  className?: string;
}

/** Deep-link target inside a 360 tab (`?tab=…&section=<id>`). */
export function Section360({ id, children, className }: Section360Props) {
  return (
    <div id={sectionAnchor(id)} tabIndex={-1} className={cn(ANCHOR_OFFSET, "focus:outline-none", className)}>
      {children}
    </div>
  );
}
