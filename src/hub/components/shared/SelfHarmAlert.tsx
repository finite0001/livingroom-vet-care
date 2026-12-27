import { crisisSupport, mentionsSelfHarm } from "@/config/crisis-support";

interface SelfHarmAlertProps {
  /** What the client wrote. */
  text: string | null;
}

/** Asks staff to act when a client's own words suggest they may harm themselves. */
export function SelfHarmAlert({ text }: SelfHarmAlertProps) {
  if (!text || !mentionsSelfHarm(text)) return null;
  return (
    <p role="note" className="mt-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm font-medium text-foreground">
      This person may be thinking about harming themselves. If no one has called them yet, call now. They can call or text{" "}
      <a href={crisisSupport.callHref} className="underline underline-offset-4">988</a> at any time. If they are in immediate danger, call 911.
    </p>
  );
}
