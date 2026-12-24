import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

interface LoadingStateProps {
  /** What is loading, in plain words, e.g. "Loading records requests…". */
  label: string;
  /** Placeholder rows to draw. Use about as many as the page usually shows. */
  rows?: number;
  /** One quiet line, for a small section or inside a card. */
  compact?: boolean;
  className?: string;
}

/**
 * The one loading state for hub lists and sections. The words are always
 * visible, so a slow page never looks empty or finished.
 */
export function LoadingState({ label, rows = 3, compact = false, className }: LoadingStateProps) {
  return (
    <div role="status" className={cn("space-y-3", className)}>
      <p className="text-sm text-muted-foreground">{label}</p>
      {!compact &&
        Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-20 w-full rounded-lg" aria-hidden="true" />
        ))}
    </div>
  );
}
