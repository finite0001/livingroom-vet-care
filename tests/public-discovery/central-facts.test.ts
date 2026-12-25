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
import { carePlans, getDatedCarePlans } from "../../src/config/care-plans.ts";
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

// Claims removed on December 24, 2026 because they could not be backed up. Do not add
// them back without evidence and the veterinarian's written confirmation.
const removedClaims = [
  /\b(?:93|100)\s?%/, /unit: "min"|\b0 min\b/i, /zero waiting/i, /studies show that/i, /difference is real/i,
  /crowded lobby/i, /pet stays calm|keep your pet calm/i, /complete privacy/i, /whole visit|entire appointment|back-room|behind closed doors/i,
  /cold metal|sterile exam/i, /stress[- ]free/i, /barely notice/i, /360°/, /exactly what to expect/i,
  /board[- ](?:experienced|certified|eligible|qualified)/i, /our surgeon/i, /wide range|and more\./i, /very safe|safest|safe for anesthesia/i,
  /advanced anesthetic/i, /dedicated? (?:a )?technician/i, /follow-up included/i, /best pain relief/i,
  /no known side effects/i, /drug-free/i, /accelerat\w* healing/i, /post-surgical healing/i, /painless/i, /replace or eliminate|reduce or eliminate/i,
  /optimal results|expected outcomes/i, /photobiomodulation|mitochondria/i, /hot spots|lick granuloma|gingivitis/i, /exploring therapeutic laser/i,
  /per state law/i, /extremely rare/i, /as alternative/i, /\b16 weeks\b/i, /no lifestyle vaccines/i,
  /human years/i, /pain-free/i, /peaceful in-home/i, /healthier longer|extended (?:comfort|quality)/i, /around age 7|7\+ years/i,
  /faster diagnosis/i, /12-hour fast/i, /tests immediately/i, /unhurried/i, /cost savings/i, /peace of mind/i, /thriv(?:es|ing) at every/i,
  /every aspect of the vet/i, /specialized care/i, /complete care for/i, /comprehensive veterinary/i, /under one roof/i, /tiered options|best-value/i,
];

test("claims that could not be backed up stay off the public website", () => {
  // Staff tools and code comments are not public claims.
  const pages = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
    .filter((path) => /^(?:pages|components|config)\/.*\.tsx?$/.test(path) && !path.startsWith("components/ui/"))
    .map((path) => ({ path, text: readFileSync(join(root, "src", path), "utf8") }));
  assert.ok(pages.length > 30, "the scan must see the public pages");
  const files = [
    ...pages,
    ...["llms.txt", "llms-full.txt"].map((name) => ({ path: name, text: readFileSync(join(root, "public", name), "utf8") })),
    { path: "index.html", text: readFileSync(join(root, "index.html"), "utf8") },
  ];
  const found = files.flatMap(({ path, text }) => {
    // Sizes such as width="100%" are not claims; wrapped lines are joined first.
    const copy = text.replace(/(?:className|width|height)=(?:"[^"]*"|\{`[^`]*`\})/g, "").replace(/\s+/g, " ");
    return removedClaims.flatMap((claim) => copy.match(claim)?.map((words) => `${path}: ${words}`) ?? []);
  });
  assert.deepEqual(found, []);
});

test("emergency advice comes before any promise of help", () => {
  const datedCarePlans = getDatedCarePlans(practice);
  assert.ok(datedCarePlans.emergency.startsWith(practice.emergencyInstructions));
  assert.match(practice.emergencyInstructions, /24-hour emergency veterinary hospital.*Don't wait for a reply/);
  assert.match(datedCarePlans.emergency, /Once our clinic opens, and only during opening hours, we plan to stabilize/);
  assert.match(carePlans.titer, /does not replace a rabies vaccine/);
  assert.match(datedCarePlans.endOfLife, /isn't available yet/);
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
