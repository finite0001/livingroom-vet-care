// Guard against SSNs and bank numbers in anything that is logged, hashed for
// evidence, or sent to accounting. Pure. It looks at the shape of values and
// at field names. Findings name the place, never the value.

export type SensitiveKind = "SSN_SHAPED" | "BANK_NUMBER_SHAPED" | "SENSITIVE_FIELD_NAME";

export interface SensitiveFinding {
  path: string;
  kind: SensitiveKind;
}

export interface GuardOptions {
  /**
   * Field names whose values may be plain digit runs, such as an agency's
   * confirmation number. They are still checked for the 123-45-6789 shape.
   * In free text, a number written as "Confirmation 1234567890" is allowed too.
   */
  longNumberFields?: string[];
}

export const DEFAULT_LONG_NUMBER_FIELDS = ["confirmationNumber"];

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// 123-45-6789 or 123 45 6789.
const SSN_SPACED = /(?<![A-Za-z0-9])\d{3}[- ]\d{2}[- ]\d{4}(?![A-Za-z0-9])/;
// Nine digits standing alone: an unformatted SSN, or a bank routing number.
const NINE_DIGITS = /(?<![A-Za-z0-9])\d{9}(?![A-Za-z0-9])/;
// Ten to seventeen digits standing alone.
const BANK = /(?<![A-Za-z0-9])\d{10,17}(?![A-Za-z0-9])/;
// "Confirmation 123456789012345" in a memo is an agency's receipt number.
const CONFIRMATION_PHRASE = /\bConfirmation \d{6,20}(?![A-Za-z0-9])/g;
const SENSITIVE_NAMES = new Set([
  "ssn", "socialsecuritynumber", "socialsecurityno", "taxpayerid", "itin",
  "bankaccount", "bankaccountnumber", "accountnumber", "routing", "routingnumber", "iban",
]);

function normalName(key: string): string {
  return key.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
}

function isMasked(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (typeof value !== "string") return false;
  return value.replace(/[^0-9]/g, "").length <= 4;
}

function checkText(text: string, path: string, longAllowed: boolean, out: SensitiveFinding[]): void {
  const plain = text.replace(UUID, " ").replace(CONFIRMATION_PHRASE, "Confirmation");
  if (SSN_SPACED.test(plain)) out.push({ path, kind: "SSN_SHAPED" });
  else if (longAllowed) return;
  else if (NINE_DIGITS.test(plain)) out.push({ path, kind: "SSN_SHAPED" });
  else if (BANK.test(plain)) out.push({ path, kind: "BANK_NUMBER_SHAPED" });
}

function walk(value: unknown, path: string, key: string, longFields: Set<string>, out: SensitiveFinding[]): void {
  const longAllowed = longFields.has(key);
  if (typeof value === "string") {
    checkText(value, path, longAllowed, out);
  } else if (typeof value === "number") {
    // Money fields end in "Cents" and are amounts, not identifiers.
    if (Number.isInteger(value) && !/cents$/i.test(key)) checkText(String(Math.abs(value)), path, longAllowed, out);
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, `${path}[${index}]`, key, longFields, out));
  } else if (value !== null && typeof value === "object") {
    for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
      const childPath = `${path}.${childKey}`;
      checkText(childKey, `${childPath} (field name)`, false, out);
      if (SENSITIVE_NAMES.has(normalName(childKey)) && !isMasked(child)) {
        out.push({ path: childPath, kind: "SENSITIVE_FIELD_NAME" });
        continue;
      }
      walk(child, childPath, childKey, longFields, out);
    }
  }
}

/** Every place in the value that looks like an SSN or a bank number. */
export function findSensitive(value: unknown, options: GuardOptions = {}): SensitiveFinding[] {
  const out: SensitiveFinding[] = [];
  walk(value, "$", "", new Set(options.longNumberFields ?? DEFAULT_LONG_NUMBER_FIELDS), out);
  return out;
}

export class SensitiveDataError extends Error {
  findings: SensitiveFinding[];
  constructor(findings: SensitiveFinding[]) {
    const places = findings.slice(0, 5).map((item) => item.path).join(", ");
    super(`This record was not saved. It looks like it holds a Social Security or bank number at: ${places}.`);
    this.name = "SensitiveDataError";
    this.findings = findings;
  }
}

/** Throws when the value holds anything shaped like an SSN or bank number. */
export function assertNoSensitive(value: unknown, options: GuardOptions = {}): void {
  const findings = findSensitive(value, options);
  if (findings.length > 0) throw new SensitiveDataError(findings);
}

/** True when text (a CSV file, a memo) is free of SSN and bank number shapes. */
export function textIsClean(text: string): boolean {
  return findSensitive(text, { longNumberFields: [] }).length === 0;
}
