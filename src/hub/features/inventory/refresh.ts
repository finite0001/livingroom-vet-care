import type { QueryClient } from "@tanstack/react-query";
import { refreshMoney } from "../billing/refresh-money.ts";
import { refreshPatientReleases } from "../record-releases/refresh.ts";

/** Every list that shows a product, its unit, its price, its restock level or its stock.
 * Add a new product or stock list here, not to the screens that save. */
const productAndStockLists = [
  "inventory",
  "inventory-identity-products",
  "whogot-products",
  "care-vaccine-products",
  "vaccination-review-products",
  "vaccine-status",
  "prescription-products",
  "controlled-draft-products",
  "invoice-options",
  "procedure-service-catalog",
] as const;
/** Records written together with a stock change when a treatment or drug is charged. */
const chargedStockLists = ["treatments", "billing"] as const;

function refresh(cache: QueryClient, lists: readonly string[]) {
  return Promise.all(lists.map((list) => cache.invalidateQueries({ queryKey: [list] })));
}
/** Call after a confirmed product, restock-level or vaccine-information save. */
export function refreshProducts(cache: QueryClient) {
  return refresh(cache, productAndStockLists);
}
/** Call after a confirmed change to stock: receiving, adjusting, giving, dispensing or returning. */
export function refreshStock(cache: QueryClient, petId?: string) {
  return Promise.all([
    refresh(cache, productAndStockLists),
    refresh(cache, chargedStockLists),
    refreshMoney(cache),
    refreshPatientReleases(cache, petId),
  ]);
}
