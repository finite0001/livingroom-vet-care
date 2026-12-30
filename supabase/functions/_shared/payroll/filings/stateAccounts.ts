// The clinic's account numbers with the Colorado agencies: what a person may type, and what the upload files need.
// The setup screen and the file builders both use this, so a number that can be saved can also be filed.

export type StateAccount = "CO_UI" | "CO_WITHHOLDING" | "CO_FAMLI";

export type CleanAccount = { ok: true; value: string } | { ok: false; message: string };

const RULES: Record<StateAccount, { digits: number; message: string }> = {
  // Eight digits, numbers only: "Delimited Specification", linked from
  // cdle.colorado.gov/ui/employers/resources/myui-employer-user-guide/submitting-a-wage-report (example 01234569).
  CO_UI: { digits: 8, message: "The unemployment account number must be 8 digits, like 01234569. Copy it from MyUI Employer+, with any zero at the front." },
  // "The eight-digit Colorado wage withholding account number": tax.colorado.gov/withholding-FAQ.
  CO_WITHHOLDING: { digits: 8, message: "The Colorado withholding account number must be 8 digits, like 12345678. It is on letters from the Department of Revenue." },
  // "EmployerFAMLIId must be 10 digits or blank": FAMLI Wage Reporting File Specifications.
  CO_FAMLI: { digits: 10, message: "The FAMLI ID must be 10 digits, like 1234567890. Copy it from My FAMLI+ Employer." },
};

/**
 * The number as the upload file needs it, digits only, or one sentence that says what to type.
 * Spaces and hyphens are removed. Two longer printed forms are shortened the way the agency describes:
 * an unemployment number from before MyUI Employer+ (123456.12-1 is now 01234561, cdle.colorado.gov
 * "Employer FAQs"), and a withholding number printed with a site number after it (the account number is
 * the first eight digits, tax.colorado.gov/how-to-look-up-CAN).
 * An empty value is refused, so leave a blank optional number out before calling.
 */
export function cleanStateAccount(agency: StateAccount, typed: string): CleanAccount {
  const rule = RULES[agency];
  const text = typed.trim().replace(/[\u2010-\u2015\u2212]/g, "-");
  if (agency === "CO_UI") {
    const old = /^(\d{6})\s*\.\s*\d{2}\s*-?\s*(\d)$/.exec(text);
    if (old) return { ok: true, value: `0${old[1]}${old[2]}` };
  }
  if (agency === "CO_WITHHOLDING") {
    const withSite = /^(\d{8})\s*[-\s]\s*\d{3,4}$/.exec(text);
    if (withSite) return { ok: true, value: withSite[1] };
  }
  const value = text.replace(/[\s-]/g, "");
  return /^\d+$/.test(value) && value.length === rule.digits ? { ok: true, value } : { ok: false, message: rule.message };
}

/** For the file builders: the clean number, or an error that says what to fix. */
export function stateAccountForFile(agency: StateAccount, saved: string): string {
  const clean = cleanStateAccount(agency, saved);
  if (clean.ok === false) throw new Error(clean.message);
  return clean.value;
}
