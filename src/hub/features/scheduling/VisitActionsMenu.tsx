import { CalendarCog, CalendarCheck, CalendarX, UserX, ClipboardList, FileText, Mic, MoreHorizontal, PackageCheck } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Tables } from "@/integrations/supabase/types";
import { patientHref } from "../patient-360/model";
import { CloseVisitDialog } from "./CloseVisitDialog";
import { didNotHappen, visitActions } from "./visit-status";
import { appointmentDictationHref, appointmentEncounterHref } from "../clinical/appointment-dictation/model";

interface VisitActionsMenuProps {
  row: Tables<"appointments">;
  petName: string;
  /** Leave out where the visit card itself already opens the editor. */
  onEdit?: () => void;
  onUse?: () => void;
  onClientConfirmation: () => void;
  clientConfirmed: boolean;
}

const itemClass = "min-h-11 gap-3 px-3";
const iconClass = "h-4 w-4 text-muted-foreground";

/** Everything staff can do with a visit besides its one next step. */
export function VisitActionsMenu({ row, petName, onEdit, onUse, onClientConfirmation, clientConfirmed }: VisitActionsMenuProps) {
  const pendingDialog = useRef<(() => void) | null>(null);
  const [closing, setClosing] = useState<"CANCELLED" | "NO_SHOW" | null>(null);
  const attended = !didNotHappen(row);
  const showUse = onUse && row.visit_type !== "teleconsult";
  const booked = row.status === "SCHEDULED";
  if (!row.pet_id && !onEdit && !showUse && !booked) return null;

  return (
    <>
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="min-h-11" aria-label={`More for ${petName}`}>
          <MoreHorizontal aria-hidden="true" /> More
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-52"
        onCloseAutoFocus={(event) => {
          // Open a chosen dialog only once the menu is gone, so the two never
          // compete for focus or the Escape key.
          const open = pendingDialog.current;
          if (!open) return;
          pendingDialog.current = null;
          event.preventDefault();
          open();
        }}
      >
        {booked && (
          <DropdownMenuItem className={itemClass} onSelect={() => { pendingDialog.current = onClientConfirmation; }}>
            <CalendarCheck className={iconClass} aria-hidden="true" />
            {clientConfirmed ? "Client confirmation" : "Mark client confirmed"}
          </DropdownMenuItem>
        )}
        {row.pet_id && attended && (
          <>
            <DropdownMenuItem asChild className={itemClass}>
              <Link to={appointmentEncounterHref(row.pet_id, row.id)}>
                <FileText className={iconClass} aria-hidden="true" /> Open encounter
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild className={itemClass}>
              <Link to={appointmentDictationHref(row.pet_id, row.id)}>
                <Mic className={iconClass} aria-hidden="true" /> Open dictation
              </Link>
            </DropdownMenuItem>
          </>
        )}
        {row.pet_id && (
          <DropdownMenuItem asChild className={itemClass}>
            <Link to={`${patientHref(row.pet_id, "medical", "treatments")}&usage_appointment=${row.id}`}>
              <ClipboardList className={iconClass} aria-hidden="true" /> Visit treatments
            </Link>
          </DropdownMenuItem>
        )}
        {showUse && (
          <DropdownMenuItem className={itemClass} onSelect={() => { pendingDialog.current = onUse; }}>
            <PackageCheck className={iconClass} aria-hidden="true" /> Resource use
          </DropdownMenuItem>
        )}
        {onEdit && (
          <DropdownMenuItem className={itemClass} onSelect={() => { pendingDialog.current = onEdit; }}>
            <CalendarCog className={iconClass} aria-hidden="true" /> Edit
          </DropdownMenuItem>
        )}
        {booked && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem className={itemClass} onSelect={() => { pendingDialog.current = () => setClosing("CANCELLED"); }}>
              <CalendarX className={iconClass} aria-hidden="true" /> {visitActions.CANCELLED.label}…
            </DropdownMenuItem>
            <DropdownMenuItem className={itemClass} onSelect={() => { pendingDialog.current = () => setClosing("NO_SHOW"); }}>
              <UserX className={iconClass} aria-hidden="true" /> {visitActions.NO_SHOW.label}…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
    {closing && <CloseVisitDialog visit={row} petName={petName} status={closing} close={() => setClosing(null)} />}
    </>
  );
}
