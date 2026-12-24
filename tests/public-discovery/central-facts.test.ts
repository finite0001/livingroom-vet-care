import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  getLaunchHeadline,
  getPracticeLaunchStatement,
  getPracticeLaunchSummary,
  getVisitButtonLabel,
  plannedHours,
  plannedHoursLabel,
  practice,
} from "../../src/config/practice.ts";
import { renderDiscoveryFiles } from "../../src/config/public-discovery.ts";
import { services } from "../../src/config/services.ts";
import { contactPhoneError, ContactResponseError, submitDefinitelyNotSaved } from "../../src/features/contact/contact-request.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const sources = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
  .map((path) => join(root, "src", path))
  .filter((path) => /\.tsx?$/.test(path))
  .map((path) => ({ path: relative(root, path), text: readFileSync(path, "utf8") }))
  .filter(({ path }) => !path.startsWith("src/config/") && !path.startsWith("src/integrations/"));
const website = sources.filter(({ path }) => !path.startsWith("src/hub/"));
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const offenders = (files: typeof sources, pattern: RegExp) => files.filter(({ text }) => pattern.test(text)).map(({ path }) => path);

test("dates, contact details, hours and tagline are written only in src/config", () => {
  assert.ok(sources.length > 300 && website.length > 40, "the scan must see the app");
  const digits = practice.phone!.replace(/\D/g, "");
  const facts: [string, RegExp][] = [
    ["phone", new RegExp([digits.slice(0, 3), digits.slice(3, 6), digits.slice(6)].join("\\D{0,3}"))],
    ["email", new RegExp(escape(practice.email!), "i")],
    ["street", new RegExp(escape(practice.address.street), "i")],
    ["postal code", new RegExp(`\\b${practice.address.postalCode}\\b`)],
    ["domain", new RegExp(escape(practice.domain!), "i")],
    ["hours", new RegExp(`${escape(plannedHoursLabel)}|${plannedHours.daysLabel}`)],
    ["tagline", new RegExp(escape(practice.tagline), "i")],
    ["legal name", new RegExp(escape(practice.legalName))],
    ["opening date", /\b(early|mid|late|spring|summer|fall|winter)\s+(?:[a-z]+\s+)?20\d\d\b/i],
  ];
  for (const [name, pattern] of facts) assert.deepEqual(offenders(sources, pattern), [], `${name} is copied outside src/config`);
});

test("service names and descriptions are written only in src/config/services.ts", () => {
  for (const { name, description } of services) {
    assert.deepEqual(offenders(website, new RegExp(`(["'\`>])${escape(name)}(["'\`<])`)), [], `${name} is copied`);
    assert.deepEqual(offenders(website, new RegExp(escape(description))), [], `${name} description is copied`);
  }
});

test("launch wording follows launchStages", () => {
  assert.equal(getPracticeLaunchSummary(), "Clinic planned for early May 2027, housecalls planned for late 2027");
  assert.equal(getLaunchHeadline(), "A Boulder clinic first. Housecalls to follow.");
  assert.equal(getVisitButtonLabel(), "Ask About a Visit");
  assert.match(getPracticeLaunchStatement(), /subject to change/);

  const changed = structuredClone(practice);
  changed.launchStages = [{ ...practice.launchStages[0], status: "open" }, { ...practice.launchStages[1], targetWindow: "Mid October 2029" }];
  assert.equal(getPracticeLaunchSummary(changed), "Clinic now open, housecalls planned for mid October 2029");
  assert.equal(getLaunchHeadline(changed), "Clinic now open. Housecalls to follow.");
  assert.equal(getVisitButtonLabel(changed), "Request a Visit");
  assert.match(renderDiscoveryFiles(changed)["llms.txt"], /Clinic now open, housecalls planned for mid October 2029/);

  changed.launchStages = [...practice.launchStages].reverse();
  assert.equal(getLaunchHeadline(changed), "Boulder housecalls first. Clinic to follow.");
  changed.launchStages = practice.launchStages.map((stage) => ({ ...stage, status: "open" as const }));
  assert.equal(getLaunchHeadline(changed), "Clinic and housecalls now open.");
  assert.doesNotMatch(getPracticeLaunchStatement(changed), /subject to change/);
});

test("the checked-in public files match src/config", () => {
  for (const [name, text] of Object.entries(renderDiscoveryFiles()))
    assert.equal(readFileSync(join(root, "public", name), "utf8"), text, `run npm run generate:discovery (${name})`);
});

test("only refusals made before saving unlock the contact form", () => {
  for (const status of [400, 403, 429]) assert.equal(submitDefinitelyNotSaved(new ContactResponseError(status)), true);
  for (const status of [404, 408, 409, 500, 502, 503, 504]) assert.equal(submitDefinitelyNotSaved(new ContactResponseError(status)), false);
  assert.equal(submitDefinitelyNotSaved(new TypeError("Failed to fetch")), false);
});

test("a phone number is optional but must have 10 digits", () => {
  for (const phone of ["", "  ", "720-555-0100", "(720) 555-0100", "+1 720 555 0100"]) assert.equal(contactPhoneError(phone), null, phone);
  for (const phone of ["abc", "555-0100", "27205550100", "720-555-01000"]) assert.equal(contactPhoneError(phone), "Enter a 10-digit phone number.", phone);
});
