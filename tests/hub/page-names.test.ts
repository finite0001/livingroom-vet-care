import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { navItems, pageName } from "../../src/hub/components/layout/nav-items.ts";

const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

/** Home greets the person by name instead of showing a page name. */
const noPageName = new Set(["/hub"]);
/** Shown only when the phone service is switched on, so it is absent from some builds. */
const optional = "/hub/call";

const app = read("src/App.tsx");
function pageSource(path: string): string {
  const component = app.match(new RegExp(`<Route path="${path}" element=\\{[^<]*<(\\w+)`))?.[1];
  assert.ok(component, `${path} has a route`);
  const file = app.match(new RegExp(`const ${component} = lazy\\(\\(\\) => import\\("(?:@/|\\./)([^"]+)"\\)`))?.[1];
  assert.ok(file, `${component} is a page file`);
  return read(`src/${file}.tsx`);
}
const readsMenuName = (source: string, path: string) =>
  new RegExp(`<Page(?:Header|Title)\\s+path="${path}"`).test(source);

test("every page in the menu takes its heading and browser title from the menu", () => {
  for (const { path } of navItems) {
    if (noPageName.has(path) || path === optional) continue;
    const source = pageSource(path);
    assert.ok(readsMenuName(source, path), `${path} must use <PageHeader path="${path}"> so its name matches the menu`);
    assert.doesNotMatch(source, /usePageTitle\(/, `${path} must not set a second browser title`);
  }
});

test("every heading and link that asks for a page name asks for a real page", () => {
  const files = readdirSync(new URL("src/hub/", root), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx"));
  for (const file of files) {
    const source = read(`src/hub/${file}`);
    for (const [, path] of source.matchAll(/(?:<Page(?:Header|Title)\s+path=|pageName\()"([^"]+)"/g)) {
      if (path !== optional) assert.ok(pageName(path), `${file}: ${path}`);
    }
  }
});

test("asking for the name of a page outside the menu is an error, not a blank heading", () => {
  assert.throws(() => pageName("/hub/no-such-page"), /No menu entry/);
});
