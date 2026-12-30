// The fingerprint people sign must change when any single value in any yearly table changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lawFingerprintFor, lawValuesFor, lawVersionFor } from "../../supabase/functions/_shared/payroll/lawwatch/tables.ts";
import { denverTablesFor } from "../../supabase/functions/_shared/payroll/tax/tables/index.ts";
import { depositRulesFor } from "../../supabase/functions/_shared/payroll/schedule/rules.ts";
import { famliRulesFor } from "../../supabase/functions/_shared/payroll/filings/tables.ts";
import { runRulesFor } from "../../supabase/functions/_shared/payroll/runs/rules.ts";

type Holder = Record<string, unknown>;
/** Every single value inside `value`, with a way to swap it in the real table. */
function* leaves(value: unknown, path: string): Generator<{ path: string; holder: Holder; key: string }> {
  if (typeof value !== "object" || value === null) return;
  for (const key of Object.keys(value)) {
    const inner = (value as Holder)[key];
    if (typeof inner === "object" && inner !== null) yield* leaves(inner, `${path}.${key}`);
    else yield { path: `${path}.${key}`, holder: value as Holder, key };
  }
}
/** Null when the change leaves the year with no table for a payday, which the gate also refuses. */
function versionNow(): string | null {
  try {
    return lawFingerprintFor(2027);
  } catch {
    return null;
  }
}
const other = (v: unknown) => (typeof v === "number" ? v + 1 : typeof v === "boolean" ? !v : `${String(v)}x`);

test("changing any single value in the year's tables changes the fingerprint", () => {
  const before = lawFingerprintFor(2027);
  assert.match(before, /^[0-9a-f]{64}$/);
  let changed = 0;
  for (const { path, holder, key } of leaves(lawValuesFor(2027), "$")) {
    const was = holder[key];
    if (was === undefined) continue;
    holder[key] = other(was);
    const after = versionNow();
    holder[key] = was;
    assert.notEqual(after, before, path);
    changed += 1;
  }
  assert.ok(changed > 300, String(changed));
  assert.equal(lawFingerprintFor(2027), before);
});

test("the tables the old label left out are part of it", () => {
  const before = lawVersionFor(2027);
  assert.match(before, /^US-2027\.\d+\/CO-2027\.\d+\+[0-9a-f]{64}$/);
  for (const table of [denverTablesFor("2027-05-14"), depositRulesFor(2027).federal, famliRulesFor(2027), runRulesFor("2027-05-14").contractors] as unknown as Holder[]) {
    const key = Object.keys(table).find((k) => k !== "year" && typeof table[k] === "number")!;
    const was = table[key] as number;
    table[key] = was + 1;
    const after = lawVersionFor(2027);
    table[key] = was;
    assert.notEqual(after, before, key);
  }
  assert.throws(() => lawFingerprintFor(2028));
});
