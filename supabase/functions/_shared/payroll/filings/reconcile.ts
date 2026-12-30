// Year-end agreement checks across the returns: Forms 941, Form 940, W-2/W-3
// and the Colorado reports. Pass the figures that were (or will be) filed.

import type { Cents } from "../contract.ts";
import { check, money } from "./stubMath.ts";
import type { Check } from "./stubMath.ts";
import type { Form941 } from "./form941.ts";
import type { Form940 } from "./form940.ts";
import type { W3Totals } from "./w2.ts";
import type { CoUnemploymentReport, CoWithholdingAnnual, FamliReport } from "./coReports.ts";

export interface YearReconciliationInput {
  year: number;
  /** Every Form 941 for the year (quarters before the first payday are left out). */
  form941s: Form941[];
  w3: W3Totals;
  form940?: Form940;
  coUnemploymentReports?: CoUnemploymentReport[];
  famliReports?: FamliReport[];
  coWithholdingAnnual?: CoWithholdingAnnual;
}

export interface YearReconciliation {
  year: number;
  checks: Check[];
  ok: boolean;
}

function same(label: string, aName: string, a: Cents, bName: string, b: Cents): Check {
  return check(
    a === b,
    `${label}: ${aName} and ${bName} agree (${money(a)}).`,
    `${label}: ${aName} is ${money(a)} but ${bName} is ${money(b)}. They are ${money(Math.abs(a - b))} apart.`,
  );
}

export function reconcileYear(input: YearReconciliationInput): YearReconciliation {
  const { year, w3 } = input;
  const checks: Check[] = [];
  const wrongYear = input.form941s.some((f) => f.year !== year) || w3.year !== year ||
    (input.form940 && input.form940.year !== year) ||
    (input.coUnemploymentReports ?? []).some((r) => r.year !== year) ||
    (input.famliReports ?? []).some((r) => r.year !== year) ||
    (input.coWithholdingAnnual && input.coWithholdingAnnual.year !== year);
  if (wrongYear) throw new Error(`Every figure given to the ${year} reconciliation must be for ${year}.`);

  const quarters = input.form941s.map((f) => f.quarter).sort();
  checks.push(check(
    new Set(quarters).size === quarters.length,
    `Forms 941 for quarters ${quarters.join(", ")} are included once each.`,
    "A quarter's Form 941 was given more than once.",
  ));
  const sum941 = (pick: (f: Form941) => Cents) => input.form941s.reduce((s, f) => s + pick(f), 0);

  checks.push(same("Federal wages", "Forms 941 line 2", sum941((f) => f.line2WagesCents), "W-3 box 1", w3.box1WagesCents));
  checks.push(same("Federal income tax withheld", "Forms 941 line 3", sum941((f) => f.line3FederalIncomeTaxCents), "W-3 box 2", w3.box2FederalIncomeTaxCents));
  checks.push(same("Social Security wages", "Forms 941 line 5a", sum941((f) => f.line5aSocialSecurityWagesCents + f.line5bSocialSecurityTipsCents), "W-3 box 3", w3.box3SocialSecurityWagesCents));
  checks.push(same("Medicare wages", "Forms 941 line 5c", sum941((f) => f.line5cMedicareWagesCents), "W-3 box 5", w3.box5MedicareWagesCents));

  if (input.form940) {
    checks.push(same("Total pay", "Form 940 line 3", input.form940.line3TotalPaymentsCents, "gross pay on the W-2s", w3.grossCents));
  }
  if (input.famliReports) {
    const gross = input.famliReports.reduce((s, r) => s + r.totalGrossWagesCents, 0);
    checks.push(same("Total pay", "FAMLI reports gross wages", gross, "gross pay on the W-2s", w3.grossCents));
    const famliQuarters = input.famliReports.map((r) => r.quarter).sort().join(",");
    checks.push(check(
      famliQuarters === quarters.join(","),
      "FAMLI reports cover the same quarters as the Forms 941.",
      `FAMLI reports cover quarters ${famliQuarters || "none"} but Forms 941 cover ${quarters.join(",") || "none"}.`,
    ));
  }
  if (input.coUnemploymentReports) {
    const total = input.coUnemploymentReports.reduce((s, r) => s + r.totalWagesCents, 0);
    checks.push(check(
      total <= w3.grossCents,
      `Colorado unemployment wages (${money(total)}) are not more than gross pay (${money(w3.grossCents)}).`,
      `Colorado unemployment wages (${money(total)}) are more than gross pay on the W-2s (${money(w3.grossCents)}).`,
    ));
    const uiQuarters = input.coUnemploymentReports.map((r) => r.quarter).sort().join(",");
    checks.push(check(
      uiQuarters === quarters.join(","),
      "Unemployment reports cover the same quarters as the Forms 941.",
      `Unemployment reports cover quarters ${uiQuarters || "none"} but Forms 941 cover ${quarters.join(",") || "none"}.`,
    ));
  }
  if (input.coWithholdingAnnual) {
    checks.push(same("Colorado wages", "the yearly reconciliation", input.coWithholdingAnnual.coloradoWagesCents, "W-3 box 16", w3.box16StateWagesCents));
    checks.push(same("Colorado tax withheld", "the yearly reconciliation", input.coWithholdingAnnual.coloradoTaxWithheldCents, "W-3 box 17", w3.box17StateIncomeTaxCents));
  }
  return { year, checks, ok: checks.every((c) => c.ok) };
}
