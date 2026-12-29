import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

interface SwapLabelProps {
  /** Every label this control can show. The space fits the widest, so the control never changes size. */
  labels: Record<string, ReactNode>;
  /** Which label shows now. The others are hidden from the page and from screen readers. */
  current: string;
}

/** Cross-fades between labels in place. Nothing moves on first paint. */
export function SwapLabel({ labels, current }: SwapLabelProps) {
  return (
    <span className="inline-grid items-center justify-items-center">
      {Object.entries(labels).map(([name, label]) => (
        <span
          key={name}
          aria-hidden={name === current ? undefined : true}
          className={cn(
            "col-start-1 row-start-1 inline-flex items-center justify-center gap-2 transition-[opacity,visibility] duration-instant motion-reduce:transition-none",
            name !== current && "invisible opacity-0",
          )}
        >
          {label}
        </span>
      ))}
    </span>
  );
}
