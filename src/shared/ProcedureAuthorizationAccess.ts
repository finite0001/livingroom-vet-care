import type { PublicRequest, PublicReceipt } from "../../supabase/functions/procedure-authorization/contract.ts";

interface Environment {
  location: { pathname: string; search: string; hash: string };
  history: { replaceState(data: unknown, unused: string, url: string): void };
  addEventListener(type: "pagehide" | "hashchange", callback: () => void): void;
  removeEventListener(type: "pagehide" | "hashchange", callback: () => void): void;
}
export interface ProcedureAuthorizationAccess {
  readonly requestId: string;
  available(): boolean;
  retire(): void;
}
interface Secret {
  token: string;
  active: Set<AbortController>;
}
const secrets = new WeakMap<ProcedureAuthorizationAccess, Secret>();

/** Strip private fragments synchronously, before the auth client, analytics or router load. */
export function bootstrapProcedureAuthorizationAccess(env: Environment): ProcedureAuthorizationAccess | null {
  const path = env.location.pathname;
  if (path !== "/authorize" && !path.startsWith("/authorize/")) return null;
  const route = /^\/authorize\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(path);
  const fragment = env.location.hash.slice(1);
  const valid = route && !env.location.search && /^pa1\.[a-zA-Z0-9_-]{1,40}\.[a-zA-Z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(fragment);
  const secret: Secret = { token: valid ? fragment : "", active: new Set() };
  function strip() {
    try { env.history.replaceState(null, "", route ? path : "/authorize"); }
    catch { secret.token = ""; }
  }
  function retire() {
    secret.token = "";
    for (const controller of secret.active) controller.abort();
    secret.active.clear();
    if (env.location.hash || env.location.search) strip();
    env.removeEventListener("pagehide", retire);
    env.removeEventListener("hashchange", retire);
  }
  strip();
  const access = Object.freeze({ requestId: route?.[1] ?? "", available: () => Boolean(secret.token), retire });
  secrets.set(access, secret);
  env.addEventListener("pagehide", retire);
  env.addEventListener("hashchange", retire);
  return access;
}

interface Transport {
  baseUrl: string;
  publishableKey?: string;
  fetcher?: typeof fetch;
}

export async function sendProcedureAuthorization(
  access: ProcedureAuthorizationAccess, request: PublicRequest, options: Transport,
): Promise<PublicReceipt | null> {
  const secret = secrets.get(access);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const { publicRequestSchema, publicReceiptSchema, readLimitedAuthorizationJson } =
      await import("../../supabase/functions/procedure-authorization/contract.ts");
    const body = publicRequestSchema.parse(request);
    const url = new URL(options.baseUrl);
    if (url.origin !== options.baseUrl || (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) ||
        !secret?.token || body.request_id !== access.requestId) throw new Error();
    secret.active.add(controller);
    const response = await (options.fetcher ?? fetch)(`${url.origin}/functions/v1/procedure-authorization`, {
      method: "POST", credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      headers: {
        "Content-Type": "application/json", "X-Procedure-Capability": secret.token,
        ...(options.publishableKey ? { apikey: options.publishableKey } : {}),
      },
      body: JSON.stringify(body), signal: controller.signal,
    });
    if (!response.ok || response.redirected) throw new Error();
    const result = await readLimitedAuthorizationJson(response, 262144);
    if (!access.available() || controller.signal.aborted) throw new Error();
    if (body.action === "wrong_recipient") {
      if ((result as { closed?: boolean })?.closed !== true) throw new Error();
      return null;
    }
    const receipt = publicReceiptSchema.parse(result);
    if (receipt.id !== body.request_id || receipt.relationship !== body.relationship ||
        receipt.recipient_name.toLowerCase() !== body.name.toLowerCase() ||
        (body.action !== "open" && receipt.scope_hash !== body.scope_hash) ||
        (body.action === "withdraw" && receipt.status !== "withdrawn") ||
        (body.action === "decide" && (receipt.decision?.signer_name !== body.signature ||
          JSON.stringify(receipt.decision.choices) !== JSON.stringify(body.choices)))) throw new Error();
    return receipt;
  } catch {
    throw new Error("The practice could not confirm this request.");
  } finally {
    clearTimeout(timeout);
    secret?.active.delete(controller);
  }
}
