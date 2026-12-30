import { useEffect, useRef, useState } from "react";
import { Check, Copy, X } from "lucide-react";

import { Button, type ButtonProps } from "@/components/ui/button";
import { SwapLabel } from "@/components/ui/swap-label";

const RESET_AFTER_MS = 2500;

interface CopyButtonProps extends Omit<ButtonProps, "asChild" | "children" | "onClick" | "pending" | "pendingLabel" | "value"> {
  value: string;
  label: string;
  /** Show what to do instead. The button itself only says the copy failed. */
  onFailure: () => void;
  onCopied?: () => void;
  /** Set when the page shows its own "copied" message, so screen readers do not hear it twice. */
  quiet?: boolean;
}

/** Copies text and says "Copied" only after the browser confirms it. */
export function CopyButton({ value, label, onFailure, onCopied, quiet = false, ...props }: CopyButtonProps) {
  const [result, setResult] = useState<"idle" | "copied" | "failed">("idle");
  const latest = useRef(0);

  // A different value has not been copied yet, and an earlier copy no longer counts.
  useEffect(() => {
    setResult("idle");
    return () => { latest.current += 1; };
  }, [value]);

  useEffect(() => {
    if (result === "idle") return;
    const timer = window.setTimeout(() => setResult("idle"), RESET_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [result]);

  const copy = async () => {
    const attempt = ++latest.current;
    let copied = true;
    try { await navigator.clipboard.writeText(value); }
    catch { copied = false; }
    if (attempt !== latest.current) return;
    setResult(copied ? "copied" : "failed");
    if (copied) onCopied?.();
    else onFailure();
  };

  return (
    <>
      <Button type="button" {...props} onClick={() => void copy()}>
        <SwapLabel
          current={result}
          labels={{
            idle: <><Copy aria-hidden="true" />{label}</>,
            copied: <><Check aria-hidden="true" />Copied</>,
            failed: <><X aria-hidden="true" />Not copied</>,
          }}
        />
      </Button>
      {!quiet && <span role="status" className="sr-only">{result === "copied" ? "Copied" : ""}</span>}
    </>
  );
}
