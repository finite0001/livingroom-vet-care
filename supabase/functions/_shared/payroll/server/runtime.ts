// Deno wiring shared by the payroll functions. Reads secrets and flags, and
// makes the database connections. No logic: that is in the handlers.
//
// Secrets (names only; values live in the function secrets, never in code):
//   PAYROLL_INHOUSE_ENABLED         "true" allows any payroll function to run
//   PAYROLL_<FUNCTION>_ENABLED      "true" allows that one function
//   PAYROLL_FIELD_KEYS              {"<key id>":"<base64, 32 bytes>"}
//   PAYROLL_FIELD_ACTIVE_KEY_ID     which of those encrypts new values
//   PAYROLL_FINGERPRINT_KEY         base64, 32 bytes, different from every key above
//   PAYROLL_FUNDING_ACCOUNT         {"routingNumber","accountNumber","accountType"}: the clinic's own account
//   PAYROLL_AUDIT_ANCHOR_EMAIL      the address the daily audit summary goes to (anchor-mail.ts lists the mail settings it shares)
//   APP_URL, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY,
//   SUPABASE_SECRET_KEYS (already in use)

import { createClient } from "npm:@supabase/supabase-js@2.110.3";
import type { FieldKeyring } from "./crypto.ts";
import { parseKeyring } from "./crypto.ts";
import type { AnchorMail } from "./anchor-mail.ts";
import { anchorMail } from "./anchor-mail.ts";
import { createGateway } from "./db.ts";
import type { PayrollCaller, PayrollDependencies } from "./http.ts";
import type { FundingAccount } from "./files.ts";
import { parseFundingAccount } from "./files.ts";
import { sessionLevel } from "./session.ts";
import type { PayrollGateway } from "./db.ts";
import { authenticateWorker } from "../../worker-auth.ts";

function staffOrigin(value: string | undefined): string | null {
  try {
    const url = new URL(value ?? "");
    const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    return url.origin === value && (url.protocol === "https:" || local) ? url.origin : null;
  } catch {
    return null;
  }
}

function client(token?: string) {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get(token ? "SUPABASE_ANON_KEY" : "SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(token ? { global: { headers: { Authorization: `Bearer ${token}` } } } : {}),
  });
}

async function authenticate(token: string): Promise<PayrollCaller | null> {
  const service = client();
  const { data, error } = await service.auth.getUser(token);
  if (error || !data.user) return null;
  const aal = sessionLevel(token, data.user.id);
  return { actorId: data.user.id, aal, gateway: createGateway(service, client(token), aal) };
}

export function payrollRuntime(flag: "SENSITIVE" | "CALCULATE" | "FILES" | "ACCOUNTING" | "AUDIT_ANCHOR" | "LAW" | "DUE" | "APPROVALS"): PayrollDependencies {
  return {
    enabled: Deno.env.get("PAYROLL_INHOUSE_ENABLED") === "true" && Deno.env.get(`PAYROLL_${flag}_ENABLED`) === "true",
    origin: staffOrigin(Deno.env.get("APP_URL")),
    authenticate,
    now: () => new Date(),
    log: (event) => console.log(JSON.stringify(event)),
  };
}

/** The clinic's own scheduled job, by the same credential check as the other workers. It has no person and no sign-in level. */
export function payrollWorker(request: Request): PayrollGateway | null {
  const key = authenticateWorker(request, { SUPABASE_SECRET_KEYS: Deno.env.get("SUPABASE_SECRET_KEYS"), SUPABASE_SERVICE_ROLE_KEY: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") });
  return key ? createGateway(client(), client(), null) : null;
}

export const payrollKeyring = (): FieldKeyring =>
  parseKeyring({ keys: Deno.env.get("PAYROLL_FIELD_KEYS"), activeKeyId: Deno.env.get("PAYROLL_FIELD_ACTIVE_KEY_ID"), fingerprintKey: Deno.env.get("PAYROLL_FINGERPRINT_KEY") });

const MAIL_SETTINGS = ["APP_ENV", "OUTBOUND_DELIVERY_MODE", "OUTBOUND_TEST_EMAILS", "RESEND_API_KEY", "RESEND_FROM", "RESEND_REPLY_TO", "AGENTMAIL_INBOX_ADDRESS", "PAYROLL_AUDIT_ANCHOR_EMAIL"];
export const payrollAnchorMail = (): AnchorMail => anchorMail(Object.fromEntries(MAIL_SETTINGS.map((name) => [name, Deno.env.get(name)])));

export const payrollFundingAccount = (): FundingAccount | null => parseFundingAccount(Deno.env.get("PAYROLL_FUNDING_ACCOUNT"));
