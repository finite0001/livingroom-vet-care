import { useEffect, useState, type ReactNode } from "react";

interface InvoiceSectionProps {
  title: string;
  /** Unfinished work or an error inside: the section opens and cannot be closed. */
  needsAttention?: boolean;
  children: ReactNode;
}

/** A closed-by-default area. Its contents stay mounted, so drafts and recovery keep working. */
export function InvoiceSection({ title, needsAttention = false, children }: InvoiceSectionProps) {
  const [open, setOpen] = useState(needsAttention);
  useEffect(() => {
    if (needsAttention) setOpen(true);
  }, [needsAttention]);
  const shown = open || needsAttention;
  return (
    <details open={shown} className="rounded-md border px-4">
      <summary
        className="min-h-11 cursor-pointer py-3 font-medium"
        aria-disabled={needsAttention || undefined}
        onClick={(event) => {
          event.preventDefault();
          if (!needsAttention) setOpen(!shown);
        }}
      >
        {title}
        {needsAttention && <span className="ml-2 text-sm font-normal text-muted-foreground">Needs attention</span>}
      </summary>
      <div className="space-y-4 pb-4">{children}</div>
    </details>
  );
}
