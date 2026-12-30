// Colorado upload files: unemployment wage file, FAMLI wage file, and the
// state W-2 file. SSNs, the EIN and account numbers arrive as arguments when a
// file is built and are never stored by this code.

import type { Cents, IsoDate } from "../contract.ts";
import { toEpochDay } from "../schedule/dates.ts";
import { check, plainAmount } from "./stubMath.ts";
import type { Check } from "./stubMath.ts";
import { stateAccountForFile } from "./stateAccounts.ts";
import type { CoUnemploymentReport, FamliReport } from "./coReports.ts";
import {
  buildRaRecord, buildReRecord, EFW2_RECORD_LENGTH, RecordBuilder, resolveLayout,
} from "./efw2.ts";
import type { Efw2Address, Efw2Employer, Efw2Submitter } from "./efw2.ts";
import type { W2Figures } from "./w2.ts";

export interface UploadFile {
  /** True when every part of the layout was read from the agency's current specification. */
  confirmed: boolean;
  text: string;
  rowCount: number;
  checks: Check[];
  notes: string[];
}

export interface PersonIdentity {
  staffId: string;
  ssn: string;
  firstName: string;
  middleName?: string;
  lastName: string;
}

function ssnOk(ssn: string): boolean {
  // Rules from the FAMLI file specification; they match Social Security's own.
  return /^\d{9}$/.test(ssn) && !ssn.startsWith("000") && !ssn.startsWith("666") && !ssn.startsWith("9") &&
    ssn.slice(3, 5) !== "00" && ssn.slice(5) !== "0000";
}

function identityFor(people: PersonIdentity[], staffId: string): PersonIdentity {
  const p = people.find((x) => x.staffId === staffId);
  if (!p) throw new Error(`No name and Social Security number were given for employee ${staffId}.`);
  if (!ssnOk(p.ssn)) throw new Error(`The Social Security number for employee ${staffId} is not valid. Use 9 digits with no dashes.`);
  return p;
}

// ---------- Colorado unemployment: delimited wage file ----------

export const CO_UI_FILE_SOURCE =
  "Colorado Department of Labor and Employment, Employment and Wage Detail Electronic Filing, Delimited Specification (linked from https://cdle.colorado.gov/ui/employers/resources/myui-employer-user-guide/submitting-a-wage-report)";

export interface CoUiFileInput {
  report: CoUnemploymentReport;
  /** 8-digit employer account number. Cleaned with `cleanStateAccount`, like the other two agencies' numbers. */
  employerAccountNumber: string;
  /** 5-digit unit number. "00000" for a single-unit employer. */
  unitNumber?: string;
  people: PersonIdentity[];
  /** Staff who are owners or officers of the business. */
  ownerOfficerStaffIds?: string[];
}

const UI_NAME = /^[A-Za-z' -]*$/;

/** Comma-delimited wage file for MyUI Employer+. No header row. Save as .csv or .txt. */
export function buildCoUiWageFile(input: CoUiFileInput): UploadFile {
  const { report } = input;
  const employerAccountNumber = stateAccountForFile("CO_UI", input.employerAccountNumber);
  const unit = input.unitNumber ?? "00000";
  if (!/^\d{5}$/.test(unit)) throw new Error("The unit number must be 5 digits.");
  const period = `${report.year}0${report.quarter}`;
  const owners = new Set(input.ownerOfficerStaffIds ?? []);
  const seen = new Set<string>();
  const rows = report.employees.map((e) => {
    const p = identityFor(input.people, e.staffId);
    if (seen.has(p.ssn)) throw new Error(`The same Social Security number is used twice (employee ${e.staffId}).`);
    seen.add(p.ssn);
    const mi = (p.middleName ?? "").trim().slice(0, 1);
    for (const name of [p.lastName, p.firstName, mi]) {
      if (!UI_NAME.test(name)) throw new Error(`Names in the unemployment file may only use letters, spaces, hyphens and apostrophes (employee ${e.staffId}).`);
    }
    if (!p.firstName.trim() || !p.lastName.trim()) throw new Error(`First and last name are required (employee ${e.staffId}).`);
    return [
      employerAccountNumber,
      unit,
      period,
      e.workedMonth1 ? "1" : "0",
      e.workedMonth2 ? "1" : "0",
      e.workedMonth3 ? "1" : "0",
      p.ssn,
      p.lastName.trim(),
      p.firstName.trim(),
      mi,
      plainAmount(e.totalWagesCents),
      "1", // not seasonal
      owners.has(e.staffId) ? "Y" : "N",
      "0", // original filing
    ].join(",");
  });
  return {
    confirmed: true,
    text: rows.map((r) => r + "\r\n").join(""),
    rowCount: rows.length,
    checks: [
      check(rows.every((r) => r.split(",").length === 14), "Every row has 14 fields.", "A row does not have 14 fields."),
      check(rows.length > 0, `${rows.length} employees in the file.`, "The file has no employees. Report a quarter with no wages in MyUI Employer+ by hand."),
    ],
    notes: [
      `Layout: ${CO_UI_FILE_SOURCE}`,
      "One quarter per file. A second file for the same quarter is treated as an adjustment.",
      "Wages are total (gross) unemployment wages for the quarter. The portal works out chargeable wages and the premium.",
    ],
  };
}

// ---------- Colorado FAMLI: CSV wage report, version 2.0 ----------

export const FAMLI_FILE_SOURCE =
  "My FAMLI+ Employer Wage Report File Formats, version 2.0 (linked from https://famli.colorado.gov/employers/third-party-administrators-tpas)";

export const FAMLI_CSV_COLUMNS = [
  "DocumentCount", "AmendedReturn", "FAMLIPremiumStartDate", "FAMLIPremiumEndDate", "PreparerLegalName",
  "PreparerFEIN", "SettlementDate", "ReturnTotalContributionsDue", "EmployerFEIN", "EmployerFAMLIId",
  "EmployerLegalName", "EmployerTaxPayerId", "IndividualName", "FName", "MName", "LName",
  "BusAdrStreet1", "BusAdrStreet2", "BusAdrStreet3", "BusAdrCity", "BusAdrStateCode", "BusAdrPostalCode",
  "BusAdrCountry", "TotalWagesThisPeriod", "TotalContributionsDue", "PaymentAmountTotal", "IsFinalReturn",
  "EmployeeSSN", "EmployeeFirstName", "EmployeeMiddleName", "EmployeeLastName", "YearToDateWages",
  "GrossWagesThisQtr", "SubjectWagesThisQtr", "FAMLIContributionThisQtr",
] as const;

export interface FamliFileInput {
  report: FamliReport;
  employerFein: string;
  /** 10-digit FAMLI ID, if the employer has one. */
  employerFamliId?: string;
  employerLegalName: string;
  address: { street1: string; street2?: string; city: string; state: string; zip: string };
  /** The day the report is submitted. */
  submissionDate: IsoDate;
  /** Amount being paid for this employer. Defaults to the total premium due. */
  paymentAmountCents?: Cents;
  people: PersonIdentity[];
  amended?: boolean;
  finalReturn?: boolean;
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** CSV wage report for My FAMLI+ Employer, single filer. Has a header row. */
export function buildFamliCsv(input: FamliFileInput): UploadFile {
  const { report } = input;
  if (!/^\d{9}$/.test(input.employerFein)) throw new Error("The employer EIN must be 9 digits with no dash.");
  const employerFamliId = input.employerFamliId === undefined ? "" : stateAccountForFile("CO_FAMLI", input.employerFamliId);
  if (!/^[A-Za-z]{2}$/.test(input.address.state)) throw new Error("The state must be a two-letter code.");
  toEpochDay(input.submissionDate);
  if (report.employees.length === 0) {
    throw new Error("This quarter has no employees. A report is still due: file a $0 report by hand in My FAMLI+ Employer.");
  }
  const seen = new Set<string>();
  const rows = report.employees.map((e) => {
    const p = identityFor(input.people, e.staffId);
    if (seen.has(p.ssn)) throw new Error(`The same Social Security number is used twice (employee ${e.staffId}).`);
    seen.add(p.ssn);
    const cells: Record<(typeof FAMLI_CSV_COLUMNS)[number], string> = {
      DocumentCount: String(report.employees.length),
      AmendedReturn: input.amended ? "true" : "false",
      FAMLIPremiumStartDate: report.periodStart,
      FAMLIPremiumEndDate: report.periodEnd,
      PreparerLegalName: "",
      PreparerFEIN: "",
      SettlementDate: `${input.submissionDate}T00:00:00`,
      ReturnTotalContributionsDue: plainAmount(report.totalPremiumDueCents),
      EmployerFEIN: input.employerFein,
      EmployerFAMLIId: employerFamliId,
      EmployerLegalName: input.employerLegalName,
      EmployerTaxPayerId: "",
      IndividualName: "", FName: "", MName: "", LName: "",
      BusAdrStreet1: input.address.street1,
      BusAdrStreet2: input.address.street2 ?? "",
      BusAdrStreet3: "",
      BusAdrCity: input.address.city,
      BusAdrStateCode: input.address.state.toUpperCase(),
      BusAdrPostalCode: input.address.zip,
      BusAdrCountry: "US",
      TotalWagesThisPeriod: plainAmount(report.totalSubjectWagesCents),
      TotalContributionsDue: plainAmount(report.totalPremiumDueCents),
      PaymentAmountTotal: plainAmount(input.paymentAmountCents ?? report.totalPremiumDueCents),
      IsFinalReturn: input.finalReturn ? "true" : "false",
      EmployeeSSN: p.ssn,
      EmployeeFirstName: p.firstName.trim(),
      EmployeeMiddleName: (p.middleName ?? "").trim(),
      EmployeeLastName: p.lastName.trim(),
      YearToDateWages: plainAmount(e.yearToDateWagesCents),
      GrossWagesThisQtr: plainAmount(e.grossWagesThisQuarterCents),
      SubjectWagesThisQtr: plainAmount(e.subjectWagesThisQuarterCents),
      FAMLIContributionThisQtr: plainAmount(e.employeeContributionCents),
    };
    return FAMLI_CSV_COLUMNS.map((c) => csvCell(cells[c])).join(",");
  });
  const lines = [FAMLI_CSV_COLUMNS.join(","), ...rows];
  const subject = report.employees.reduce((s, e) => s + e.subjectWagesThisQuarterCents, 0);
  return {
    confirmed: true,
    text: lines.map((l) => l + "\r\n").join(""),
    rowCount: rows.length,
    checks: [
      check(FAMLI_CSV_COLUMNS.length === 35, "The file has the 35 required columns.", "The file does not have 35 columns."),
      check(subject === report.totalSubjectWagesCents, "Employee wages add up to the report total.", "Employee wages do not add up to the report total."),
    ],
    notes: [
      `Layout: ${FAMLI_FILE_SOURCE}`,
      "The specification lists the columns in two different orders. This file uses the order of the format table (spreadsheet columns A to AI); the portal checks columns by name.",
      "Uploading this file does not pay the premium. Pay as a separate step.",
      "Upload a test file first, as the FAMLI guide advises.",
    ],
  };
}

// ---------- Colorado Department of Revenue: state W-2 file (CDOR-EFW2) ----------

export interface CdorEfw2Employee extends Efw2Address {
  figures: W2Figures;
  ssn: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  suffix?: string;
}

export interface CdorEfw2Input {
  taxYear: number;
  draftLayoutFromYear?: number;
  submitter: Efw2Submitter;
  employer: Efw2Employer;
  /** 8-digit Colorado Account Number. */
  coloradoAccountNumber: string;
  employees: CdorEfw2Employee[];
}

/**
 * State W-2 file for Colorado Revenue Online: RA, RE, one RS per employee, RF.
 * NOT CONFIRMED against Colorado's current specification. Record positions are
 * Social Security's RS record; the Colorado rules (state code 08, account
 * number in positions 248-267, whole-dollar tax, no RW/RO/RT/RU/RV records)
 * come from a 2023 copy of the state guide.
 */
export function buildCdorEfw2(input: CdorEfw2Input): UploadFile {
  const { layout, draft } = resolveLayout(input.taxYear, input.draftLayoutFromYear);
  const coloradoAccountNumber = stateAccountForFile("CO_WITHHOLDING", input.coloradoAccountNumber);
  if (input.employees.length === 0) throw new Error("There are no employees to report.");
  const f = layout.rs;
  const records = [buildRaRecord(layout, input.submitter), buildReRecord(layout, input.taxYear, input.employer)];
  const notWhole: string[] = [];
  const taxOverWages: string[] = [];
  for (const emp of input.employees) {
    const who = `employee ${emp.figures.staffId}`;
    if (emp.figures.year !== input.taxYear) throw new Error(`The W-2 figures for ${who} are for ${emp.figures.year}, not ${input.taxYear}.`);
    if (!ssnOk(emp.ssn)) throw new Error(`The Social Security number for ${who} is not valid. Colorado needs the full number, 9 digits, no dashes.`);
    const wages = emp.figures.box16StateWagesCents;
    const tax = emp.figures.box17StateIncomeTaxCents;
    if (tax % 100 !== 0) notWhole.push(emp.figures.staffId);
    if (tax > wages) taxOverWages.push(emp.figures.staffId);
    const b = new RecordBuilder("RS");
    b.text(f.stateCode, "08")
      .digits(f.ssn, emp.ssn, `Social Security number for ${who}`)
      .text(f.firstName, emp.firstName)
      .text(f.middleName, emp.middleName)
      .text(f.lastName, emp.lastName)
      .text(f.suffix, emp.suffix)
      .text(f.locationAddress, emp.locationAddress)
      .text(f.deliveryAddress, emp.deliveryAddress)
      .text(f.city, emp.city)
      .text(f.state, emp.state)
      .text(f.zip, emp.zip)
      .text(f.zipExtension, emp.zipExtension)
      .text(f.stateEmployerAccountNumber, coloradoAccountNumber)
      .text(f.stateCode2, "08")
      .number(f.stateTaxableWages, wages, `Colorado wages for ${who}`)
      .number(f.stateIncomeTaxWithheld, tax, `Colorado tax for ${who}`);
    records.push(b.build());
  }
  const rf = new RecordBuilder("RF");
  rf.number(layout.rf.count, input.employees.length, "Number of employees");
  records.push(rf.build());

  return {
    confirmed: false,
    text: records.map((r) => r + "\r\n").join(""),
    rowCount: input.employees.length,
    checks: [
      check(records.every((r) => r.length === EFW2_RECORD_LENGTH), "Every record is 512 characters.", "A record is not 512 characters."),
      check(notWhole.length === 0, "Colorado tax is in whole dollars for everyone.", `Colorado tax is not in whole dollars for: ${notWhole.join(", ")}.`),
      check(taxOverWages.length === 0, "Colorado tax is not more than wages for anyone.", `Colorado tax is more than Colorado wages for: ${taxOverWages.join(", ")}.`),
      check(!draft, "The layout is for this tax year.", `Draft only: built on the ${layout.taxYear} layout. Do not upload.`),
    ],
    notes: [
      "NOT CONFIRMED. Check this file against Colorado's current CDOR-EFW2 specification before the first upload. The Colorado rules used here come from a 2023 copy of the withholding guide.",
      "Not confirmed: whether the final (RF) record counts the state (RS) records, and whether the account number is left-justified in positions 248 to 267.",
      "If this file is in doubt, Revenue Online also takes manual entry or the state's spreadsheet template.",
      `Record positions: ${layout.source}`,
    ],
  };
}
