import { useEffect, useState } from "react";
import { formatDay } from "../patient-360/model";
import type { createEstimateDraftApi, EstimateDraft } from "./estimate-api";
import { findSpecialPrices } from "./special-prices";
import { useStaffNames } from "./use-staff-names";

interface EstimateSpecialPricesProps {
  api: Pick<ReturnType<typeof createEstimateDraftApi>, "history">;
  estimateId: string;
}
/** Staff only: who set each special price on the saved estimate, and why. */
export function EstimateSpecialPrices({ api, estimateId }: EstimateSpecialPricesProps) {
  const [revisions, setRevisions] = useState<EstimateDraft[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void (async () => {
      const rows: EstimateDraft[] = [];
      let before: number | null = null;
      do {
        const page: Awaited<ReturnType<typeof api.history>> = await api.history(estimateId, before);
        rows.push(...page.revisions);
        before = page.has_more ? page.next_before_version : null;
      } while (live && before !== null);
      if (live) setRevisions(rows);
    })().catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [api, estimateId]);
  const prices = findSpecialPrices(revisions ?? []);
  const names = useStaffNames(prices.map((price) => price.set_by));
  if (failed) return <p role="status" className="text-sm">Who set the special prices could not be loaded.</p>;
  if (!prices.length) return null;
  return (
    <section aria-label="Special prices" className="space-y-2 rounded-md border p-3 text-sm">
      <h4 className="font-medium">Special prices</h4>
      <ul className="space-y-2">
        {prices.map((price) => (
          <li key={price.line_id}>
            <span className="font-medium">{price.description}</span> · set by {names[price.set_by] ?? "staff"} on {formatDay(price.set_at)}
            <span className="block whitespace-pre-wrap break-words">{price.reason}</span>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">Only staff see this.</p>
    </section>
  );
}
