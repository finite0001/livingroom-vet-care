import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { plainLabel, readFailed, recordedEventLabels, reviewEventLabels, witnessBasisLabels } from "../../src/hub/features/controlled-drugs/labels.ts";
import { reviewEventKindSchema } from "../../src/hub/features/controlled-drugs/record-review/queue-model.ts";

const root = new URL("../../src/hub/features/controlled-drugs/", import.meta.url);
test("every recorded action has a plain name and an unknown code is shown as recorded", () => {
  for (const kind of reviewEventKindSchema.options) { assert.ok(reviewEventLabels[kind]); assert.ok(recordedEventLabels[kind]); }
  assert.equal(plainLabel(witnessBasisLabels, "physical_record"), "Physical observation");
  assert.equal(plainLabel(witnessBasisLabels, "new_code"), "new_code");
  assert.equal(plainLabel(witnessBasisLabels, "constructor"), "constructor");
  assert.equal(plainLabel(witnessBasisLabels, null), "Not recorded");
});
test("a failed read says nothing was submitted and never claims an uncertain save", () => {
  assert.match(readFailed("The list"), /^The list could not load\. Nothing was submitted\./);
  assert.doesNotMatch(readFailed("The list"), /could not be confirmed/);
});
test("screens take words and times from the shared sources", () => {
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".tsx"));
  assert.ok(files.length > 30);
  for (const name of files) {
    const source = readFileSync(new URL(name, root), "utf8");
    assert.doesNotMatch(source, /toLocaleString\(|replace\(\/_\/g|<Label[^>]*>[^<]*UTC|resolvedOptions\(\)/, name);
  }
});
