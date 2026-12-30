import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { crisisSupport, isEndOfLifeProcedure, mentionsSelfHarm } from "../../src/config/crisis-support.ts";
import { dataPartners, partnersWithStatus } from "../../src/config/data-partners.ts";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const status = (name: string) => dataPartners.find((partner) => partner.name === name)?.status;

test("a client's own words about self-harm bring up 988", () => {
  for (const text of [
    "I want to kill myself", "I've been thinking about suicide", "I feel suicidal since she passed",
    "I don't want to live without him", "I don\u2019t want to be here anymore", "I just want to die",
    "I'm going to end my life", "I wish I was dead", "i cant go on without her", "I have nothing left to live for",
    "Everyone is better off without me", "I might hurt someone or start harming myself", "thinking of\nhurting myself",
  ]) assert.equal(mentionsSelfHarm(text), true, text);
});

test("ordinary messages about a sick or dying pet do not", () => {
  for (const text of [
    "", "I think my dog is dying", "We need to put her to sleep", "I don't want him to die in pain",
    "I want him to die peacefully at home", "He doesn't want to live like this", "My cat keeps hurting herself",
    "I hurt myself lifting my dog, can you come to us?", "Do you offer euthanasia at home?", "I want to end her suffering",
    "The killer whale toy broke", "She has no reason to live in pain", "Can I take my life jacket off the dog?",
  ]) assert.equal(mentionsSelfHarm(text), false, text);
});

test("the 988 wording and check are used wherever clients write or face a loss", () => {
  assert.match(crisisSupport.help, /988 is free, confidential and open 24 hours a day/);
  assert.equal(crisisSupport.callHref, "tel:988");
  for (const path of ["src/pages/Contact.tsx", "src/pages/services/SeniorCare.tsx", "src/shared/ProcedureAuthorizationPage.tsx"])
    assert.match(read(path), /<CrisisSupport\b/, path);
  for (const path of [
    "src/hub/features/inquiries/WebsiteInquiriesPage.tsx",
    "src/hub/features/inbound-review/InboxReviewPage.tsx",
    "src/hub/components/conversations/MessageTimeline.tsx",
  ]) assert.match(read(path), /<SelfHarmAlert\b/, path);
  assert.equal(isEndOfLifeProcedure("In-home euthanasia"), true);
  assert.equal(isEndOfLifeProcedure("End-of-life visit"), true);
  assert.equal(isEndOfLifeProcedure("Dental cleaning"), false);
});

test("the privacy policy lists every company from the one central list", () => {
  assert.equal(new Set(dataPartners.map(({ name }) => name)).size, dataPartners.length);
  assert.equal(partnersWithStatus("in-use").length + partnersWithStatus("planned").length, dataPartners.length);
  const privacy = read("src/pages/Privacy.tsx");
  assert.match(privacy, /partnersWithStatus\(status\)/);
  for (const title of ["Information We Collect", "AI Tools", "Companies We Work With", "Text Messages", "Files, Records and Your Choices"])
    assert.ok(privacy.includes(`title: "${title}"`), title);
  assert.match(privacy, /CloudTalk also offers AI features.*not in use today/);
  assert.match(privacy, /Phone calls and voicemails are recorded through CloudTalk/);
  assert.match(privacy, /We will update this page before we turn on any AI tool/);
  // C.R.S. 12-315-119(3)(b)(I): three years after the animal patient's last medical examination.
  assert.match(privacy, /at least three years after the pet's last medical exam/);
});

test("companies our server code sends client information to are on the list", () => {
  const services: [RegExp, string][] = [
    [/api\.openai\.com/, "OpenAI"], [/api\.stripe\.com/, "Stripe"], [/api\.resend\.com/, "Resend"],
    [/api\.agentmail\.to/, "AgentMail"], [/api\.cloudtalk\.io/, "CloudTalk"],
  ];
  const folder = new URL("../../supabase/functions/", import.meta.url);
  const code = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts")).map((path) => readFileSync(new URL(path, folder), "utf8")).join("\n");
  for (const [address, name] of services) {
    assert.match(code, address, `${name} is no longer called: check the list`);
    assert.ok(status(name), `${name} is missing from src/config/data-partners.ts`);
  }
});

test("the database marks messages with the same wording the browser checks", () => {
  const sql = read("supabase/tests/record_care_and_alerts.test.sql");
  for (const [name, expected] of [["flagged", true], ["ordinary", false]] as const) {
    const block = sql.split(`-- ${name}:start`)[1].split(`-- ${name}:end`)[0].split("unnest(array[")[1];
    const phrases = [...block.matchAll(/'((?:[^']|'')*)'/g)].map((match) => match[1].replaceAll("''", "'"));
    assert.ok(phrases.length > 10);
    for (const text of phrases) assert.equal(mentionsSelfHarm(text), expected, text);
  }
});

test("client pictures and logos are never fetched from outside services", () => {
  const code = readdirSync(new URL("../../src/hub/", import.meta.url), { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/.test(path)).map((path) => read(`src/hub/${path}`)).join("\n");
  assert.doesNotMatch(code, /gstatic|google\.com\/s2|duckduckgo|clearbit|gravatar/i);
});
