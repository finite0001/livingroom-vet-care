// Social Security wage file (EFW2) generator. Fixed-width, 512 characters per record.
// Layouts are kept per tax year with their source. SSNs and the EIN arrive as
// arguments when the file is built and are never stored by this code.

import type { Cents } from "../contract.ts";
import { check, money } from "./stubMath.ts";
import type { Check } from "./stubMath.ts";
import type { W2Figures } from "./w2.ts";

export const EFW2_RECORD_LENGTH = 512;

type Range = readonly [start: number, end: number]; // 1-based, inclusive

export interface Efw2Layout {
  taxYear: number;
  source: string;
  ra: Record<string, Range>;
  re: Record<string, Range>;
  rw: Record<string, Range>;
  /** Every money field of the RW record. All are zero-filled. */
  rwMoney: Record<string, Range>;
  roMoney: Record<string, Range>;
  rt: { count: Range; money: Record<string, Range> };
  ru: { count: Range; money: Record<string, Range> };
  rf: { count: Range };
  /** RS (state) record, as laid out by Social Security. States may change its use. */
  rs: Record<string, Range>;
  socialSecurityWageBaseCents: Cents;
}

const LAYOUTS: Record<number, Efw2Layout> = {
  2026: {
    taxYear: 2026,
    source: "Social Security Administration Publication 42-007, EFW2 Tax Year 2026 (dated 12/7/2026), https://www.ssa.gov/employer/efw/26efw2.pdf",
    ra: {
      submitterEin: [3, 11], userId: [12, 19], softwareVendorCode: [20, 23], resubIndicator: [29, 29],
      resubWfid: [30, 35], softwareCode: [36, 37], companyName: [38, 94], companyLocationAddress: [95, 116],
      companyDeliveryAddress: [117, 138], companyCity: [139, 160], companyState: [161, 162],
      companyZip: [163, 167], companyZipExtension: [168, 171], submitterName: [217, 273],
      submitterLocationAddress: [274, 295], submitterDeliveryAddress: [296, 317], submitterCity: [318, 339],
      submitterState: [340, 341], submitterZip: [342, 346], submitterZipExtension: [347, 350],
      contactName: [396, 422], contactPhone: [423, 437], contactPhoneExtension: [438, 442],
      contactEmail: [446, 485], contactFax: [489, 498], preparerCode: [500, 500],
    },
    re: {
      taxYear: [3, 6], agentIndicator: [7, 7], ein: [8, 16], agentForEin: [17, 25], terminatingBusiness: [26, 26],
      establishmentNumber: [27, 30], otherEin: [31, 39], employerName: [40, 96], locationAddress: [97, 118],
      deliveryAddress: [119, 140], city: [141, 162], state: [163, 164], zip: [165, 169], zipExtension: [170, 173],
      kindOfEmployer: [174, 174], employmentCode: [219, 219], taxJurisdictionCode: [220, 220],
      thirdPartySickPay: [221, 221], contactName: [222, 248], contactPhone: [249, 263],
      contactPhoneExtension: [264, 268], contactFax: [269, 278], contactEmail: [279, 318], signaturePin: [319, 328],
    },
    rw: {
      ssn: [3, 11], firstName: [12, 26], middleName: [27, 41], lastName: [42, 61], suffix: [62, 65],
      locationAddress: [66, 87], deliveryAddress: [88, 109], city: [110, 131], state: [132, 133],
      zip: [134, 138], zipExtension: [139, 142],
      statutoryEmployee: [486, 486], retirementPlan: [488, 488], thirdPartySickPay: [489, 489],
    },
    rwMoney: {
      wages: [188, 198], federalIncomeTax: [199, 209], socialSecurityWages: [210, 220],
      socialSecurityTax: [221, 231], medicareWages: [232, 242], medicareTax: [243, 253],
      socialSecurityTips: [254, 264], dependentCare: [276, 286], deferred401k: [287, 297],
      deferred403b: [298, 308], deferred408k6: [309, 319], deferred457b: [320, 330], deferred501c18D: [331, 341],
      nonqualified457: [353, 363], employerHsa: [364, 374], nonqualifiedNot457: [375, 385],
      combatPay: [386, 396], groupTermLife: [408, 418], stockOptions: [419, 429], deferrals409A: [430, 440],
      roth401k: [441, 451], roth403b: [452, 462], employerHealthCoverage: [463, 473], qsehra: [474, 484],
    },
    roMoney: {
      allocatedTips: [12, 22], uncollectedTaxOnTipsCombined: [23, 33], medicalSavingsAccount: [34, 44],
      simpleRetirement: [45, 55], adoptionExpenses: [56, 66], uncollectedSsOnLifeInsurance: [67, 77],
      uncollectedMedicareOnLifeInsurance: [78, 88], income409AFailure: [89, 99], roth457b: [111, 121],
      income83i: [122, 132], deferrals83i: [133, 143], medicaidWaiver: [144, 154],
      uncollectedSsOnTips: [155, 165], uncollectedMedicareOnTips: [166, 176], nontaxableSickPay: [177, 187],
      goldenParachuteExcise: [188, 198], businessExpenseReimbursements: [199, 209],
      movingExpense: [210, 220], trumpAccount: [221, 231], cashTips: [232, 242], qualifiedOvertime: [243, 253],
      puertoRicoWages: [275, 285], puertoRicoCommissions: [286, 296], puertoRicoAllowances: [297, 307],
      puertoRicoTips: [308, 318], puertoRicoTotal: [319, 329], puertoRicoTax: [330, 340],
      puertoRicoRetirement: [341, 351], territoryWages: [363, 373], territoryTax: [374, 384],
    },
    rt: {
      count: [3, 9],
      money: {
        wages: [10, 24], federalIncomeTax: [25, 39], socialSecurityWages: [40, 54], socialSecurityTax: [55, 69],
        medicareWages: [70, 84], medicareTax: [85, 99], socialSecurityTips: [100, 114], dependentCare: [130, 144],
        deferred401k: [145, 159], deferred403b: [160, 174], deferred408k6: [175, 189], deferred457b: [190, 204],
        deferred501c18D: [205, 219], nonqualified457: [235, 249], employerHsa: [250, 264],
        nonqualifiedNot457: [265, 279], combatPay: [280, 294], employerHealthCoverage: [295, 309],
        groupTermLife: [310, 324], thirdPartySickPayTax: [325, 339], stockOptions: [340, 354],
        deferrals409A: [355, 369], roth401k: [370, 384], roth403b: [385, 399], qsehra: [400, 414],
      },
    },
    ru: {
      count: [3, 9],
      money: {
        allocatedTips: [10, 24], uncollectedTaxOnTipsCombined: [25, 39], medicalSavingsAccount: [40, 54],
        simpleRetirement: [55, 69], adoptionExpenses: [70, 84], uncollectedSsOnLifeInsurance: [85, 99],
        uncollectedMedicareOnLifeInsurance: [100, 114], income409AFailure: [115, 129], roth457b: [145, 159],
        income83i: [160, 174], deferrals83i: [175, 189], medicaidWaiver: [190, 204],
        uncollectedSsOnTips: [205, 219], uncollectedMedicareOnTips: [220, 234], nontaxableSickPay: [235, 249],
        goldenParachuteExcise: [250, 264], businessExpenseReimbursements: [265, 279], movingExpense: [280, 294],
        trumpAccount: [295, 309], cashTips: [310, 324], qualifiedOvertime: [325, 339],
        puertoRicoWages: [355, 369], puertoRicoCommissions: [370, 384], puertoRicoAllowances: [385, 399],
        puertoRicoTips: [400, 414], puertoRicoTotal: [415, 429], puertoRicoTax: [430, 444],
        puertoRicoRetirement: [445, 459], territoryWages: [460, 474], territoryTax: [475, 489],
      },
    },
    rf: { count: [8, 16] },
    rs: {
      stateCode: [3, 4], ssn: [10, 18], firstName: [19, 33], middleName: [34, 48], lastName: [49, 68],
      suffix: [69, 72], locationAddress: [73, 94], deliveryAddress: [95, 116], city: [117, 138],
      state: [139, 140], zip: [141, 145], zipExtension: [146, 149],
      stateEmployerAccountNumber: [248, 267], stateCode2: [274, 275], stateTaxableWages: [276, 286],
      stateIncomeTaxWithheld: [287, 297],
    },
    socialSecurityWageBaseCents: 18_450_000,
  },
};

export function efw2LayoutFor(taxYear: number): Efw2Layout {
  const layout = LAYOUTS[taxYear];
  if (!layout) {
    throw new Error(
      `The Social Security wage file layout for ${taxYear} is not in the app yet. Social Security publishes a new one each year. It must be added and checked first.`,
    );
  }
  return layout;
}

/**
 * The layout to use for a tax year. With `draftFromYear`, an earlier year's
 * layout is used to make a test file; the result is marked as a draft.
 */
export function resolveLayout(taxYear: number, draftFromYear?: number): { layout: Efw2Layout; draft: boolean } {
  if (draftFromYear === undefined || draftFromYear === taxYear) return { layout: efw2LayoutFor(taxYear), draft: false };
  if (LAYOUTS[taxYear]) return { layout: LAYOUTS[taxYear], draft: false };
  return { layout: efw2LayoutFor(draftFromYear), draft: true };
}

// ---------- Field writers ----------

export class RecordBuilder {
  private chars: string[];
  constructor(id: string) {
    this.chars = new Array(EFW2_RECORD_LENGTH).fill(" ");
    this.chars[0] = id[0];
    this.chars[1] = id[1];
  }
  private put(range: Range, text: string): void {
    const [start, end] = range;
    const width = end - start + 1;
    if (text.length !== width) throw new Error("Field writer bug: wrong width.");
    for (let i = 0; i < width; i++) this.chars[start - 1 + i] = text[i];
  }
  /** Letters and numbers: upper case, left-justified, blank-filled, cut to fit. */
  text(range: Range, value: string | undefined, keepCase = false): this {
    const width = range[1] - range[0] + 1;
    let v = (value ?? "").trim();
    if (!keepCase) v = v.toUpperCase();
    if (!/^[\x20-\x7E]*$/.test(v)) throw new Error(`"${v}" has characters the wage file cannot hold. Use plain letters, numbers and basic punctuation.`);
    this.put(range, v.slice(0, width).padEnd(width, " "));
    return this;
  }
  /** Digits only, exactly the field width. */
  digits(range: Range, value: string, what: string): this {
    const width = range[1] - range[0] + 1;
    if (!new RegExp(`^\\d{${width}}$`).test(value)) throw new Error(`${what} must be ${width} digits with no dashes.`);
    this.put(range, value);
    return this;
  }
  /** Whole number, right-justified, zero-filled. Used for counts and for money in cents. */
  number(range: Range, value: number, what: string): this {
    const width = range[1] - range[0] + 1;
    if (!Number.isInteger(value) || value < 0) throw new Error(`${what} must be a whole number, zero or more. Got ${value}.`);
    const s = String(value);
    if (s.length > width) throw new Error(`${what} is too large for the wage file.`);
    this.put(range, s.padStart(width, "0"));
    return this;
  }
  build(): string {
    return this.chars.join("");
  }
}

// ---------- Inputs ----------

export interface Efw2Address {
  locationAddress?: string; // suite, floor
  deliveryAddress: string; // street or PO box
  city: string;
  state: string;
  zip: string;
  zipExtension?: string;
}

export interface Efw2Submitter extends Efw2Address {
  ein: string;
  /** Social Security Business Services Online user ID of the person sending the file. */
  userId: string;
  companyName: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
}

export interface Efw2Employer extends Efw2Address {
  ein: string;
  name: string;
  contactName: string;
  contactPhone: string;
  contactEmail?: string;
  /** Optional employer signature PIN, in the form S-123456-7. */
  signaturePin?: string;
}

export interface Efw2Employee extends Efw2Address {
  figures: W2Figures;
  ssn: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  suffix?: string;
}

export interface Efw2Input {
  taxYear: number;
  /** Use an earlier year's layout to make a test file when this year's is not loaded yet. */
  draftLayoutFromYear?: number;
  submitter: Efw2Submitter;
  employer: Efw2Employer;
  employees: Efw2Employee[];
}

export interface Efw2File {
  taxYear: number;
  layoutYear: number;
  /** True when built on another year's layout. A draft must not be sent to Social Security. */
  draft: boolean;
  /** The file text. Each record is 512 characters followed by a carriage return and line feed. */
  text: string;
  records: string[];
  employeeCount: number;
  checks: Check[];
  notes: string[];
}

const EIN_BAD_PREFIX = ["00", "07", "08", "09", "17", "18", "19", "28", "29", "49", "69", "70", "78", "79", "89"];

function checkEin(ein: string, who: string): void {
  if (!/^\d{9}$/.test(ein)) throw new Error(`The ${who} EIN must be 9 digits with no dash.`);
  if (EIN_BAD_PREFIX.includes(ein.slice(0, 2))) throw new Error(`The ${who} EIN starts with two digits Social Security does not accept.`);
}

function checkSsn(ssn: string, who: string): void {
  if (!/^\d{9}$/.test(ssn)) throw new Error(`The Social Security number for ${who} must be 9 digits with no dashes.`);
  if (ssn !== "000000000" && (ssn.startsWith("666") || ssn.startsWith("9"))) {
    throw new Error(`The Social Security number for ${who} cannot start with 666 or 9.`);
  }
}

function address(b: RecordBuilder, f: Record<string, Range>, a: Efw2Address, prefix = ""): void {
  const key = (name: string) => f[prefix ? prefix + name[0].toUpperCase() + name.slice(1) : name];
  if (!/^[A-Za-z]{2}$/.test(a.state)) throw new Error(`State must be a two-letter code. Got "${a.state}".`);
  if (!/^\d{5}$/.test(a.zip)) throw new Error(`ZIP code must be 5 digits. Got "${a.zip}".`);
  if (a.zipExtension !== undefined && a.zipExtension !== "" && !/^\d{4}$/.test(a.zipExtension)) throw new Error("ZIP extension must be 4 digits.");
  b.text(key("locationAddress"), a.locationAddress)
    .text(key("deliveryAddress"), a.deliveryAddress)
    .text(key("city"), a.city)
    .text(key("state"), a.state)
    .text(key("zip"), a.zip)
    .text(key("zipExtension"), a.zipExtension);
}

const BOX12_TO_FIELD: Record<string, { record: "RW" | "RO"; field: string }> = {
  D: { record: "RW", field: "deferred401k" },
  E: { record: "RW", field: "deferred403b" },
  S: { record: "RO", field: "simpleRetirement" },
  AA: { record: "RW", field: "roth401k" },
  W: { record: "RW", field: "employerHsa" },
  DD: { record: "RW", field: "employerHealthCoverage" },
  TT: { record: "RO", field: "qualifiedOvertime" },
};

function phoneDigits(phone: string, who: string): string {
  const d = phone.replace(/\D/g, "");
  if (d.length < 10 || d.length > 15) throw new Error(`The ${who} phone number needs 10 digits, area code first.`);
  return d;
}

export function buildRaRecord(layout: Efw2Layout, s: Efw2Submitter): string {
  checkEin(s.ein, "submitter");
  if (!/^[A-Za-z0-9]{8}$/.test(s.userId)) throw new Error("The Business Services Online user ID must be 8 letters or numbers.");
  if (!s.contactName.trim()) throw new Error("A contact name is required.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.contactEmail)) throw new Error("A valid contact e-mail address is required.");
  const f = layout.ra;
  const b = new RecordBuilder("RA");
  b.digits(f.submitterEin, s.ein, "Submitter EIN")
    .text(f.userId, s.userId)
    .text(f.resubIndicator, "0")
    .text(f.softwareCode, "98") // in-house program
    .text(f.companyName, s.companyName)
    .text(f.submitterName, s.companyName)
    .text(f.contactName, s.contactName)
    .text(f.contactPhone, phoneDigits(s.contactPhone, "contact"))
    .text(f.contactEmail, s.contactEmail, true)
    .text(f.preparerCode, "L"); // self-prepared
  address(b, f, s, "company");
  address(b, f, s, "submitter");
  return b.build();
}

export function buildReRecord(layout: Efw2Layout, taxYear: number, e: Efw2Employer): string {
  checkEin(e.ein, "employer");
  if (!e.name.trim()) throw new Error("The employer name is required.");
  if (!e.contactName.trim()) throw new Error("An employer contact name is required.");
  if (e.signaturePin !== undefined && !/^S-\d{6}-\d$/.test(e.signaturePin)) throw new Error("The employer signature PIN must look like S-123456-7.");
  const f = layout.re;
  const b = new RecordBuilder("RE");
  b.number(f.taxYear, taxYear, "Tax year")
    .digits(f.ein, e.ein, "Employer EIN")
    .text(f.terminatingBusiness, "0")
    .text(f.employerName, e.name)
    .text(f.kindOfEmployer, "N") // none apply
    .text(f.employmentCode, "R") // regular, Form 941
    .text(f.thirdPartySickPay, "0")
    .text(f.contactName, e.contactName)
    .text(f.contactPhone, phoneDigits(e.contactPhone, "employer contact"))
    .text(f.contactEmail, e.contactEmail, true)
    .text(f.signaturePin, e.signaturePin);
  address(b, f, e);
  return b.build();
}

function moneyValues(figures: W2Figures): { rw: Record<string, Cents>; ro: Record<string, Cents> } {
  const rw: Record<string, Cents> = {
    wages: figures.box1WagesCents,
    federalIncomeTax: figures.box2FederalIncomeTaxCents,
    socialSecurityWages: figures.box3SocialSecurityWagesCents,
    socialSecurityTax: figures.box4SocialSecurityTaxCents,
    medicareWages: figures.box5MedicareWagesCents,
    medicareTax: figures.box6MedicareTaxCents,
  };
  const ro: Record<string, Cents> = {};
  for (const item of figures.box12) {
    const target = BOX12_TO_FIELD[item.code];
    if (!target) throw new Error(`Box 12 code ${item.code} is not supported by the wage file builder.`);
    const bag = target.record === "RW" ? rw : ro;
    bag[target.field] = (bag[target.field] ?? 0) + item.cents;
  }
  return { rw, ro };
}

/** Build the Social Security wage file. */
export function buildEfw2(input: Efw2Input): Efw2File {
  const { layout, draft } = resolveLayout(input.taxYear, input.draftLayoutFromYear);
  if (input.employees.length === 0) throw new Error("There are no employees to report.");
  const notes: string[] = [`Layout: ${layout.source}`];
  if (draft) {
    notes.push(`DRAFT. The ${input.taxYear} layout is not loaded, so the ${layout.taxYear} layout was used. Do not send this file to Social Security. Load the ${input.taxYear} layout first.`);
  }
  notes.push("Test the file with Social Security's AccuWage Online before uploading it.");

  const records: string[] = [buildRaRecord(layout, input.submitter), buildReRecord(layout, input.taxYear, input.employer)];
  const rtTotals: Record<string, Cents> = {};
  const ruTotals: Record<string, Cents> = {};
  let roCount = 0;
  const seen = new Set<string>();
  const duplicates: string[] = [];

  for (const emp of input.employees) {
    const who = `employee ${emp.figures.staffId}`;
    if (emp.figures.year !== input.taxYear) throw new Error(`The W-2 figures for ${who} are for ${emp.figures.year}, not ${input.taxYear}.`);
    checkSsn(emp.ssn, who);
    if (emp.ssn !== "000000000") {
      if (seen.has(emp.ssn)) duplicates.push(emp.figures.staffId);
      seen.add(emp.ssn);
    }
    if (!emp.firstName.trim() || !emp.lastName.trim()) throw new Error(`First and last name are required for ${who}.`);
    const { rw, ro } = moneyValues(emp.figures);

    const b = new RecordBuilder("RW");
    b.digits(layout.rw.ssn, emp.ssn, `Social Security number for ${who}`)
      .text(layout.rw.firstName, emp.firstName)
      .text(layout.rw.middleName, emp.middleName)
      .text(layout.rw.lastName, emp.lastName)
      .text(layout.rw.suffix, emp.suffix)
      .text(layout.rw.statutoryEmployee, "0")
      .text(layout.rw.retirementPlan, emp.figures.box13RetirementPlan ? "1" : "0")
      .text(layout.rw.thirdPartySickPay, "0");
    address(b, layout.rw, emp);
    for (const [name, range] of Object.entries(layout.rwMoney)) {
      const cents = rw[name] ?? 0;
      b.number(range, cents, `${name} for ${who}`);
      if (layout.rt.money[name]) rtTotals[name] = (rtTotals[name] ?? 0) + cents;
    }
    for (const name of Object.keys(rw)) {
      if (!layout.rwMoney[name]) throw new Error(`The ${layout.taxYear} layout has no RW field for ${name}.`);
    }
    records.push(b.build());

    if (Object.values(ro).some((c) => c > 0)) {
      const o = new RecordBuilder("RO");
      for (const [name, range] of Object.entries(layout.roMoney)) {
        const cents = ro[name] ?? 0;
        o.number(range, cents, `${name} for ${who}`);
        ruTotals[name] = (ruTotals[name] ?? 0) + cents;
      }
      for (const name of Object.keys(ro)) {
        if (!layout.roMoney[name]) throw new Error(`The ${layout.taxYear} layout has no RO field for ${name}.`);
      }
      records.push(o.build());
      roCount++;
    }
  }

  const rt = new RecordBuilder("RT");
  rt.number(layout.rt.count, input.employees.length, "Number of employees");
  for (const [name, range] of Object.entries(layout.rt.money)) rt.number(range, rtTotals[name] ?? 0, `Total ${name}`);
  records.push(rt.build());

  if (roCount > 0) {
    const ru = new RecordBuilder("RU");
    ru.number(layout.ru.count, roCount, "Number of optional records");
    for (const [name, range] of Object.entries(layout.ru.money)) ru.number(range, ruTotals[name] ?? 0, `Total ${name}`);
    records.push(ru.build());
  }

  const rf = new RecordBuilder("RF");
  rf.number(layout.rf.count, input.employees.length, "Number of employees");
  records.push(rf.build());

  const sum = (pick: (f: W2Figures) => Cents) => input.employees.reduce((s, e) => s + pick(e.figures), 0);
  const checks: Check[] = [
    check(records.every((r) => r.length === EFW2_RECORD_LENGTH), "Every record is 512 characters.", "A record is not 512 characters."),
    check(
      (rtTotals.wages ?? 0) === sum((f) => f.box1WagesCents) && (rtTotals.socialSecurityWages ?? 0) === sum((f) => f.box3SocialSecurityWagesCents) &&
        (rtTotals.medicareWages ?? 0) === sum((f) => f.box5MedicareWagesCents) && (rtTotals.federalIncomeTax ?? 0) === sum((f) => f.box2FederalIncomeTaxCents),
      `Total record equals the sum of ${input.employees.length} employee records (wages ${money(rtTotals.wages ?? 0)}).`,
      "The total record does not equal the sum of the employee records.",
    ),
    check(duplicates.length === 0, "No Social Security number appears twice.", `The same Social Security number is used for more than one employee: ${duplicates.join(", ")}.`),
    check(!draft, "The layout is for this tax year.", `Draft only: built on the ${layout.taxYear} layout. Do not upload.`),
  ];
  if (!draft) {
    const over = input.employees.filter((e) => e.figures.box3SocialSecurityWagesCents > layout.socialSecurityWageBaseCents).map((e) => e.figures.staffId);
    checks.push(check(over.length === 0, "Social Security wages are within the wage base for everyone.", `Social Security wages are over the wage base for: ${over.join(", ")}.`));
  }

  return {
    taxYear: input.taxYear, layoutYear: layout.taxYear, draft,
    text: records.map((r) => r + "\r\n").join(""),
    records, employeeCount: input.employees.length, checks, notes,
  };
}
