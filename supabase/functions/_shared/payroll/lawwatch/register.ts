// The one list of every legal value and form the payroll depends on.
//
// Yearly update, per entry:
// 1. The watcher (scripts/tax-watch) or the yearly checklist raises it.
// 2. A person reads the official publication; nothing is copied from memory or a summary.
// 3. Draft the new year's table file (tax/tables/*-YYYY.ts and each place in whereInCode)
//    beside the old one. Never edit a past year's numbers to hold new ones.
// 4. Recompute independently against the agency's published examples or calculator.
// 5. Record a review per entry, move lastVerified (and the check's expected text) forward.
// 6. Two different people sign the year off in the app (one may be the outside accountant).
// Mid-year change: add it with its effective date (effective-dated table, new tables
// version), recompute, then review and sign off again. Past paychecks are not rewritten.

import type { Agency } from "../contract.ts";

export type LawChanges = "YEARLY" | "WHEN_ANNOUNCED" | "RARELY";

/** What a script can test with no AI model. */
export type LawCheck =
  /** A new year's file appearing at a year-numbered address; {year} is filled in. */
  | { kind: "URL_EXISTS"; urlTemplate: string; knownYear: number }
  /**
   * `pattern` (a regular expression) is read from the page text; its first
   * group, or the whole match, must still equal `expect`. `nextYearPattern`
   * matching means a later year is now published there.
   */
  | { kind: "TEXT_PRESENT"; url: string; pattern: string; expect: string; nextYearPattern?: string; knownYear?: number }
  | { kind: "MANUAL"; why: string };

export interface LawEntry {
  key: string;
  name: string;
  agency: string;
  /** Payroll agencies (contract AGENCIES) this entry matters to. */
  covers: Agency[];
  sourceUrl: string;
  /** "path under _shared/payroll:field". {year} stands for the table year. */
  whereInCode: string[];
  changes: LawChanges;
  /** Month the next year's value appeared last time. Null when not found. */
  publishes: number | null;
  /** True when that month falls inside the tax year itself, not the year before. */
  publishesInTaxYear?: boolean;
  canChangeMidYear: boolean;
  check: LawCheck;
  /** How likely the check is to report a change that does not matter. */
  noise: "LOW" | "HIGH";
  lastVerified: { date: string; year: number };
  /** Anything not settled for the verified year. */
  unconfirmed?: string;
  /** Only for the exempt W-4: the month-day a new one is due each year. */
  deadlineMonthDay?: string;
}

export const NOT_ENCODED = "not encoded; applies only if staff work there";

const VERIFIED = { date: "2026-12-29", year: 2027 };

const P15_PAGE = "https://www.irs.gov/publications/p15";
const PRIOR = "https://www.irs.gov/pub/irs-prior";
const SSA_NOTICES =
  "https://www.federalregister.gov/api/v1/documents.json?per_page=5&order=newest&conditions%5Bterm%5D=%22Cost-of-Living+Increase+and+Other+Determinations%22&conditions%5Bagencies%5D%5B%5D=social-security-administration";
const DENVER_FAQ =
  "https://denvergov.org/Government/Agencies-Departments-Offices/Agencies-Departments-Offices-Directory/Department-of-Finance/Our-Divisions/Treasury/Business-Tax-Information/Business-Tax-FAQ";

const BLOCKS = "The agency's site refuses automated requests, so a person reads it.";

function p15Text(pattern: string, expect: string): LawCheck {
  return { kind: "TEXT_PRESENT", url: P15_PAGE, pattern, expect, nextYearPattern: "For use in {year}" };
}

function ssaNotice(): LawCheck {
  return {
    kind: "TEXT_PRESENT",
    url: SSA_NOTICES,
    pattern: "Other Determinations for (2027)",
    expect: "2027",
    nextYearPattern: "Other Determinations for {year}",
  };
}

function newYearFile(name: string, knownYear: number): LawCheck {
  return { kind: "URL_EXISTS", urlTemplate: `${PRIOR}/${name}--{year}.pdf`, knownYear };
}

const manual = (why: string): LawCheck => ({ kind: "MANUAL", why });

type Entry = Omit<LawEntry, "lastVerified" | "noise" | "covers"> & Partial<Pick<LawEntry, "noise" | "covers">>;

const entry = (e: Entry): LawEntry => ({ noise: "LOW", covers: [], ...e, lastVerified: VERIFIED });

export const LAW_REGISTER: readonly LawEntry[] = [
  // --- Federal ---
  entry({
    key: "fed.ss-wage-base",
    name: "Social Security wage base",
    agency: "Social Security Administration",
    covers: ["IRS_941"],
    sourceUrl: "https://www.ssa.gov/oact/cola/cbb.html",
    whereInCode: [
      "tax/tables/federal-{year}.ts:socialSecurity",
      "filings/tables.ts:FORM_941",
      "filings/tables.ts:W2",
    ],
    changes: "YEARLY",
    publishes: 10,
    canChangeMidYear: false,
    check: ssaNotice(),
  }),
  entry({
    key: "fed.fica-rates",
    name: "Social Security and Medicare rates, and the Additional Medicare threshold",
    agency: "IRS",
    covers: ["IRS_941"],
    sourceUrl: P15_PAGE,
    whereInCode: [
      "tax/tables/federal-{year}.ts:socialSecurity",
      "tax/tables/federal-{year}.ts:medicare",
      "filings/tables.ts:FORM_941",
    ],
    changes: "RARELY",
    publishes: 12,
    canChangeMidYear: false,
    check: p15Text("Medicare tax rate is (\\d\\.\\d+%)", "1.45%"),
  }),
  entry({
    key: "fed.withholding-tables",
    name: "Federal income tax withholding tables (Publication 15-T)",
    agency: "IRS",
    covers: ["IRS_941"],
    sourceUrl: "https://www.irs.gov/pub/irs-pdf/p15t.pdf",
    whereInCode: ["tax/tables/federal-{year}.ts:incomeTax", "tax/tables/federal-{year}.ts:payPeriodsPerYear"],
    changes: "YEARLY",
    publishes: 12,
    canChangeMidYear: true,
    check: newYearFile("p15t", 2027),
  }),
  entry({
    key: "fed.publication-15",
    name: "Employer's Tax Guide (Publication 15): deposit and filing rules, federal holidays",
    agency: "IRS",
    covers: ["IRS_941", "IRS_940"],
    sourceUrl: "https://www.irs.gov/pub/irs-pdf/p15.pdf",
    whereInCode: ["schedule/rules.ts:federal", "schedule/holidays.ts:IRS", "runs/rules.ts:RUN_RULES", "schedule/filingCalendar.ts:FILING_RULES"],
    changes: "YEARLY",
    publishes: 12,
    canChangeMidYear: true,
    check: newYearFile("p15", 2027),
  }),
  entry({
    key: "fed.deposit-lookback",
    name: "Lookback amount that makes an employer a semiweekly depositor",
    agency: "IRS",
    covers: ["IRS_941"],
    sourceUrl: P15_PAGE,
    whereInCode: ["schedule/rules.ts:lookbackSemiweeklyOverCents"],
    changes: "RARELY",
    publishes: 12,
    canChangeMidYear: false,
    check: p15Text("more than (\\$[\\d,]+), you.{0,8}re a semiweekly", "$50,000"),
  }),
  entry({
    key: "fed.exempt-w4",
    name: "Form W-4 and the date an exempt W-4 must be renewed by",
    agency: "IRS",
    covers: ["IRS_941"],
    sourceUrl: "https://www.irs.gov/pub/irs-pdf/fw4.pdf",
    whereInCode: ["tax/tables/federal-{year}.ts:exemptW4"],
    changes: "YEARLY",
    publishes: 12,
    canChangeMidYear: false,
    check: newYearFile("fw4", 2027),
    deadlineMonthDay: "02-15",
  }),
  entry({
    key: "fed.supplemental-rates",
    name: "Flat withholding rate for bonuses",
    agency: "IRS",
    covers: ["IRS_941"],
    sourceUrl: P15_PAGE,
    whereInCode: ["tax/tables/federal-{year}.ts:supplemental", "runs/rules.ts:supplemental"],
    changes: "RARELY",
    publishes: 12,
    canChangeMidYear: true,
    check: p15Text("supplemental wages remains (\\d+% \\(\\d+% if)", "22% (37% if"),
  }),
  entry({
    key: "fed.retirement-deferrals",
    name: "Which taxes still apply to 401(k)-type deferrals",
    agency: "IRS",
    covers: ["IRS_941", "IRS_940"],
    sourceUrl: "https://www.irs.gov/pub/irs-pdf/p15.pdf",
    whereInCode: ["tax/tables/federal-{year}.ts:retirementDeferrals"],
    changes: "RARELY",
    publishes: 12,
    canChangeMidYear: false,
    check: manual("It is a table inside the Publication 15 PDF, changed only by law."),
  }),
  entry({
    key: "fed.futa",
    name: "Federal unemployment (FUTA) rate, credit and wage base",
    agency: "IRS",
    covers: ["IRS_940"],
    sourceUrl: P15_PAGE,
    whereInCode: ["tax/tables/federal-{year}.ts:futa", "filings/tables.ts:FORM_940", "schedule/rules.ts:futaDepositOverCents"],
    changes: "RARELY",
    publishes: 12,
    canChangeMidYear: false,
    check: p15Text("FUTA tax rate is (\\d\\.\\d%)", "6.0%"),
  }),
  entry({
    key: "fed.futa-credit-reduction",
    name: "FUTA credit reduction states",
    agency: "US Department of Labor",
    covers: ["IRS_940"],
    sourceUrl: "https://oui.doleta.gov/unemploy/futa_credit.asp",
    whereInCode: ["filings/tables.ts:creditReductionBasisPoints", "tax/tables/federal-{year}.ts:futa"],
    changes: "YEARLY",
    publishes: 11,
    publishesInTaxYear: true,
    canChangeMidYear: false,
    check: {
      kind: "TEXT_PRESENT",
      url: "https://oui.doleta.gov/unemploy/futa_credit.asp",
      pattern: "Final (2026) Credit Reductions",
      expect: "2026",
      nextYearPattern: "Final {year} Credit Reductions",
      knownYear: 2026,
    },
    unconfirmed: "The 2027 list is not final until November 2027.",
  }),
  entry({
    key: "fed.form-941",
    name: "Form 941 layout",
    agency: "IRS",
    covers: ["IRS_941"],
    sourceUrl: "https://www.irs.gov/pub/irs-pdf/f941.pdf",
    whereInCode: ["filings/tables.ts:FORM_941", "filings/form941.ts"],
    changes: "YEARLY",
    publishes: 2,
    publishesInTaxYear: true,
    canChangeMidYear: true,
    check: newYearFile("f941", 2026),
    unconfirmed: "The 2027 revision was not published when checked.",
  }),
  entry({
    key: "fed.form-940",
    name: "Form 940 layout",
    agency: "IRS",
    covers: ["IRS_940"],
    sourceUrl: "https://www.irs.gov/pub/irs-pdf/f940.pdf",
    whereInCode: ["filings/tables.ts:FORM_940", "filings/form940.ts"],
    changes: "YEARLY",
    publishes: 11,
    publishesInTaxYear: true,
    canChangeMidYear: false,
    check: newYearFile("f940", 2026),
    unconfirmed: "The 2027 form was not published when checked.",
  }),
  entry({
    key: "fed.w2-instructions",
    name: "Forms W-2 and W-3 instructions, including the overtime code",
    agency: "IRS",
    sourceUrl: "https://www.irs.gov/pub/irs-pdf/iw2w3.pdf",
    whereInCode: ["filings/tables.ts:W2", "filings/w2.ts"],
    changes: "YEARLY",
    publishes: 1,
    publishesInTaxYear: true,
    canChangeMidYear: true,
    check: newYearFile("iw2w3", 2026),
    unconfirmed: "The final 2027 instructions were not published when checked.",
  }),
  entry({
    key: "fed.qualified-overtime",
    name: "Federal overtime deduction reporting (ends after the stated years)",
    agency: "IRS",
    sourceUrl: "https://www.irs.gov/newsroom/one-big-beautiful-bill-act-tax-deductions-for-working-americans-and-seniors",
    whereInCode: ["filings/tables.ts:qualifiedOvertimeCode"],
    changes: "WHEN_ANNOUNCED",
    publishes: null,
    canChangeMidYear: true,
    check: {
      kind: "TEXT_PRESENT",
      url: "https://www.irs.gov/newsroom/one-big-beautiful-bill-act-tax-deductions-for-working-americans-and-seniors",
      pattern: "Effective for (\\d{4} through \\d{4}), individuals who receive qualified overtime",
      expect: "2025 through 2028",
    },
  }),
  entry({
    key: "fed.efw2",
    name: "Social Security W-2 upload file layout (EFW2)",
    agency: "Social Security Administration",
    sourceUrl: "https://www.ssa.gov/employer/EFW2&EFW2C.htm",
    whereInCode: ["filings/efw2.ts"],
    changes: "YEARLY",
    publishes: 12,
    canChangeMidYear: true,
    check: manual(BLOCKS),
  }),
  entry({
    key: "fed.1099-nec-threshold",
    name: "Contractor payment amount that requires a Form 1099-NEC",
    agency: "IRS",
    sourceUrl: P15_PAGE,
    whereInCode: ["filings/tables.ts:NEC", "runs/rules.ts:form1099NecThresholdCents"],
    changes: "YEARLY",
    publishes: 12,
    canChangeMidYear: false,
    check: p15Text("\\(\\$([\\d,]+) or more for payments made in 2027\\)", "2,100"),
  }),
  entry({
    key: "fed.1099-nec-form",
    name: "Form 1099-NEC instructions",
    agency: "IRS",
    sourceUrl: "https://www.irs.gov/pub/irs-pdf/i1099mec.pdf",
    whereInCode: ["filings/nec1099.ts"],
    changes: "YEARLY",
    publishes: null,
    canChangeMidYear: false,
    check: newYearFile("i1099mec", 2026),
  }),
  entry({
    key: "fed.iris-columns",
    name: "IRS IRIS upload template for Form 1099-NEC",
    agency: "IRS",
    sourceUrl: "https://www.irs.gov/filing/e-file-information-returns-with-iris",
    whereInCode: ["filings/nec1099.ts:IRIS_NEC_COLUMNS_NOT_CONFIRMED"],
    changes: "YEARLY",
    publishes: null,
    canChangeMidYear: false,
    check: manual("The template is downloaded inside the signed-in IRIS portal."),
    unconfirmed: "Column names and order have not been confirmed.",
  }),
  entry({
    key: "fed.form-945",
    name: "Form 945 layout and due date (tax held back from contractors)",
    agency: "IRS",
    covers: ["IRS_945"],
    sourceUrl: "https://www.irs.gov/instructions/i945",
    whereInCode: ["filings/tables.ts:FORM_945", "filings/form945.ts", "schedule/filingCalendar.ts:FILING_RULES"],
    changes: "YEARLY",
    publishes: 12,
    publishesInTaxYear: true,
    canChangeMidYear: false,
    check: newYearFile("f945", 2026),
    unconfirmed: "The 2027 form was not published when checked.",
  }),
  entry({
    key: "fed.form-945-lookback",
    name: "Form 945 deposit schedule: its own lookback year and amount",
    agency: "IRS",
    covers: ["IRS_945"],
    sourceUrl: "https://www.irs.gov/instructions/i945",
    whereInCode: ["schedule/rules.ts:form945", "schedule/deposits.ts"],
    changes: "YEARLY",
    publishes: 12,
    canChangeMidYear: false,
    check: manual("The lookback year moves on every year, so a person reads the instructions."),
  }),
  entry({
    key: "fed.backup-withholding",
    name: "Backup withholding rate (Form 945)",
    agency: "IRS",
    covers: ["IRS_945"],
    sourceUrl: "https://www.irs.gov/businesses/small-businesses-self-employed/backup-withholding",
    whereInCode: ["runs/rules.ts:backupWithholdingRateBasisPoints"],
    changes: "RARELY",
    publishes: 12,
    canChangeMidYear: true,
    check: {
      kind: "TEXT_PRESENT",
      url: "https://www.irs.gov/businesses/small-businesses-self-employed/backup-withholding",
      pattern: "current rate of (\\d+) percent",
      expect: "24",
    },
  }),
  entry({
    key: "fed.nra-withholding",
    name: "Withholding rate on US-source pay to foreign contractors",
    agency: "IRS",
    sourceUrl: "https://www.irs.gov/individuals/international-taxpayers/nra-withholding",
    whereInCode: ["runs/rules.ts:foreignContractors"],
    changes: "RARELY",
    publishes: null,
    canChangeMidYear: true,
    check: {
      kind: "TEXT_PRESENT",
      url: "https://www.irs.gov/individuals/international-taxpayers/nra-withholding",
      pattern: "U\\.S\\. tax of (\\d+%)",
      expect: "30%",
    },
  }),
  entry({
    key: "fed.bonus-overtime-rule",
    name: "How a bonus counts toward the overtime rate (29 CFR 778.209)",
    agency: "US Department of Labor",
    sourceUrl: "https://www.ecfr.gov/current/title-29/section-778.209",
    whereInCode: ["runs/rules.ts:bonusOvertime"],
    changes: "RARELY",
    publishes: null,
    canChangeMidYear: true,
    check: manual("A regulation with no single line that shows a change."),
  }),
  entry({
    key: "fed.bank-holidays",
    name: "Federal Reserve holidays",
    agency: "Federal Reserve",
    sourceUrl: "https://www.frbservices.org/about/holiday-schedules",
    whereInCode: ["schedule/holidays.ts:BANK", "schedule/holidays.ts:IRS"],
    changes: "YEARLY",
    publishes: null,
    canChangeMidYear: true,
    check: manual("Published years ahead as a table; a person copies the next year's dates."),
    unconfirmed: "The following year's holiday tables only reach the end of February.",
  }),
  entry({
    key: "pay.agency-payment-details",
    name: "Agency payment instructions, cut-off times and direct deposit file layouts",
    agency: "IRS and Colorado agencies",
    covers: ["IRS_941", "IRS_940", "IRS_945", "CO_DOR", "CO_UI", "CO_FAMLI", "DENVER_OPT"],
    sourceUrl: "https://www.irs.gov/payments/eftps-the-electronic-federal-tax-payment-system",
    whereInCode: ["schedule/rules.ts:payment", "payments/txp.ts", "payments/agency-site.ts"],
    changes: "WHEN_ANNOUNCED",
    publishes: null,
    canChangeMidYear: true,
    check: manual("Spread across signed-in agency portals and blocked sites."),
    unconfirmed: "Colorado and Denver payment cut-off times have not been confirmed.",
  }),

  // --- Colorado ---
  entry({
    key: "co.withholding-worksheet",
    name: "Colorado wage withholding worksheet (DR 1098): brackets and allowances",
    agency: "Colorado Department of Revenue",
    covers: ["CO_DOR"],
    sourceUrl: "https://tax.colorado.gov/withholding-forms",
    whereInCode: ["tax/tables/colorado-{year}.ts:withholding", "tax/tables/colorado-{year}.ts:payPeriodsPerYear"],
    changes: "YEARLY",
    publishes: 11,
    canChangeMidYear: true,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.dr0004",
    name: "Colorado employee withholding certificate (DR 0004)",
    agency: "Colorado Department of Revenue",
    covers: ["CO_DOR"],
    sourceUrl: "https://tax.colorado.gov/withholding-forms",
    whereInCode: ["tax/colorado.ts", "tax/tables/colorado-{year}.ts:withholding"],
    changes: "YEARLY",
    publishes: 11,
    canChangeMidYear: true,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.bracket-litigation",
    name: "Lawsuit against the new Colorado income tax brackets (Amendment 87)",
    agency: "Colorado courts",
    covers: ["CO_DOR"],
    sourceUrl: "https://coloradonewsline.com/2026/11/20/group-sues-colorado-income-tax-overhaul/",
    whereInCode: ["tax/tables/colorado-{year}.ts:withholding"],
    changes: "WHEN_ANNOUNCED",
    publishes: null,
    canChangeMidYear: true,
    check: manual("A court case: a person checks for a ruling every month until it is decided."),
    unconfirmed: "Filed November 2026; no ruling had been found.",
  }),
  entry({
    key: "co.withholding-frequency",
    name: "Colorado withholding filing frequency thresholds and due dates",
    agency: "Colorado Department of Revenue",
    covers: ["CO_DOR"],
    sourceUrl: "https://tax.colorado.gov/withholding-filing-frequency-due-dates",
    whereInCode: ["schedule/rules.ts:colorado", "tax/tables/colorado-{year}.ts:withholding"],
    changes: "RARELY",
    publishes: null,
    canChangeMidYear: true,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.year-end-filing",
    name: "Colorado W-2 filing rules and state upload file",
    agency: "Colorado Department of Revenue",
    covers: ["CO_DOR"],
    sourceUrl: "https://tax.colorado.gov/submit-withholding-statements",
    whereInCode: ["filings/stateFiles.ts", "filings/coReports.ts"],
    changes: "YEARLY",
    publishes: null,
    canChangeMidYear: false,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.ui-wage-base",
    name: "Colorado unemployment chargeable wage base",
    agency: "Colorado Department of Labor and Employment",
    covers: ["CO_UI"],
    sourceUrl: "https://cdle.colorado.gov/ui/employers/requirements/premiums/premium-rates",
    whereInCode: ["tax/tables/colorado-{year}.ts:unemployment", "filings/tables.ts:CO_UI"],
    changes: "YEARLY",
    publishes: null,
    canChangeMidYear: false,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.ui-surcharge",
    name: "Colorado unemployment solvency surcharge and which wages count",
    agency: "Colorado Department of Labor and Employment",
    covers: ["CO_UI"],
    sourceUrl: "https://cdle.colorado.gov/ui/employers/requirements/premiums/introductory-rates",
    whereInCode: ["tax/tables/colorado-{year}.ts:unemployment", "filings/tables.ts:CO_UI"],
    changes: "YEARLY",
    publishes: null,
    canChangeMidYear: false,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.ui-report-layout",
    name: "Colorado unemployment wage report and file layout",
    agency: "Colorado Department of Labor and Employment",
    covers: ["CO_UI"],
    sourceUrl: "https://cdle.colorado.gov/ui/employers/requirements/premiums/wage-reporting",
    whereInCode: ["filings/stateFiles.ts", "filings/coReports.ts", "schedule/rules.ts:unemploymentSource"],
    changes: "WHEN_ANNOUNCED",
    publishes: null,
    canChangeMidYear: true,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.famli-premium",
    name: "Colorado family leave (FAMLI) premium rates",
    agency: "Colorado FAMLI Division",
    covers: ["CO_FAMLI"],
    sourceUrl: "https://famli.colorado.gov/rules-guidance",
    whereInCode: ["tax/tables/colorado-{year}.ts:famli", "filings/tables.ts:FAMLI"],
    changes: "YEARLY",
    publishes: null,
    canChangeMidYear: false,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.famli-wage-cap",
    name: "Family leave wage cap (follows the Social Security wage base)",
    agency: "Colorado FAMLI Division",
    covers: ["CO_FAMLI"],
    sourceUrl: "https://famli.colorado.gov/individuals-and-families/how-famli-works/premium-and-benefits-calculator",
    whereInCode: ["tax/tables/colorado-{year}.ts:famli", "filings/tables.ts:FAMLI"],
    changes: "YEARLY",
    publishes: 10,
    canChangeMidYear: false,
    check: ssaNotice(),
  }),
  entry({
    key: "co.famli-employer-share",
    name: "Employee count at which the employer owes its family leave share, and the report file",
    agency: "Colorado FAMLI Division",
    covers: ["CO_FAMLI"],
    sourceUrl: "https://famli.colorado.gov/employers/small-business-corner",
    whereInCode: ["filings/tables.ts:employerShareFromEmployees", "filings/stateFiles.ts"],
    changes: "RARELY",
    publishes: null,
    canChangeMidYear: true,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.minimum-wage",
    name: "Colorado minimum wage and exempt salary level",
    agency: "Colorado Department of Labor and Employment",
    sourceUrl: "https://cdle.colorado.gov/dlss",
    whereInCode: ["runs/corrections.ts (entered by the person, not stored)"],
    changes: "YEARLY",
    publishes: 8,
    canChangeMidYear: false,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.overtime-order",
    name: "Colorado overtime and pay standards order (COMPS)",
    agency: "Colorado Department of Labor and Employment",
    sourceUrl: "https://cdle.colorado.gov/dlss/labor-laws-rules-resources",
    whereInCode: ["tax/overtime.ts"],
    changes: "YEARLY",
    publishes: 11,
    canChangeMidYear: true,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.wage-act",
    name: "Colorado pay rules: paydays, final pay, deductions, vacation and sick leave",
    agency: "Colorado Department of Labor and Employment",
    sourceUrl: "https://cdle.colorado.gov/dlss",
    whereInCode: ["runs/rules.ts:colorado"],
    changes: "WHEN_ANNOUNCED",
    publishes: null,
    canChangeMidYear: true,
    check: manual(BLOCKS),
  }),
  entry({
    key: "co.new-hire",
    name: "Days allowed to report a new hire",
    agency: "Colorado State Directory of New Hires",
    sourceUrl: "https://childsupport.colorado.gov/new-hire-reporting",
    whereInCode: ["runs/rules.ts:coloradoNewHireDays", "runs/rules.ts:newHire"],
    changes: "RARELY",
    publishes: null,
    canChangeMidYear: true,
    check: {
      kind: "TEXT_PRESENT",
      url: "https://childsupport.colorado.gov/new-hire-reporting",
      pattern: "within (\\d+) calendar days",
      expect: "20",
    },
  }),
  entry({
    key: "co.state-holidays",
    name: "Colorado state holidays",
    agency: "Colorado Secretary of State",
    covers: ["CO_DOR", "CO_UI", "CO_FAMLI"],
    sourceUrl: "https://www.coloradosos.gov/pubs/info_center/holidayCalendar.html",
    whereInCode: ["schedule/holidays.ts:COLORADO"],
    changes: "YEARLY",
    publishes: null,
    canChangeMidYear: true,
    check: {
      kind: "TEXT_PRESENT",
      url: "https://www.coloradosos.gov/pubs/info_center/holidayCalendar.html",
      pattern: "(2027) Holiday Calendar",
      expect: "2027",
      nextYearPattern: "{year} Holiday Calendar",
    },
  }),

  // --- Local ---
  entry({
    key: "local.boulder-minimum-wage",
    name: "City of Boulder minimum wage",
    agency: "City of Boulder",
    sourceUrl: "https://bouldercolorado.gov/local-minimum-wage",
    whereInCode: ["runs/corrections.ts (entered by the person, not stored)"],
    changes: "YEARLY",
    publishes: null,
    canChangeMidYear: true,
    check: {
      kind: "TEXT_PRESENT",
      url: "https://bouldercolorado.gov/local-minimum-wage",
      pattern: "Beginning January 1, 2027: (\\$[\\d.]+) per hour",
      expect: "$18.17",
      nextYearPattern: "January 1, {year}: \\$",
    },
  }),
  entry({
    key: "den.head-tax",
    name: "Denver occupational privilege tax amounts",
    agency: "City and County of Denver",
    covers: ["DENVER_OPT"],
    sourceUrl: DENVER_FAQ,
    whereInCode: [
      "tax/tables/denver-{year}.ts:employeeMonthlyCents",
      "tax/tables/denver-{year}.ts:employerMonthlyCents",
      "schedule/rules.ts:denverOpt",
    ],
    changes: "WHEN_ANNOUNCED",
    publishes: null,
    canChangeMidYear: true,
    check: {
      kind: "TEXT_PRESENT",
      url: DENVER_FAQ,
      pattern: "\\$\\d+\\.\\d\\d per month from employer and \\$\\d+\\.\\d\\d per month from employee",
      expect: "$4.00 per month from employer and $5.75 per month from employee",
    },
    unconfirmed: "Denver had published no 2027 edition of its tax guide.",
  }),
  entry({
    key: "den.head-tax-threshold",
    name: "Monthly pay at which Denver head tax applies",
    agency: "City and County of Denver",
    covers: ["DENVER_OPT"],
    sourceUrl: DENVER_FAQ,
    whereInCode: ["tax/tables/denver-{year}.ts:monthlyEarningsThresholdCents", "schedule/rules.ts:denverOpt"],
    changes: "WHEN_ANNOUNCED",
    publishes: null,
    canChangeMidYear: true,
    check: { kind: "TEXT_PRESENT", url: DENVER_FAQ, pattern: "at least five hundred dollars \\((\\$\\d+)\\)", expect: "$500" },
  }),
  entry({
    key: "den.tax-guide",
    name: "Denver head tax guide, new edition",
    agency: "City and County of Denver",
    covers: ["DENVER_OPT"],
    sourceUrl: DENVER_FAQ,
    whereInCode: ["tax/tables/denver-{year}.ts:employeeMonthlyCents", "schedule/rules.ts:denverOpt"],
    changes: "YEARLY",
    publishes: null,
    canChangeMidYear: true,
    check: {
      kind: "URL_EXISTS",
      urlTemplate:
        "https://denvergov.org/files/assets/public/v/4/finance/documents/treasury/tax-guides/{year}/taxguidetopic61_occupationalprivilegetaxes.pdf",
      knownYear: 2026,
    },
  }),
  entry({
    key: "local.glendale-head-tax",
    name: "Glendale occupational privilege tax",
    agency: "City of Glendale",
    sourceUrl: "https://glendale.co.us/355/Occupational-Privilege-Tax",
    whereInCode: [NOT_ENCODED],
    changes: "RARELY",
    publishes: null,
    canChangeMidYear: true,
    check: {
      kind: "TEXT_PRESENT",
      url: "https://glendale.co.us/355/Occupational-Privilege-Tax",
      pattern: "The (\\$\\d+) monthly fee",
      expect: "$5",
    },
  }),
  entry({
    key: "local.greenwood-village-head-tax",
    name: "Greenwood Village occupational privilege tax",
    agency: "City of Greenwood Village",
    sourceUrl: "https://greenwoodvillage.com/1220/Occupational-Privilege-Tax-OPT",
    whereInCode: [NOT_ENCODED],
    changes: "RARELY",
    publishes: null,
    canChangeMidYear: true,
    check: {
      kind: "TEXT_PRESENT",
      url: "https://greenwoodvillage.com/1220/Occupational-Privilege-Tax-OPT",
      pattern: "Both portions are (\\$\\d+) per month",
      expect: "$2",
    },
  }),
  entry({
    key: "local.sheridan-head-tax",
    name: "Sheridan occupational privilege tax",
    agency: "City of Sheridan",
    sourceUrl: "https://ci.sheridan.co.us/288/Occupational-Privilege-Tax",
    whereInCode: [NOT_ENCODED],
    changes: "RARELY",
    publishes: null,
    canChangeMidYear: true,
    check: {
      kind: "TEXT_PRESENT",
      url: "https://ci.sheridan.co.us/288/Occupational-Privilege-Tax",
      pattern: "A (\\$\\d+) per month occupational privilege tax",
      expect: "$3",
    },
  }),
];
