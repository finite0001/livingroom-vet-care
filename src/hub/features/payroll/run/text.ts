export type AgencyCode = "IRS_941" | "IRS_940" | "IRS_945" | "CO_DOR" | "CO_UI" | "CO_FAMLI" | "DENVER_OPT";
const AGENCIES: Record<string, string> = {
  IRS_941: "IRS (income tax, Social Security, Medicare)",
  IRS_940: "IRS (federal unemployment)",
  IRS_945: "IRS (backup withholding)",
  CO_DOR: "Colorado Department of Revenue",
  CO_UI: "Colorado unemployment",
  CO_FAMLI: "Colorado family leave",
  DENVER_OPT: "City of Denver",
};
export const agencyName = (code: string) => AGENCIES[code] ?? code;
