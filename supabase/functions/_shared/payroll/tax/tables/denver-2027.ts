// City and County of Denver occupational privilege tax, for paydays in 2027.
// Amounts read from Denver's own pages in December 2026. Denver's tax guide
// is the 2026 edition; no 2027 edition had been published.

import type { DenverTables } from "./types.ts";

export const DENVER_2027: DenverTables = {
  version: "DEN-2027.1",
  year: 2027,
  effectiveFrom: "2027-01-01",
  effectiveTo: "2027-12-31",
  source: {
    name: "Denver Business Tax FAQs, occupational privilege tax",
    url:
      "https://denvergov.org/Government/Agencies-Departments-Offices/Agencies-Departments-Offices-Directory/Department-of-Finance/Our-Divisions/Treasury/Business-Tax-Information/Business-Tax-FAQ",
    year: 2026,
  },
  guide: {
    name: "Denver Tax Guide Topic 61, Occupational Privilege Taxes",
    url:
      "https://denvergov.org/files/assets/public/v/4/finance/documents/treasury/tax-guides/2026/taxguidetopic61_occupationalprivilegetaxes.pdf",
    year: 2026,
  },
  employeeMonthlyCents: 5_75,
  employerMonthlyCents: 4_00,
  monthlyEarningsThresholdCents: 500_00,
};
