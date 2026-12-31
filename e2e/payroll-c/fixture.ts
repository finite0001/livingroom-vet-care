import { expect, type Page, test } from "@playwright/test";
import { buildDue } from "../../supabase/functions/_shared/payroll/server/due.ts";
import { dueFacts } from "./due-facts.ts";
import { lawReply } from "./law.ts";
import { syntheticToken } from "../fixtures/payroll-session.ts";

const backend = "http://127.0.0.1:54321";
export const actor = "11111111-1111-4111-8111-111111111111";
export const staff = "22222222-2222-4222-8222-222222222222";
export const runId = "44444444-4444-4444-8444-444444444444";
export const widths = [390, 768, 1024, 1440];

export const stubContent = {
  stubId: "p1", runId, staffId: staff, payday: "2027-02-05", periodStart: "2027-01-18", periodEnd: "2027-01-31",
  earnings: [{ kind: "REGULAR", hours: 80, cents: 200000 }], grossCents: 200000, deductions: [],
  employeeTaxes: [{ code: "FIT", taxableWagesCents: 200000, cents: 20000 }], employerTaxes: [], reimbursementCents: 0, netCents: 180000,
  tablesVersion: "synthetic", warnings: [],
};
const liability = {
  id: "l1", run_id: runId, agency: "IRS_941", payday: "2027-02-05", cents: 20000, superseded: false, run_kind: "REGULAR", paid_outside: false,
  content: { runId, payday: "2027-02-05", agency: "IRS_941", returnPeriodEnd: "2027-03-31", lines: [{ code: "FIT", cents: 20000 }], cents: 20000 },
};
const confirmed = (value: unknown) => ({ value, source: "Synthetic", confirmedOn: "2027-01-02" });
const rate = (component: string) => ({ component, effective_from: "2027-01-01", effective_to: "2027-12-31", rate_per_million: 1000, saved_at: "2027-01-01T00:00:00Z" });

export const figures = {
  kind: "FILING_FIGURES",
  title: "Synthetic return",
  lines: [["Line 2: Wages and other pay", "$2,000.00"]],
  tables: [{ title: "Employees", headers: ["Name"], rows: [["Synthetic Casey"]] }],
  checks: [{ ok: true, message: "Synthetic check" }],
  notes: [],
};
const due = (today: string, over: Parameters<typeof dueFacts>[0]) => (body: Record<string, unknown>) =>
  body.kind === "FILING_FIGURES" ? figures : body.kind === "YEAR_CHECKS" ? { kind: "YEAR_CHECKS", checks: figures.checks } : buildDue(dueFacts(over), today);

export const answers: Record<string, unknown> = {
  payroll_read: { can_pay: true },
  "payroll-due": null,
  payroll_liabilities_read: [liability],
  payroll_ledger_read: { year: 2027, deposits: [], filings: [] },
  payroll_employer_read: {
    needs_setup: [],
    settings: { federal_deposit_schedule: "MONTHLY", famli_employer_share_paid: false, co_withholding_frequency: "QUARTERLY", denver_opt_enabled: false, denver_opt_frequency: null },
    co_sui_rates: ["BASE", "SUPPORT", "SOLVENCY"].map(rate),
  },
  payroll_contractors_read: [],
  payroll_payment_setup_read: {
    limits: null,
    agencies: [{
      agency: "IRS_941", method: "AGENCY_SITE", ach: null,
      site: {
        siteName: confirmed("Synthetic tax site"), siteUrl: confirmed("https://example.test/pay"), taxTypeLabel: confirmed("Synthetic tax"),
        periodLabelStyle: confirmed("QUARTER"), steps: confirmed(["Sign in to {site}.", "Choose {taxType} for {period}.", "Enter {amount} and submit."]),
      },
    }],
  },
  payroll_stubs_read: [{ id: "p1", run_id: runId, staff_id: staff, payday: "2027-02-05", superseded: false, run_kind: "REGULAR", correction_role: null, content: stubContent }],
  payroll_staff_info_read: [{ staff_id: staff, name: "Synthetic Casey", staff_group: "ALL", workers_comp_class: null, retirement_plan_type: null }],
  payroll_special_read: [],
  payroll_sensitive_read: [{ staff_id: staff, field: "SSN", last_four: "0000", erased: false }],
  payroll_payments_read: { files: [] },
  payroll_approval_read: {
    run: { id: runId, kind: "REGULAR", version: 1, frozen_by_name: "Synthetic Avery", content: { payday: "2027-02-05" } },
    approval: { approved_at: "2027-02-03T12:00:00Z", approved_by_name: "Synthetic Riley" },
  },
  payroll_audit_read: { rows: [], next_before: null },
  payroll_accounting_postings_read: [],
  payroll_audit_verify: { ok: true, first_bad_seq: null, rows: 12 },
  payroll_auditor_read: { grants: [], reads: [] },
};

export interface Sent {
  name: string;
  body: Record<string, unknown>;
}
interface Options {
  /** Answers that differ from the usual ones, by function name. */
  answers?: Record<string, unknown>;
  /** Refusals, by function name. */
  refusals?: Record<string, { status: number; json: Record<string, unknown> }>;
  today?: string;
  aal?: "aal1" | "aal2";
}

/** Synthetic pay manager and an in-memory backend. Nothing leaves this browser. */
export async function open(page: Page, screen: string, options: Options = {}) {
  await page.clock.setFixedTime(new Date(options.today ?? "2027-03-01T17:00:00Z"));
  const now = "2027-01-01T00:00:00+00:00";
  const exp = 4_102_444_800;
  const user = { id: actor, aud: "authenticated", role: "authenticated", email: "synthetic@example.test", app_metadata: {}, user_metadata: {}, created_at: now };
  const aal = options.aal ?? "aal2";
  const claims = { sub: actor, exp, role: "authenticated", aud: "authenticated" };
  const session = {
    access_token: syntheticToken(claims, aal),
    refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user,
  };
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  const sent: Sent[] = [];
  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === app ? route.continue() : route.abort()));
  await page.route(`${backend}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/auth/v1/token") return route.fulfill({ json: session });
    if (path === "/rest/v1/profiles")
      return route.fulfill({ json: [{ id: actor, first_name: "Synthetic", last_name: "Avery", full_name: "Synthetic Avery", role: "ADMIN", is_active: true }] });
    if (path === "/rest/v1/user_roles") return route.fulfill({ json: [{ role: "ADMIN" }] });
    const name = path.split("/").pop()!;
    const body = (route.request().method() === "POST" ? route.request().postDataJSON() : null) ?? {};
    if (path.startsWith("/rest/v1/rpc/") || path.startsWith("/functions/v1/")) sent.push({ name, body });
    const refusal = options.refusals?.[name];
    if (refusal) return route.fulfill(refusal);
    if (name === "payroll-law" && !(options.answers && name in options.answers)) {
      const reply = await lawReply(body);
      return route.fulfill({ status: reply.status, json: reply.json });
    }
    const given = options.answers?.[name] ?? (name === "payroll-due" ? due((options.today ?? "2027-03-01").slice(0, 10), { cents: 20000 }) : undefined);
    if (typeof given === "function") return route.fulfill({ json: given(body) });
    if (options.answers && name in options.answers) return route.fulfill({ json: options.answers[name] });
    if (name === "payroll_ledger_command" || name === "payroll_auditor_command") return route.fulfill({ json: { id: body.p_id, action: body.p_action } });
    if (name === "payroll_accounting_posted") return route.fulfill({ json: { id: body.p_id, action: "posted" } });
    // Records belong to one year, as in the database.
    if (name === "payroll_liabilities_read" && body.p_year !== 2027) return route.fulfill({ json: [] });
    if (name in answers) return route.fulfill({ json: answers[name] });
    return route.fulfill({ json: [] });
  });
  await page.goto(`/e2e/payroll-c/index.html?page=${screen}`);
  return sent;
}

/** No sideways scrolling of the page, and a picture of it, at each width. */
export async function checkWidths(page: Page, label: string) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${label} at ${width}px`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`${label}-${width}.png`), fullPage: true });
  }
}
