import { authenticateWorker } from "../_shared/worker-auth.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  dispatchBatch,
  type OutboxEnvironment,
} from "../_shared/outbox-dispatch.ts";
import { SWITCHED_OFF_STATUS } from "../_shared/switched-off.ts";
import { SmsProviderConfigurationError } from "../_shared/cloudtalk-sms.ts";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const key = authenticateWorker(req, {
    SUPABASE_SECRET_KEYS: Deno.env.get("SUPABASE_SECRET_KEYS"),
    SUPABASE_SERVICE_ROLE_KEY: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  });
  if (!key) return json({ error: "Service authorization required" }, 401);
  try {
    const env: OutboxEnvironment = {};
    for (const name of [
      "APP_ENV",
      "DOCUMENT_LINK_ORIGIN",
      "DOCUMENT_LINK_ACTIVE_KEY_VERSION",
      "DOCUMENT_LINK_KEYS",
      "PROCEDURE_TEXT_DELIVERY_ENABLED",
      "ESTIMATE_DECISION_ORIGIN",
      "ESTIMATE_DECISION_ACTIVE_KEY_VERSION",
      "ESTIMATE_DECISION_KEYS",
      "ESTIMATE_DECISION_PUBLIC_ENABLED",
      "ESTIMATE_DECISION_ISSUANCE_ENABLED",
      "PROCEDURE_AUTHORIZATION_ORIGIN",
      "PROCEDURE_AUTHORIZATION_ACTIVE_KEY_VERSION",
      "PROCEDURE_AUTHORIZATION_KEYS",
      "PROCEDURE_AUTHORIZATION_PUBLIC_ENABLED",
      "PROCEDURE_AUTHORIZATION_ISSUANCE_ENABLED",
      "PAYMENT_DELIVERY_ENABLED",
      "PAYMENT_ACCESS_ORIGIN",
      "PAYMENT_ACCESS_ACTIVE_KEY_VERSION",
      "PAYMENT_ACCESS_KEYS",
      "PAYMENT_COLLECTION_ENABLED",
      "PAYMENT_STATUS_ENABLED",
      "DOCUMENT_LINK_PUBLIC_ENABLED",
      "OUTBOUND_DELIVERY_MODE",
      "OUTBOUND_TEST_EMAILS",
      "OUTBOUND_TEST_PHONES",
      "RESEND_API_KEY",
      "RESEND_FROM",
      "RESEND_REPLY_TO",
      "AGENTMAIL_INBOX_ADDRESS",
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_FROM_NUMBER",
      "SMS_PROVIDER",
      "CLOUDTALK_API_KEY_ID",
      "CLOUDTALK_API_KEY_SECRET",
      "CLOUDTALK_ALLOWED_NUMBERS",
      "CLOUDTALK_SMS_SENDER",
    ] as const)
      env[name] = Deno.env.get(name);
    const db = createClient(Deno.env.get("SUPABASE_URL")!, key);
    const summary = await dispatchBatch(db, env);
    return json(summary, summary.disabled ? SWITCHED_OFF_STATUS : 200);
  } catch (error) {
    // Nothing was claimed: an unknown SMS_PROVIDER stops the worker before any row is touched.
    if (error instanceof SmsProviderConfigurationError) {
      return json({ error: "SMS provider configuration unavailable", retry_safe: true }, 503);
    }
    return json(
      {
        error:
          "Dispatch persistence failed; inspect outbox state before retrying.",
        retry_safe: false,
      },
      500,
    );
  }
});
