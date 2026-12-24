import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { openPhone, phoneLabel, phoneUrl, usePhoneStatus } from "./phone-status";

interface PhoneButtonProps {
  ringing: boolean;
  onCall: boolean;
  onOpen: () => void;
  className?: string;
}

/** Quiet outline icon when idle; a labelled main button while ringing or on a call. */
export function PhoneButton({ ringing, onCall, onOpen, className }: PhoneButtonProps) {
  const busy = ringing || onCall;
  const label = phoneLabel({ ringing, onCall });
  const look = cn("h-11 shrink-0 rounded-full", busy ? "px-4" : "w-11 px-0", ringing && "animate-pulse", className);
  const face = <><Phone className="h-4 w-4" aria-hidden="true" />{busy && <span className="ml-2">{label}</span>}</>;
  return (
    <>
      <Button type="button" variant={busy ? "default" : "outline"} onClick={onOpen} aria-label={label} title={label} className={cn("hidden min-[440px]:inline-flex", look)}>
        {face}
      </Button>
      {/* The embedded phone needs a wider screen, so small ones open it in its own tab. */}
      <Button asChild variant={busy ? "default" : "outline"} className={cn("min-[440px]:hidden", look)}>
        <a href={phoneUrl} target="_blank" rel="noopener noreferrer" aria-label={label} title={label}>{face}</a>
      </Button>
    </>
  );
}

/** For page headers. Shows nothing where the phone is switched off. */
export function HeaderPhoneButton() {
  const { available, ringing, onCall } = usePhoneStatus();
  return available ? <PhoneButton ringing={ringing} onCall={onCall} onOpen={openPhone} /> : null;
}
