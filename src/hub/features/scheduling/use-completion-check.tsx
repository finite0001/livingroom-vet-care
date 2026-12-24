import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/hub/contexts/auth-context";
import { appointmentEncounterHref } from "../clinical/appointment-dictation/model";
import { readProcedureVisit } from "../procedures/use-procedure-visit";
import { completionGaps, listNames, type CompletionGaps } from "./completion-check";

export interface CompletionTarget {
  /** Null while the visit, or its change of patient, has not been saved: nothing can be linked yet. */
  saved: { id: string; petId: string; clientId: string } | null;
  /** Procedures were changed but not saved, so their consents are unknown. */
  unsavedProcedures?: boolean;
  /** Where the visit's consents are handled: an action here, or a link to it. */
  reviewConsent?: (() => void) | string;
  proceed: () => void;
  onWarning?: () => void;
}
interface Warning {
  target: CompletionTarget;
  gaps: CompletionGaps | null;
}

const row = "space-y-2 rounded-md border bg-muted p-3 text-sm";

/**
 * The one check before a visit is completed. Nothing missing: it completes straight away.
 * Something missing, or a check that could not load: staff see it and decide.
 */
export function useCompletionCheck() {
  const { session } = useAuth();
  const [checking, setChecking] = useState(false);
  const [open, setOpen] = useState(false);
  const [warning, setWarning] = useState<Warning | null>(null);
  const afterClose = useRef<(() => void) | null>(null);

  function warn(target: CompletionTarget, gaps: CompletionGaps | null) {
    setWarning({ target, gaps });
    setOpen(true);
    target.onWarning?.();
  }
  async function check(target: CompletionTarget) {
    if (checking) return;
    if (!target.saved) return warn(target, { note: true, consents: [] });
    setChecking(true);
    let gaps: CompletionGaps | null = null;
    try {
      gaps = completionGaps(await readProcedureVisit({
        actorId: session?.user.id ?? "", appointmentId: target.saved.id,
        petId: target.saved.petId, clientId: target.saved.clientId,
      }, AbortSignal.timeout(10_000)));
    } catch {
      // Stated in the dialog below.
    } finally {
      setChecking(false);
    }
    if (gaps && !gaps.note && !gaps.consents.length && !target.unsavedProcedures) {
      setOpen(false);
      return target.proceed();
    }
    warn(target, gaps);
  }
  /** Run a follow-on dialog only once this one is gone, so they never compete for focus. */
  function closeThen(action: () => void) {
    afterClose.current = action;
    setOpen(false);
  }

  const { target, gaps } = warning ?? {};
  const consentLabel = "Review consent";
  const dialog = target && (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto"
        onCloseAutoFocus={(event) => {
          const next = afterClose.current;
          if (!next) return;
          afterClose.current = null;
          event.preventDefault();
          next();
        }}>
        <DialogHeader>
          <DialogTitle>Before you complete this visit</DialogTitle>
          <DialogDescription>
            {gaps ? "Something is missing." : "We couldn't check this visit's note and consents."}
          </DialogDescription>
        </DialogHeader>
        {!gaps && (
          <Button className="min-h-11" disabled={checking} onClick={() => void check(target)}>Check again</Button>
        )}
        {gaps?.note && (
          <div className={row}>
            <p>No medical note is linked to this visit. One can't be linked after you complete it.</p>
            {target.saved && (
              <Button asChild className="min-h-11 w-full">
                <Link to={appointmentEncounterHref(target.saved.petId, target.saved.id)}>Open the note</Link>
              </Button>
            )}
          </div>
        )}
        {gaps && gaps.consents.length > 0 && (
          <div className={row}>
            <p>Consent isn't approved for {listNames(gaps.consents)}.</p>
            {typeof target.reviewConsent === "string" ? (
              <Button asChild className="min-h-11 w-full"><Link to={target.reviewConsent}>{consentLabel}</Link></Button>
            ) : target.reviewConsent && (
              <Button className="min-h-11 w-full" onClick={() => closeThen(target.reviewConsent as () => void)}>{consentLabel}</Button>
            )}
          </div>
        )}
        {target.unsavedProcedures && (
          <p className={row}>Consents for the procedures you just changed can't be checked until you save the visit.</p>
        )}
        <DialogFooter className="flex-col gap-2 sm:space-x-0">
          <Button variant="outline" className="min-h-11" onClick={() => setOpen(false)}>Go back</Button>
          <Button variant="outline" className="min-h-11" disabled={checking}
            onClick={() => { setOpen(false); target.proceed(); }}>
            Complete anyway
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { check, checking, dialog };
}
