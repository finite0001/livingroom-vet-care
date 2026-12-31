// Colorado tables for paydays in 2027.
// Withholding: form DR 1098 (2027), six brackets. Column B is copied exactly
// as printed (25,001, 100,001 ...). See colorado.ts for the two readings.

import type { ColoradoTables } from "./types.ts";

export const COLORADO_2027: ColoradoTables = {
  version: "CO-2027.1",
  year: 2027,
  effectiveFrom: "2027-01-01",
  effectiveTo: "2027-12-31",
  // DR 1098 Pay Period Table.
  payPeriodsPerYear: [1, 2, 4, 12, 24, 26, 52, 260],
  withholding: {
    source: {
      name: "Colorado DR 1098 (2027) Withholding Worksheet for Employers",
      url: "https://tax.colorado.gov/sites/default/files/2026-11/DR_1098_2027.pdf",
      year: 2027,
    },
    calculator: {
      name: "DR 1098 Withholding Calculator, November 2026 revision for 2027",
      url:
        "https://tax.colorado.gov/sites/default/files/2026-11/DR_1098_Withholding_Calculator_Nov_2026_Revision_for_2027.xlsx",
      year: 2027,
    },
    allowanceByStatusCents: {
      MARRIED_JOINT: 11_000_00,
      SINGLE_OR_MFS: 5_500_00,
      HEAD_OF_HOUSEHOLD: 8_500_00,
    },
    rows: [
      { atLeastCents: 0, baseCents: 0, rateBasisPoints: 370 },
      { atLeastCents: 25_001_00, baseCents: 925_00, rateBasisPoints: 420 },
      { atLeastCents: 100_001_00, baseCents: 4_075_00, rateBasisPoints: 440 },
      { atLeastCents: 500_001_00, baseCents: 21_675_00, rateBasisPoints: 740 },
      { atLeastCents: 750_001_00, baseCents: 40_175_00, rateBasisPoints: 790 },
      { atLeastCents: 1_000_001_00, baseCents: 59_925_00, rateBasisPoints: 840 },
    ],
    bracketReading: "PRINTED_FORM",
    workbookOffsetCents: 1_00,
    exemptW4Report: {
      source: {
        name: "Colorado Wage Withholding Tax Guide (revised January 2026), Part 1",
        url: "https://tax.colorado.gov/sites/tax/files/documents/Wage_Withholding_Tax_Guide_Jan_2026.pdf",
        year: 2026,
      },
      weeklyWagesOverCents: 200_00,
    },
    roundToCents: 100,
    roundingSource: {
      name: "Colorado withholding filing frequency and due dates (whole dollar rule)",
      url: "https://tax.colorado.gov/withholding-filing-frequency-due-dates",
      year: 2027,
    },
  },
  unemployment: {
    source: {
      name: "Colorado unemployment premium rates and chargeable wage base",
      url: "https://cdle.colorado.gov/ui/employers/requirements/premiums/premium-rates",
      year: 2027,
    },
    wageBaseCents: 32_100_00,
    // The base rate, support rate and any solvency surcharge all apply to
    // the same chargeable wages. The rates themselves come from the
    // employer's own rate notice, never from this file.
    solvencySurchargeInEffect: false,
    surchargeSource: {
      name: "Colorado unemployment introductory rates (base, support and solvency surcharge)",
      url: "https://cdle.colorado.gov/ui/employers/requirements/premiums/introductory-rates",
      year: 2027,
    },
    retirementDeferralsAreWages: true,
    wagesSource: {
      name: "Colorado unemployment wage reporting",
      url: "https://cdle.colorado.gov/ui/employers/requirements/premiums/wage-reporting",
      year: 2027,
    },
  },
  famli: {
    source: {
      name: "Colorado FAMLI premium and benefits calculator",
      url: "https://famli.colorado.gov/individuals-and-families/how-famli-works/premium-and-benefits-calculator",
      year: 2027,
    },
    employeeRateBasisPoints: 43,
    employerRateBasisPoints: 43,
    wageCapCents: 192_300_00,
  },
};
