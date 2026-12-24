import { type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  /** One row instead of a tall centered block, for a section or a filtered list. */
  compact?: boolean;
  className?: string;
}

export function EmptyState({ icon: Icon, title, description, actionLabel, onAction, compact = false, className }: EmptyStateProps) {
  if (compact) {
    return (
      <div className={cn("flex flex-wrap items-center gap-3 rounded-lg border bg-card p-4", className)}>
        <span className="area-tile h-9 w-9 rounded-lg" aria-hidden="true">
          <Icon className="h-5 w-5" />
        </span>
        <div role="status" className="min-w-0 flex-[1_1_14rem] text-sm">
          <p className="font-medium text-foreground">{title}</p>
          {description && <p className="text-muted-foreground">{description}</p>}
        </div>
        {actionLabel && onAction && (
          <Button type="button" variant="outline" size="sm" onClick={onAction}>
            {actionLabel}
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className={cn("flex flex-1 flex-col items-center justify-center gap-3 p-12 text-center animate-fade-in", className)}>
      <div className="area-tile h-14 w-14 rounded-2xl">
        <Icon className="h-7 w-7" aria-hidden="true" />
      </div>
      <h3 className="text-base font-semibold text-foreground">{title}</h3>
      {description && <p className="text-sm text-muted-foreground max-w-[260px]">{description}</p>}
      {actionLabel && onAction && (
        <Button variant="outline" size="sm" onClick={onAction} className="mt-1">
          {actionLabel}
        </Button>
      )}
    </div>
  );
}
