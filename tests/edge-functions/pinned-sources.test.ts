import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const root = "supabase/functions";
const names = readdirSync(root).filter((name) => existsSync(`${root}/${name}/index.ts`));

// esm.sh rebuilt tslib 2.8.1 in October 2026. The version was the same, the bytes were not, and every
// function that locked the old bytes stopped loading. A published npm version cannot change.
test("functions with a lockfile take no code from a CDN that rebuilds pinned versions", () => {
  const locked = names.filter((name) => existsSync(`${root}/${name}/deno.lock`));
  assert.ok(locked.length >= 25);
  for (const name of locked)
    assert.doesNotMatch(readFileSync(`${root}/${name}/deno.lock`, "utf8"), /esm\.sh/, name);
});

test("every locked function uses the same Supabase client", () => {
  const versions = new Set<string>();
  for (const name of names) {
    if (!existsSync(`${root}/${name}/deno.lock`)) continue;
    for (const [, version] of readFileSync(`${root}/${name}/deno.lock`, "utf8").matchAll(/"npm:@supabase\/supabase-js@([^"]+)"/g))
      versions.add(version);
  }
  assert.deepEqual([...versions], ["2.110.3"]);
});
