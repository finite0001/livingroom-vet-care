// Federal tables for paydays in 2027.
// Income tax: IRS Publication 15-T (2027), "Percentage Method Tables for
// Automated Payroll Systems" and Worksheet 1A, checked against the PDF.
// Social Security, Medicare, FUTA: IRS Publication 15 (2027) and SSA.

import type { BracketRow, FederalTables } from "./types.ts";

const P15T = {
  name: "IRS Publication 15-T (2027)",
  url: "https://www.irs.gov/pub/irs-pdf/p15t.pdf",
  year: 2027,
};
const P15 = {
  name: "IRS Publication 15 (2027)",
  url: "https://www.irs.gov/pub/irs-pdf/p15.pdf",
  year: 2027,
};

/** [at least $, tentative amount in cents, rate %] */
function rows(list: [number, number, number][]): BracketRow[] {
  return list.map(([atLeastDollars, baseCents, percent]) => ({
    atLeastCents: atLeastDollars * 100,
    baseCents,
    rateBasisPoints: percent * 100,
  }));
}

export const FEDERAL_2027: FederalTables = {
  version: "US-2027.1",
  year: 2027,
  effectiveFrom: "2027-01-01",
  effectiveTo: "2027-12-31",
  // Publication 15-T Table 3. There is no "once a year" row.
  payPeriodsPerYear: [2, 4, 12, 24, 26, 52, 260],
  incomeTax: {
    source: P15T,
    standard: {
      MARRIED_JOINT: rows([
        [0, 0, 0],
        [20_300, 0, 10],
        [45_900, 2_560_00, 12],
        [124_350, 11_974_00, 22],
        [238_550, 37_098_00, 24],
        [436_950, 84_714_00, 32],
        [549_400, 120_698_00, 35],
        [813_950, 213_290_50, 37],
      ]),
      SINGLE_OR_MFS: rows([
        [0, 0, 0],
        [8_000, 0, 10],
        [20_800, 1_280_00, 12],
        [60_025, 5_987_00, 22],
        [117_125, 18_549_00, 24],
        [216_325, 42_357_00, 32],
        [272_550, 60_349_00, 35],
        [669_375, 199_237_75, 37],
      ]),
      HEAD_OF_HOUSEHOLD: rows([
        [0, 0, 0],
        [16_325, 0, 10],
        [34_575, 1_825_00, 12],
        [85_975, 7_993_00, 22],
        [125_425, 16_672_00, 24],
        [224_625, 40_480_00, 32],
        [280_875, 58_480_00, 35],
        [677_675, 197_360_00, 37],
      ]),
    },
    step2Checkbox: {
      MARRIED_JOINT: rows([
        [0, 0, 0],
        [16_600, 0, 10],
        [29_400, 1_280_00, 12],
        [68_625, 5_987_00, 22],
        [125_725, 18_549_00, 24],
        [224_925, 42_357_00, 32],
        [281_150, 60_349_00, 35],
        [413_425, 106_645_25, 37],
      ]),
      SINGLE_OR_MFS: rows([
        [0, 0, 0],
        [8_300, 0, 10],
        [14_700, 640_00, 12],
        [34_313, 2_993_50, 22],
        [62_863, 9_274_50, 24],
        [112_463, 21_178_50, 32],
        [140_575, 30_174_50, 35],
        [338_988, 99_618_88, 37],
      ]),
      HEAD_OF_HOUSEHOLD: rows([
        [0, 0, 0],
        [12_463, 0, 10],
        [21_588, 912_50, 12],
        [47_288, 3_996_50, 22],
        [67_013, 8_336_00, 24],
        [116_613, 20_240_00, 32],
        [144_738, 29_240_00, 35],
        [343_138, 98_680_00, 37],
      ]),
    },
    line1gMarriedJointCents: 12_900_00,
    line1gOtherCents: 8_600_00,
    legacyAllowanceCents: 4_300_00,
  },
  socialSecurity: {
    source: { name: "SSA contribution and benefit base", url: "https://www.ssa.gov/oact/cola/cbb.html", year: 2027 },
    rateBasisPoints: 620,
    wageBaseCents: 192_300_00,
  },
  medicare: {
    source: P15,
    rateBasisPoints: 145,
    additionalRateBasisPoints: 90,
    additionalThresholdCents: 200_000_00,
  },
  supplemental: {
    source: { ...P15, name: "IRS Publication 15 (2027), section 7, Supplemental Wages" },
    flatRateBasisPoints: 2200,
    overThresholdRateBasisPoints: 3700,
    yearlyThresholdCents: 1_000_000_00,
  },
  exemptW4: {
    source: { ...P15, name: "IRS Publication 15 (2027), section 9 and Calendar" },
    renewByMonthDay: "02-15",
  },
  retirementDeferrals: {
    source: { ...P15, name: "IRS Publication 15 (2027), section 15 table, Retirement and pension plans" },
    stillTaxedFor: ["SS_EE", "SS_ER", "MED_EE", "MED_ER", "ADDL_MED", "FUTA"],
  },
  futa: {
    source: P15,
    grossRateBasisPoints: 600,
    stateCreditBasisPoints: 540,
    wageBaseCents: 7_000_00,
    note:
      "Uses 6.0% less the full 5.4% state credit. This assumes state unemployment premiums are paid in full and on time, " +
      "and that Colorado has no credit reduction. The 2027 credit reduction list is not final until November 2027.",
  },
};
