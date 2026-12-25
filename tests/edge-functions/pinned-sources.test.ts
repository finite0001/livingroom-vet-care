import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";

const root = "supabase/functions";
const names = readdirSync(root).filter((name) => existsSync(`${root}/${name}/index.ts`));

// esm.sh rebuilt tslib 2.8.1 in October 2026. The version was the same, the bytes were not, and every
// function that locked the old bytes stopped loading. A published npm version cannot change.
test("functions with a lockfile take no code from a CDN that rebuilds pinned versions", () => {
  const locked = names.filter((name) => existsSync(`${root}/${name}/deno.lock`));
  assert.ok(locked.length >= 40);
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

interface SourceImport {
  file: string;
  source: string;
}

// Everything one function loads, followed through its own and shared files.
function importsOf(file: string, seen = new Set<string>()): SourceImport[] {
  if (seen.has(file)) return [];
  seen.add(file);
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)["']([^"'\s,]+)["']/g)].flatMap(([, source]) =>
    source.startsWith(".") ? importsOf(join(dirname(file), source), seen) : [{ file: relative(root, file), source }]);
}

test("every function loads only exact versions", () => {
  assert.ok(names.length >= 40);
  for (const name of names) {
    const imports = importsOf(`${root}/${name}/index.ts`);
    for (const { file, source } of imports) {
      if (source.startsWith("node:")) continue;
      // A bare name is resolved by the function's own deno.json.
      const target = /^[a-z@]/.test(source) && !source.includes(":")
        ? JSON.parse(readFileSync(`${root}/${name}/deno.json`, "utf8")).imports?.[source] ?? source
        : source;
      assert.match(target, /^(npm:(@[a-z0-9-]+\/)?[a-z0-9-]+@\d+\.\d+\.\d+(\/.*)?|https:\/\/deno\.land\/std@\d+\.\d+\.\d+\/.+)$/, `${name}: ${file} loads ${source}`);
    }
  }
});

// These name exact versions but do not yet lock what those packages load. Remove a name once
// the function has a lockfile. Never add one.
const withoutLockfile = [
  "capture-inbound-attachment", "cleanup-abandoned-attachment", "invoice-checkout", "invoice-refund",
  "payment-collection", "payment-status", "prepare-external-record", "prepare-lab-report",
  "prepare-payment-collection", "process-stripe-events", "public-contact", "read-inbound-attachment",
  "recover-payment-collection", "resend-webhook", "stripe-webhook", "twilio-webhook",
  "verify-conversation-attachment", "verify-payment-reconciliation",
];

test("every other function that loads outside code has its own lockfile", () => {
  const unlocked = names.filter((name) =>
    !existsSync(`${root}/${name}/deno.lock`) &&
    importsOf(`${root}/${name}/index.ts`).some(({ source }) => !source.startsWith("node:")));
  assert.deepEqual(unlocked, withoutLockfile);
});
