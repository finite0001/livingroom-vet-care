// Synthetic records for the server's own due list, so tests show what it would answer.
import type { DueFacts } from "../../supabase/functions/_shared/payroll/server/due.ts";

interface Over {
  payday?: string;
  returnPeriodEnd?: string;
  cents?: number;
  deposit?: number;
  credit?: number;
}
export function dueFacts({ payday = "2027-02-05", returnPeriodEnd = "2027-03-31", cents = 10000, deposit, credit }: Over = {}): DueFacts {
  const month = payday.slice(0, 7);
  return {
    liabilities: [{ runId: "r1", agency: "IRS_941", payday, returnPeriodEnd, cents, liability: { runId: "r1", payday, agency: "IRS_941", returnPeriodEnd, lines: [{ code: "FIT", cents }], cents } }],
    ledger: {
      deposits: deposit
        ? [{ id: "d1", agency: "IRS_941", periodStart: `${month}-01`, periodEnd: `${month}-30`, amountCents: deposit, paidOn: `${month}-10`, confirmation: "Synthetic" }]
        : [],
      filings: [],
      credits: credit ? [{ agency: "IRS_941", returnPeriodEnd, creditCents: credit, usedCents: 0, needsAmendedReturn: false }] : [],
    },
    employer: { federalDepositSchedule: "MONTHLY", coloradoWithholdingFrequency: "QUARTERLY", denverOptEnabled: false, denverOptFrequency: null },
    contractors: [],
    stubs: [],
  } as unknown as DueFacts;
}
