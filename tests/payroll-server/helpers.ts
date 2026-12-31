// Synthetic test data only. Every name, id, Social Security number, routing
// number, account number and key here is made up. Nothing uses the network.
import type { EmployerTaxSettings, Paystub, YearToDate } from "../../supabase/functions/_shared/payroll/contract.ts";
import { LAW_REGISTER } from "../../supabase/functions/_shared/payroll/lawwatch/register.ts";
import { lawVersionFor } from "../../supabase/functions/_shared/payroll/lawwatch/tables.ts";
import { createGateway } from "../../supabase/functions/_shared/payroll/server/db.ts";
import type { RpcClient } from "../../supabase/functions/_shared/payroll/server/db.ts";
import type { FieldKeyring } from "../../supabase/functions/_shared/payroll/server/crypto.ts";
import { bankFingerprint, encrypt } from "../../supabase/functions/_shared/payroll/server/crypto.ts";
import type { PayrollLogEvent } from "../../supabase/functions/_shared/payroll/server/http.ts";
import type { FilesDependencies } from "../../supabase/functions/_shared/payroll/server/files.ts";
import type { AccountingDependencies } from "../../supabase/functions/_shared/payroll/server/accounting.ts";
import type { AuditAnchorDependencies } from "../../supabase/functions/_shared/payroll/server/audit-anchor.ts";

export const ORIGIN = "https://staff.example.test";
export const MANAGER = "00000000-0000-4000-8000-000000000001";
export const STAFF_A = "00000000-0000-4000-8000-00000000000a";
export const STAFF_B = "00000000-0000-4000-8000-00000000000b";
export const RUN = "00000000-0000-4000-8000-0000000000f1";
export const CONTRACTOR = "00000000-0000-4000-8000-00000000000c";
export const ACCOUNT_ID_C = "00000000-0000-4000-8000-0000000000cc";
export const REQUEST = "00000000-0000-4000-8000-0000000000e1";
export const SSN_A = "123456789";
export const SSN_B = "234567891";
export const ROUTING = "900000003";
export const ACCOUNT_A = "9990000001";
export const ACCOUNT_B = "9990000002";
export const ACCOUNT_C = "9990000003";
export const ACCOUNT_ID_A = "00000000-0000-4000-8000-0000000000aa";
export const ACCOUNT_ID_B = "00000000-0000-4000-8000-0000000000bb";
export const FUNDING = "9990000077";
/** Nothing in an error or a log may contain any of these, with or without dashes. */
export const SECRETS = [SSN_A, "123-45-6789", SSN_B, "234-56-7891", ROUTING, ACCOUNT_A, ACCOUNT_B, ACCOUNT_C, FUNDING];

/** 32 different bytes, the same each time. Not a real key. */
export const testKey = (seed: number) => Uint8Array.from({ length: 32 }, (_, i) => (seed * 31 + i * 7) & 255);
export const RING: FieldKeyring = { activeKeyId: "k1", keys: { k1: testKey(1) }, fingerprintKey: testKey(9) };
export const NOW = new Date("2027-05-12T16:00:00Z"); // Wednesday morning in Denver
export const PAYDAY = "2027-05-14";

/** Stands in for the server credential; the real check is worker-auth.ts. */
export const WORKER_KEY = "synthetic-worker-credential";

export type Role = "ANONYMOUS" | "STAFF" | "TIME_MANAGER" | "PAY_MANAGER" | "ADMIN" | "AUDITOR";
export const NOT_PAY_MANAGERS: Role[] = ["STAFF", "TIME_MANAGER", "ADMIN", "AUDITOR"];
export type Rpc = (args: Record<string, unknown>) => unknown;

export const dbError = (code: string, message: string, hint?: string) => Object.assign(new Error(message), { code, ...(hint ? { hint } : {}) });

/** A pretend database: named RPCs, a record of every call, and errors in the client's { data, error } form. */
export class FakeDb implements RpcClient {
  calls: { name: string; args: Record<string, unknown> }[] = [];
  handlers: Record<string, Rpc>;
  constructor(handlers: Record<string, Rpc>) {
    this.handlers = handlers;
  }
  rpc(name: string, args: Record<string, unknown>) {
    this.calls.push({ name, args });
    try {
      if (!this.handlers[name]) throw dbError("PGRST202", `Could not find the function public.${name}`);
      return Promise.resolve({ data: structuredClone(this.handlers[name](args)), error: null });
    } catch (error) {
      return Promise.resolve({ data: null, error });
    }
  }
  count(name: string) {
    return this.calls.filter((c) => c.name === name).length;
  }
}

export interface Setup {
  role?: Role;
  aal?: string | null;
  enabled?: boolean;
  now?: Date;
  keyring?: () => FieldKeyring;
  handlers?: Record<string, Rpc>;
  mail?: AuditAnchorDependencies["mail"];
}

export function world(options: Setup = {}) {
  const role = options.role ?? "PAY_MANAGER";
  const db = new FakeDb({
    payroll_read: () => {
      if (role === "AUDITOR") throw dbError("42501", "Active staff access required");
      return { me: MANAGER, can_pay: role === "PAY_MANAGER", can_close: role === "TIME_MANAGER", can_submit: false };
    },
    payroll_law_read: (a) => lawFacts({ year: a.p_year }),
    ...options.handlers,
  });
  const logs: PayrollLogEvent[] = [];
  const deps: FilesDependencies & AccountingDependencies & AuditAnchorDependencies = {
    enabled: options.enabled ?? true,
    origin: ORIGIN,
    authenticate: () => Promise.resolve(role === "ANONYMOUS" ? null : { actorId: MANAGER, aal: options.aal === undefined ? "aal2" : options.aal, gateway: createGateway(db, db, options.aal === undefined ? "aal2" : options.aal) }),
    now: () => options.now ?? NOW,
    log: (event) => logs.push(event),
    keyring: options.keyring ?? (() => RING),
    fundingAccount: () => ({ routingNumber: ROUTING, accountNumber: FUNDING, accountType: "CHECKING" }),
    worker: (request) => (request.headers.get("apikey") === WORKER_KEY ? createGateway(db, db, null) : null),
    mail: options.mail ?? null,
    qboPoster: null,
    qboPostingEnabled: false,
  };
  return { db, logs, deps };
}

export function post(body: unknown, init: { origin?: string; token?: string | null; method?: string } = {}): Request {
  const headers: Record<string, string> = { origin: init.origin ?? ORIGIN, "content-type": "application/json" };
  if (init.token !== null) headers.authorization = `Bearer ${init.token ?? "synthetic-token"}`;
  const method = init.method ?? "POST";
  return new Request("https://functions.example.test/x", { method, headers, body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined });
}

export interface Answer {
  status: number;
  text: string;
  // deno-lint-ignore no-explicit-any
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}
export async function send(handler: (r: Request) => Promise<Response>, request: Request): Promise<Answer> {
  const response = await handler(request);
  const text = await response.text();
  return { status: response.status, text, json: text ? JSON.parse(text) : null };
}
export const codesOf = (answer: Answer): string[] => (answer.json.problems ?? []).map((p: { code: string }) => p.code);

// ---------- Records ----------

const rate = (ratePerMillion: number) => ({ ratePerMillion, effectiveFrom: "2027-01-01" });
export const EMPLOYER: EmployerTaxSettings = {
  payPeriodsPerYear: 26, coSuiRates: { base: rate(17000), support: rate(0), solvency: rate(0) }, famliEmployerSharePaid: false,
  federalDepositSchedule: "MONTHLY", coloradoWithholdingFrequency: "QUARTERLY", denverOptEnabled: false,
};
export const YTD: YearToDate = {
  grossCents: 0, socialSecurityWagesCents: 0, medicareWagesCents: 0, futaWagesCents: 0, coSuiWagesCents: 0, coFamliWagesCents: 0, supplementalWagesCents: 0, taxCents: {},
};
export const profile = (staffId: string) => ({
  staffId, dr0004: null, exemptFrom: [],
  w4: {
    version: "2020_OR_LATER", filingStatus: "SINGLE_OR_MFS", step2Checkbox: false, step3CreditsCents: 0, step4aOtherIncomeCents: 0, step4bDeductionsCents: 0, step4cExtraCents: 0,
    exempt: false, signedOn: "2027-01-04",
  },
});

export const line = (staffId: string, week: 1 | 2, over: Record<string, unknown> = {}) => ({
  staff_id: staffId, name: staffId === STAFF_A ? "Synthetic Person A" : "Synthetic Person B", week_start: week === 1 ? "2027-04-26" : "2027-05-03",
  week_from: week === 1 ? "2027-04-26" : "2027-05-03", week_until: week === 1 ? "2027-05-02" : "2027-05-09", employment_type: "HOURLY", basis: "HOURLY", amount_cents: 3000,
  regular_hours: 40, overtime_hours: 0, rest_premium_hours: 0, sick_hours: 0, pto_hours: 0, holiday_hours: 0, salary_days: 0, ...over,
});
/** The file row the database makes from a line. */
export const rowOf = (l: ReturnType<typeof line>, over: Record<string, unknown> = {}) => ({
  staff_id: l.staff_id, name: l.name, employment_type: l.employment_type, basis: l.basis, rate_cents: l.amount_cents, regular_hours: l.basis === "HOURLY" ? l.regular_hours : 0,
  overtime_hours: l.overtime_hours, sick_hours: 0, pto_hours: 0, holiday_hours: 0, bonus_cents: 0, adjustment_cents: 0, reimbursement_cents: 0, ...over,
});

/** Person A: 80 hours at $30 plus $25 back. Person B: a $91,000 salary. */
export function regularContent(over: Record<string, unknown> = {}) {
  const a = [line(STAFF_A, 1), line(STAFF_A, 2)];
  const b = [1, 2].map((w) => line(STAFF_B, w as 1 | 2, { employment_type: "SALARIED_EXEMPT", basis: "ANNUAL_SALARY", amount_cents: 9_100_000, regular_hours: 0, salary_days: 7 }));
  return {
    payday: PAYDAY, period: { id: REQUEST, starts_on: "2027-04-26", ends_on: "2027-05-09" }, lines: [...a, ...b], rows: [rowOf(a[0]), rowOf(a[1], { reimbursement_cents: 2500 })],
    bonuses: [], adjustments: [], reimbursements: [], estimated_gross_cents: 240_000 + 350_000, ...over,
  };
}

export const TABLES = lawVersionFor(2027);
export const BASIS = "a".repeat(64);
const signature = (n: number, over: Record<string, unknown> = {}) => ({ id: `00000000-0000-4000-8000-00000000005${n}`, year: 2027, signed_by: "Synthetic Same Name", signed_on: "2026-12-20", role: "CLINIC", tables_version: TABLES, ...over });
export const signatures = [signature(1), signature(2)];
export const review = (key: string, over: Record<string, unknown> = {}) => ({ id: REQUEST, key, year: 2027, result: "UNCHANGED", note: "", tables_version: TABLES, reviewed_by: "Synthetic Reviewer", reviewed_on: "2026-12-15", ...over });
export const lawFinding = (key: string, over: Record<string, unknown> = {}) => ({ id: RUN, key, year: 2027, kind: "TEXT_CHANGED", seen_on: "2027-05-01", excerpt: "Synthetic excerpt", ...over });
/** As payroll_law_read returns a year where every value was reviewed and two people signed. */
export const lawFacts = (over: Record<string, unknown> = {}) => ({
  year: 2027, signed_off: true, tables_version: TABLES, latest_tables_version: TABLES, can_sign: true, reviews: LAW_REGISTER.map((e) => review(e.key)), signoffs: signatures, voided_signoffs: [], findings: [], closed_findings: [],
  clinic: {
    co_sui_rates: Object.fromEntries(["base", "support", "solvency"].map((k) => [k, { rate_per_million: 17000, effective_from: "2027-01-01", effective_to: "2027-12-31" }])),
    exempt_w4s: [], federal_deposit_schedule: "MONTHLY", lookback_tax_cents: null, next_day_rule_tripped: false,
    famli_headcount: { year: 2027, employees: 4, recorded_on: "2027-01-10", recorded_by: null }, famli_employer_share_paid: false,
  },
  deposit_schedule_confirmed: { confirmed: true, schedule: "MONTHLY", confirmed_by: "Synthetic Manager", confirmed_at: "2027-01-05T17:00:00Z" }, years_with_approved_paystubs: [], ...over,
});

/** One person as payroll_calc_inputs returns them. */
export const calcStaff = (staffId: string, over: Record<string, unknown> = {}) => ({
  staffId, payday: PAYDAY, profile: { ...profile(staffId), w4SignedOn: "2027-01-04" }, yearToDate: YTD, reimbursementCents: 0,
  denverOpt: null, regularDeductions: [], lastRegularPay: null, incomeTaxWithheldFromRegularWages: false, ...over,
});

export function calcInputs(over: Record<string, unknown> = {}, content: Record<string, unknown> = regularContent()) {
  return {
    run: { id: RUN, kind: content.kind ?? "REGULAR", corrects_run_id: null, period_id: REQUEST, version: 1, content_hash: "synthetic", content }, law_year: { year: content.payday ? Number(String(content.payday).slice(0, 4)) : null, signed_off: true, tables_version: TABLES }, approved: true, written: false, basis: BASIS, order_problem: null, later_stubs: [], setup_checks: [], employer: EMPLOYER,
    denver_opt_frequency: null, staff: [calcStaff(STAFF_A, { reimbursementCents: 2500 }), calcStaff(STAFF_B)], ...over,
  };
}

/** Rows as payroll_sensitive_fetch returns them. */
export async function storedBank(staffId: string, account: string, over: { ring?: FieldKeyring; owner?: string; accountId?: string } = {}) {
  const make = async (field: "BANK_ROUTING" | "BANK_ACCOUNT", value: string, id: string) => {
    const accountId = over.accountId ?? (staffId === STAFF_A ? ACCOUNT_ID_A : ACCOUNT_ID_B);
    const e = await encrypt(over.ring ?? RING, { ownerId: over.owner ?? staffId, field, rowId: accountId }, value);
    return { id, staff_id: staffId, field, ciphertext: e.ciphertext, nonce: e.nonce, key_id: e.keyId, last_four: value.slice(-4), account_id: accountId, account_type: "CHECKING", holder: "CONSUMER", fingerprint: "f".repeat(64) };
  };
  return [await make("BANK_ROUTING", ROUTING, REQUEST), await make("BANK_ACCOUNT", account, RUN)];
}
export async function storedSsn(staffId: string, ssn: string) {
  const e = await encrypt(RING, { ownerId: staffId, field: "SSN", rowId: REQUEST }, ssn);
  return { id: REQUEST, staff_id: staffId, field: "SSN", ciphertext: e.ciphertext, nonce: e.nonce, key_id: e.keyId, last_four: ssn.slice(-4), account_id: null };
}
export const fingerprintOf = (account: string) => bankFingerprint(RING, ROUTING, account);

export type StoredStub = Paystub;
