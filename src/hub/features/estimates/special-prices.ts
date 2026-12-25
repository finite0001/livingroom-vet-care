import type { EstimateDraft } from "./estimate-api.ts";

export interface SpecialPrice {
  line_id: string;
  description: string;
  reason: string;
  set_by: string;
  set_at: string;
}
/**
 * Whoever saved the latest revision may not have set the price, so follow each line back to the
 * revision where its current price and reason first appeared. Revisions are newest first.
 */
export function findSpecialPrices(revisions: EstimateDraft[]): SpecialPrice[] {
  const [latest, ...older] = revisions;
  return (latest?.fields.lines ?? []).flatMap((line) => {
    if (!line.pricing_reason) return [];
    const key = JSON.stringify([line.pricing_reason, priceOf(line)]);
    let source = latest;
    for (const revision of older) {
      const before = revision.fields.lines.find((row) => row.id === line.id);
      if (!before || JSON.stringify([before.pricing_reason, priceOf(before)]) !== key) break;
      source = revision;
    }
    return [{ line_id: line.id, description: line.description, reason: line.pricing_reason, set_by: source.updated_by, set_at: source.updated_at }];
  });
}
function priceOf(line: EstimateDraft["fields"]["lines"][number]) {
  return line.pricing.kind === "unit" ? ["unit", line.pricing.unit_price_cents] : ["allocated", line.pricing.amount_cents];
}
