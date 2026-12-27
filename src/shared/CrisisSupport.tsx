import { crisisSupport } from "@/config/crisis-support";
import { cn } from "@/lib/utils";

interface CrisisSupportProps {
  /** "grief" sits quietly on end-of-life pages. "concern" answers something the person wrote. */
  tone?: "grief" | "concern";
  className?: string;
}

const linkClass = "whitespace-nowrap font-medium text-primary underline underline-offset-4";

export function CrisisSupport({ tone = "grief", className }: CrisisSupportProps) {
  return (
    <div
      role={tone === "concern" ? "alert" : "note"}
      aria-label="Support for you"
      className={cn("rounded-xl border border-border bg-background p-4 text-sm leading-relaxed text-foreground", className)}
    >
      <p>{crisisSupport[tone]} {crisisSupport.help}</p>
      <p className="mt-2">
        <a href={crisisSupport.callHref} className={linkClass}>Call 988</a>{" "}or{" "}
        <a href={crisisSupport.textHref} className={linkClass}>text 988</a>. {crisisSupport.danger}
      </p>
    </div>
  );
}
