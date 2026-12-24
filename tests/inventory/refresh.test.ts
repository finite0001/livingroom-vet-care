import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { QueryClient } from "@tanstack/react-query";
import { refreshProducts, refreshStock } from "../../src/hub/features/inventory/refresh.ts";

const root = new URL("../../src/hub/", import.meta.url);
/** The list name of every cached query that reads products or lot balances. */
function stockListNames(): Set<string> {
  const names = new Set<string>();
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(file)) continue;
    const source = readFileSync(new URL(file, root), "utf8");
    for (const query of source.split("useQuery(").slice(1)) {
      const key = /queryKey: \["([\w-]+)"/.exec(query);
      const body = query.slice(0, query.search(/\n {2}\}|\n\s*\} ?\)/) + 1 || undefined);
      if (key && /from\("catalog_products"\)|=> products\(|=> lots\(|listReviewVaccineProducts\(/.test(body))
        names.add(key[1]);
    }
  }
  return names;
}
test("one refresh reaches every product and stock list", async () => {
  const names = stockListNames();
  assert.ok(names.has("inventory") && names.has("prescription-products") && names.size >= 6, [...names].join());
  for (const refresh of [refreshProducts, refreshStock]) {
    const cache = new QueryClient();
    for (const name of names) cache.setQueryData([name, "scope"], []);
    await refresh(cache);
    for (const name of names)
      assert.equal(cache.getQueryState([name, "scope"])?.isInvalidated, true, `${name} is not refreshed`);
  }
});
