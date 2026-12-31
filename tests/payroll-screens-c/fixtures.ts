// Synthetic data only.
import type { Deposit, LiabilityRow, StubRow } from "../../src/hub/features/payroll/due/reads.ts";


export const liability = (payday = "2027-02-05", cents = 10000): LiabilityRow => ({
  id: `l-${payday}`,
  run_id: `r-${payday}`,
  agency: "IRS_941",
  payday,
  cents,
  superseded: false,
  paid_outside: false,
  content: { runId: `r-${payday}`, payday, agency: "IRS_941", returnPeriodEnd: "2027-03-31", lines: [{ code: "FIT", cents }], cents },
});

export const deposit = (over: Partial<Deposit> = {}): Deposit => ({
  id: "d1",
  agency: "IRS_941",
  period_start: "2027-02-01",
  period_end: "2027-02-28",
  amount_cents: 10000,
  due_on: "2027-03-15",
  paid_on: "2027-03-01",
  lines: null,
  method: "AGENCY_SITE",
  confirmation: "Synthetic-1",
  reverses_id: null,
  reason: null,
  recorded_by: "Synthetic Manager",
  recorded_at: "2027-03-01T12:00:00Z",
  reversed: false,
  ...over,
});

export const stub = (net = 8000, staff = "s1", runKind = "REGULAR"): StubRow => ({
  id: `p-${staff}`,
  run_id: "r1",
  staff_id: staff,
  payday: "2027-02-05",
  superseded: false,
  run_kind: runKind,
  correction_role: null,
  content: {
    stubId: `p-${staff}`,
    runId: "r1",
    staffId: staff,
    payday: "2027-02-05",
    periodStart: "2027-01-18",
    periodEnd: "2027-01-31",
    earnings: [{ kind: "REGULAR", hours: 80, cents: 10000 }],
    grossCents: 10000,
    deductions: [],
    employeeTaxes: [{ code: "FIT", taxableWagesCents: 10000, cents: 10000 - net }],
    employerTaxes: [],
    reimbursementCents: 0,
    netCents: net,
    tablesVersion: "synthetic",
    warnings: [],
  },
});
