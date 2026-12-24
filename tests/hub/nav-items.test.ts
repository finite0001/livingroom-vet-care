import { test } from "node:test";
import assert from "node:assert/strict";
import { activeNavItem, adminItems, areaClass, isNavItemActive, navGroups, navItems, settingsItem, tabItems } from "../../src/hub/components/layout/nav-items.ts";

const item = (path: string) => {
  const found = navItems.find((entry) => entry.path === path);
  assert.ok(found, `nav item ${path} exists`);
  return found;
};
const activeFor = (pathname: string) => navItems.filter((entry) => isNavItemActive(entry, pathname)).map((entry) => entry.path);

test("hub navigation exposes only the canonical scheduling workspace", () => {
  assert.equal(navItems.some(item => item.path === "/hub/schedule"), true);
  assert.equal(navItems.some(item => item.path === "/hub/appointments"), false);
  assert.equal(tabItems.filter(item => item.path === "/hub/schedule").length, 1);
});

test("active state matches whole path segments, not string prefixes", () => {
  assert.deepEqual(activeFor("/hub/client/c1"), ["/hub/clients"]);
  assert.deepEqual(activeFor("/hub/team/time-off"), ["/hub/team/time-off"]);
  assert.equal(isNavItemActive(item("/hub/schedule"), "/hub/schedule"), true);
  assert.equal(isNavItemActive(item("/hub/schedule"), "/hub/schedule/anything"), true);
  assert.equal(isNavItemActive(item("/hub/schedule"), "/hub/scheduler"), false);
});

test("Home and the admin dashboard light only on their exact path", () => {
  assert.deepEqual(activeFor("/hub"), ["/hub"]);
  assert.deepEqual(activeFor("/hub/admin"), ["/hub/admin"]);
  assert.deepEqual(activeFor("/hub/admin/operations"), ["/hub/admin/operations"]);
  assert.deepEqual(activeFor("/hub/admin/staff"), ["/hub/admin/staff"]);
});

test("detail pages highlight the list they belong to", () => {
  assert.deepEqual(activeFor("/hub/client/c1"), ["/hub/clients"]);
  assert.deepEqual(activeFor("/hub/patient/p1"), ["/hub/patients"]);
  assert.deepEqual(activeFor("/hub/whogot"), ["/hub/patients"]);
  assert.deepEqual(activeFor("/hub/whogot/source/performed/p1"), ["/hub/patients"]);
  assert.deepEqual(activeFor("/hub/ticket/t1"), ["/hub/tickets"]);
  assert.deepEqual(activeFor("/hub/conversation/x"), ["/hub/chats"]);
  assert.deepEqual(activeFor("/hub/inbox/review"), ["/hub/chats"]);
  assert.deepEqual(activeFor("/hub/admin/outbox"), ["/hub/admin/operations"]);
  assert.deepEqual(activeFor("/hub/admin/outbox/o1"), ["/hub/admin/operations"]);
  // A list path is not a prefix of its detail path: /hub/clients ≠ /hub/client/…
  assert.deepEqual(activeFor("/hub/clientsx"), []);
});

test("activePrefixes without a trailing slash still respect segment boundaries", () => {
  const phone = { path: "/hub/call", activePrefixes: ["/hub/voicemails"] };
  assert.equal(isNavItemActive(phone, "/hub/voicemails"), true);
  assert.equal(isNavItemActive(phone, "/hub/voicemails/v1"), true);
  assert.equal(isNavItemActive(phone, "/hub/voicemailsx"), false);
});

test("the time clock and the timesheet share one My time entry", () => {
  assert.equal(item("/hub/time").label, "My time");
  assert.equal(navItems.some((entry) => entry.path === "/hub/timesheet"), false);
  assert.deepEqual(activeFor("/hub/time"), ["/hub/time"]);
  assert.deepEqual(activeFor("/hub/timesheet"), ["/hub/time"]);
});

test("the retired ezyVet import is not in the menu but still belongs to Operations", () => {
  assert.equal(navItems.some((entry) => entry.path === "/hub/tools/ezyvet"), false);
  assert.deepEqual(activeFor("/hub/tools/ezyvet"), ["/hub/admin/operations"]);
});

test("set-up pages staff can only read are shown to veterinarians and administrators", () => {
  const shown = (isAdmin: boolean, isVeterinarian?: boolean) => navGroups(isAdmin, isVeterinarian).flatMap((group) => group.items).map((entry) => entry.path);
  for (const path of ["/hub/tools/task-templates", "/hub/tools/appointment-catalog"]) {
    assert.equal(shown(false).includes(path), false);
    assert.equal(shown(false, true).includes(path), true);
    assert.equal(shown(true).includes(path), true);
    // Following a link there still lights the right area and title icon.
    assert.deepEqual(activeFor(path), [path]);
  }
  assert.equal(shown(false, true).includes("/hub/admin"), false);
});

test("every nav item has a distinct icon", () => {
  const icons = navItems.map((entry) => entry.icon);
  assert.equal(new Set(icons).size, icons.length);
});

test("the grouped menu reaches every destination exactly once", () => {
  const paths = [...navGroups(true).flatMap((group) => group.items), settingsItem].map((entry) => entry.path);
  assert.equal(new Set(paths).size, paths.length);
  assert.deepEqual([...paths].sort(), navItems.map((entry) => entry.path).sort());
});

test("staff without the admin role are not shown the admin group", () => {
  const paths = navGroups(false).flatMap((group) => group.items).map((entry) => entry.path);
  for (const entry of adminItems) assert.equal(paths.includes(entry.path), false);
});

test("a detail page takes the color of the list it belongs to", () => {
  assert.equal(areaClass[activeNavItem("/hub/patient/p1")!.area], "area-care");
  assert.equal(activeNavItem("/hub/no-such-page"), undefined);
});
