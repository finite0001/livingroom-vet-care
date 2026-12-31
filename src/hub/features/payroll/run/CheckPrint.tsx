import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { money } from "../model";
import type { Check } from "./api";

/** Only the checks print: everything else on the page is hidden on paper. */
const printStyle = `@media print{body *{visibility:hidden}#check-print,#check-print *{visibility:visible}#check-print{position:absolute;inset:0 auto auto 0;width:100%}}`;

/** Each check as the server worded it, to print or to copy by hand. */
export function CheckPrint({ checks }: { checks: Check[] }) {
  const printable = checks.filter((c) => c.amountWords);
  if (!printable.length) return null;
  return (
    <div className="space-y-2">
      <style>{printStyle}</style>
      <div id="check-print" className="space-y-3">
        {printable.map((c, i) => (
          <article key={`${c.payeeName}-${i}`} aria-label={`Check for ${c.payeeName}`} className="break-inside-avoid space-y-2 rounded-lg border p-3 text-sm">
            <p className="flex flex-wrap justify-between gap-2">
              <span>Check {c.checkNumber ?? "(no number)"}</span>
              <span>{c.dateText ?? c.date}</span>
            </p>
            <p className="flex flex-wrap justify-between gap-2 font-medium">
              <span className="min-w-0 break-words">Pay to {c.payeeName}</span>
              <span className="tabular-nums">{c.amountDigits ?? money(c.amountCents)}</span>
            </p>
            <p className="break-words">{c.amountWords}</p>
            {c.payeeAddressLines?.map((line) => <p key={line}>{line}</p>)}
            {c.memo && <p className="text-muted-foreground">Memo: {c.memo}</p>}
            {!!c.stubLines?.length && (
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 border-t pt-2">
                {c.stubLines.map((l, n) => (
                  <div key={n} className="contents">
                    <dt>{l.label}</dt>
                    <dd className="text-right tabular-nums">{money(l.cents)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </article>
        ))}
      </div>
      <Button type="button" variant="outline" onClick={() => window.print()}>
        <Printer aria-hidden /> Print the checks
      </Button>
    </div>
  );
}
