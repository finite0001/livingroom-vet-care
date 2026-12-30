import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { AGENCIES } from "../../supabase/functions/_shared/payroll/contract.ts";
import { LAW_REGISTER, NOT_ENCODED } from "../../supabase/functions/_shared/payroll/lawwatch/register.ts";
import { COLORADO_2027 } from "../../supabase/functions/_shared/payroll/tax/tables/colorado-2027.ts";
import { DENVER_2027 } from "../../supabase/functions/_shared/payroll/tax/tables/denver-2027.ts";
import { FEDERAL_2027 } from "../../supabase/functions/_shared/payroll/tax/tables/federal-2027.ts";

const ROOT = new URL("../../supabase/functions/_shared/payroll/", import.meta.url);
/** Table bookkeeping, not legal values. */
const METADATA = ["version", "year", "effectiveFrom", "effectiveTo", "source", "guide"];

test("every value in the year tables is named by a register entry", () => {
  const named = new Set(LAW_REGISTER.flatMap((e) => e.whereInCode));
  for (const [file, table] of [["federal", FEDERAL_2027], ["colorado", COLORADO_2027], ["denver", DENVER_2027]] as const) {
    for (const field of Object.keys(table).filter((k) => !METADATA.includes(k))) {
      const ref = `tax/tables/${file}-{year}.ts:${field}`;
      assert.ok(named.has(ref), `No register entry for ${ref}. Add one in lawwatch/register.ts.`);
    }
  }
});

test("every payroll agency is covered", () => {
  for (const agency of AGENCIES) {
    assert.ok(LAW_REGISTER.some((e) => e.covers.includes(agency)), `No register entry covers ${agency}.`);
  }
});

test("entries are well formed and point at real files", () => {
  const keys = LAW_REGISTER.map((e) => e.key);
  assert.equal(new Set(keys).size, keys.length, "keys must be unique");
  for (const e of LAW_REGISTER) {
    assert.match(e.sourceUrl, /^https:\/\//, e.key);
    assert.ok(e.publishes === null || (Number.isInteger(e.publishes) && e.publishes >= 1 && e.publishes <= 12), e.key);
    for (const where of e.whereInCode) {
      if (where === NOT_ENCODED) continue;
      const file = where.split(/[: ]/)[0].replace("{year}", String(e.lastVerified.year));
      assert.ok(existsSync(new URL(file, ROOT)), `${e.key}: ${file} does not exist`);
    }
    if (e.check.kind === "TEXT_PRESENT") {
      const { pattern } = e.check;
      assert.doesNotThrow(() => new RegExp(pattern, "i"), e.key);
      assert.ok(e.check.expect.length > 0, e.key);
    }
    if (e.check.kind === "URL_EXISTS") assert.match(e.check.urlTemplate, /\{year\}/, e.key);
  }
});

test("the exempt W-4 deadline agrees with the tax table", () => {
  const e = LAW_REGISTER.find((x) => x.key === "fed.exempt-w4");
  assert.equal(e?.deadlineMonthDay, FEDERAL_2027.exemptW4.renewByMonthDay);
});
