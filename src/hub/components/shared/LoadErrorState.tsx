import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface LoadErrorStateProps {
  /** What failed to load, e.g. "Tickets" or "Your recent shifts". */
  label: string;
  /** A more specific sentence, when the caller has one worth showing. */
  detail?: string;
  /** When given, the state offers a retry button. */
  onRetry?: () => void;
  /** One row instead of a tall centered block, for a section inside a page. */
  compact?: boolean;
  className?: string;
}

/**
 * A load *error* state, deliberately different from an empty state. When a read
 * fails, an empty state tells the clinic "there is nothing here", which is a
 * different and much more dangerous statement than "we could not load this".
 * Every list that can fail to load gets this instead of its empty state.
 */
export function LoadErrorState({ label, detail, onRetry, compact = false, className }: LoadErrorStateProps) {
  const explanation = detail ?? "Nothing has been lost. The page could not reach the server — check the connection and try again.";
  if (compact) {
    return (
      <div role="alert" className={cn("flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-card p-4", className)}>
        <AlertTriangle className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
        <div className="min-w-0 flex-[1_1_14rem] text-sm">
          <p className="font-medium">{label} could not be loaded.</p>
          <p className="text-muted-foreground">{explanation}</p>
        </div>
        {onRetry && (
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw aria-hidden="true" />
            Try again
          </Button>
        )}
      </div>
    );
  }
  return (
    <div role="alert" className={cn("flex flex-col items-center justify-center px-4 py-16 text-center", className)}>
      <AlertTriangle className="mb-3 h-10 w-10 text-destructive" aria-hidden="true" />
      <p className="text-sm font-medium">{label} could not be loaded.</p>
      <p className="mt-1 max-w-sm text-xs text-muted-foreground">
        {explanation}
      </p>
      {onRetry && (
        <Button variant="outline" size="sm" className="mt-4 gap-1.5" onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Try again
        </Button>
      )}
    </div>
  );
}
