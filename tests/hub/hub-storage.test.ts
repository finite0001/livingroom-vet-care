import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { clearOtherTabWork, hubDeviceStorage, hubStorageRule, hubStorageRules, hubTabStorage } from "../../src/hub/lib/hub-storage.ts";

const files = readdirSync("src/hub", { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file)).map((file) => `src/hub/${file}`);
// The list itself, the shared sign-out step, and two areas that still open browser
// storage themselves. Their key names are checked against the list below.
const opensStorage = (file: string) =>
  file === "src/hub/lib/hub-storage.ts" || file === "src/hub/contexts/session-draft-retention.ts" || ownStorage(file);
const ownStorage = (file: string) => file.startsWith("src/hub/features/payments/") || file.startsWith("src/hub/features/controlled-drugs/");

function visit(file: string, check: (node: ts.Node) => void) {
  const walk = (node: ts.Node) => { check(node); ts.forEachChild(node, walk); };
  walk(ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true));
}

test("hub code reaches browser storage only through the shared list", () => {
  const direct = files.filter((file) => {
    if (opensStorage(file)) return false;
    let found = false;
    visit(file, (node) => { if ((ts.isIdentifier(node) || ts.isStringLiteral(node)) && /^(session|local)Storage$/.test(node.text)) found = true; });
    return found;
  });
  assert.deepEqual(direct, [], "Use hubTabStorage or hubDeviceStorage from src/hub/lib/hub-storage.ts");
});

test("payment and controlled-drug keys are all in the shared list", () => {
  const missing: string[] = [];
  let seen = 0;
  for (const file of files.filter(ownStorage)) visit(file, (node) => {
    const text = ts.isTemplateExpression(node) ? node.head.text : ts.isStringLiteral(node) && node.text.endsWith(":") ? node.text : "";
    if (!/^[a-z][a-z0-9:.-]+:$/.test(text) || !/^lrv|intent|review:|recovery:/.test(text)) return;
    seen++;
    if (!hubStorageRule(text)) missing.push(`${file}: ${text}`);
  });
  assert.ok(seen >= 12, `Expected to recognise the known keys, saw ${seen}`);
  assert.deepEqual(missing, []);
});

test("an unlisted key, or one in the wrong place, cannot be written", () => {
  assert.throws(() => hubTabStorage.setItem("lrv:brand-new:staff-a", "x"), /not in the hub storage list/);
  assert.throws(() => hubDeviceStorage.setItem("lab-result-intent:staff-a:pet", "x"), /not in the hub storage list/);
  assert.throws(() => hubTabStorage.setItem("lrv:guided-mode", "x"), /not in the hub storage list/);
});

test("every kind of tab work is forgotten for anyone but the signed-in person", () => {
  const tab = hubStorageRules.filter((rule) => rule.area === "tab" && !rule.keptBecause);
  const make = () => {
    const keys = new Set(["unrelated", ...tab.flatMap(({ prefix }) => [`${prefix}v1:staff-a:pet`, `${prefix}v1:staff-b:pet`])]);
    return { keys, storage: { get length() { return keys.size; }, key: (i: number) => [...keys][i] ?? null, removeItem: (key: string) => void keys.delete(key) } };
  };
  const one = make();
  clearOtherTabWork(one.storage, "staff-a");
  assert.equal(one.keys.size, tab.length + 1);
  assert.equal([...one.keys].some((key) => key.includes("staff-b")), false);
  clearOtherTabWork(one.storage, null);
  assert.deepEqual([...one.keys], ["unrelated"]);
  // The kinds the security review found left behind.
  for (const key of ["lrv:diagnostic-action:", "native-estimate-draft:", "lrv:imaging-action:", "lrv-attachment-decision:", "lrv:clinical-note-configuration:"])
    assert.equal(hubStorageRule(key)?.area, "tab");
});

test("anything kept after sign-out says why", () => {
  for (const rule of hubStorageRules) if (rule.area === "device") assert.ok(rule.keptBecause.length > 20);
  // Adding another tab exception should be a deliberate decision.
  assert.deepEqual(hubStorageRules.filter((rule) => rule.area === "tab" && rule.keptBecause).map((rule) => rule.prefix), ["lrv:estimate-witness:", "lrv:estimate-publication:mutation:"]);
});
