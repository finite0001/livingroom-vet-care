import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Tables } from "@/integrations/supabase/types";
import { cn } from "@/lib/utils";
import { confirmationMethods, describeConfirmation, type ClientConfirmation } from "./client-confirmation";
import { useRecordClientConfirmation } from "./use-client-confirmations";

interface MarkProps {
  confirmation: ClientConfirmation | undefined;
  className?: string;
}

/** Quiet text, not a status: the visit is still only booked. */
export function ClientConfirmedMark({ confirmation, className }: MarkProps) {
  if (!confirmation?.confirmed) return null;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-medium text-foreground/80", className)}>
      <Check className="h-3.5 w-3.5" aria-hidden="true" />
      <span>Client confirmed</span>
    </span>
  );
}

interface DialogProps {
  visit: Tables<"appointments">;
  petName: string;
  confirmation: ClientConfirmation | undefined;
  close: () => void;
}

export function ClientConfirmationDialog({ visit, petName, confirmation, close }: DialogProps) {
  const record = useRecordClientConfirmation(close);
  const confirmed = confirmation?.confirmed;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !record.isPending) close(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Client confirmed</DialogTitle>
          <DialogDescription>
            {confirmed ? describeConfirmation(confirmation) : `How did ${petName}'s family confirm?`}
          </DialogDescription>
        </DialogHeader>
        {confirmed ? (
          <Button variant="outline" className="min-h-11" disabled={record.isPending}
            onClick={() => record.mutate({ visit, current: confirmation })}>
            Undo
          </Button>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {confirmationMethods.map(({ value, label }) => (
              <Button key={value} variant="outline" className="min-h-11" disabled={record.isPending}
                onClick={() => record.mutate({ visit, current: confirmation, method: value })}>
                {label}
              </Button>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
