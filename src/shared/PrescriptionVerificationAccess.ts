import { practice } from "../config/practice.ts";
import type { Verification } from "../../supabase/functions/prescription-verification/contract.ts";

interface Environment {
  location: Pick<Location, "origin" | "pathname" | "search" | "hash">;
  history: Pick<History, "replaceState">;
  document: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
  addEventListener(event: "pagehide" | "hashchange", listener: () => void): void;
  removeEventListener(event: "pagehide" | "hashchange", listener: () => void): void;
}
interface Transport {
  baseUrl: string;
  publishableKey?: string;
  fetcher?: typeof fetch;
}

type Snapshot = "entry" | "checking" | "unavailable" | "closed" | Verification;
export interface PrescriptionVerificationAccess {
  subscribe(listener: () => void): () => void;
  getSnapshot(): Snapshot;
  verify(code: string): Promise<void>;
  retire(): void;
}

function permittedOrigins(origin: string, baseUrl: string) {
  if (baseUrl === "https://mgadheotkdnrsatfivjy.supabase.co") return origin === `https://${practice.domain}`;
  // The staging function enforces the exact configured HTTPS preview origin.
  if (baseUrl === "https://kothoqicubowyhwfsrte.supabase.co") return origin.startsWith("https://");
  const local = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/;
  return local.test(origin) && local.test(baseUrl);
}

/** Keep even damaged scans out of the site router. Only an explicit code submission starts a check. */
export function bootstrapPrescriptionVerification(
  env: Environment, options: Transport,
): PrescriptionVerificationAccess | null {
  const { location } = env;
  if (!/^\/rx(?:$|\/|%)/i.test(location.pathname) && !/^#rx1\./i.test(location.hash)) return null;
  let seal = location.pathname === "/rx" && !location.search && /^#rx1\.[a-f0-9]{48}$/.test(location.hash)
    && permittedOrigins(location.origin, options.baseUrl) ? location.hash.slice(1) : "";
  function strip() {
    try { env.history.replaceState(null, "", "/rx"); }
    catch { seal = ""; }
  }
  strip();
  const listeners = new Set<() => void>();
  let state: Snapshot = seal ? "entry" : "unavailable";
  let pending: AbortController | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function publish(next: Snapshot) {
    state = next;
    for (const listener of listeners) listener();
  }
  function close(reason: "closed" | "unavailable") {
    seal = "";
    clearTimeout(expiry);
    pending?.abort();
    pending = undefined;
    env.removeEventListener("pagehide", retire);
    env.document.removeEventListener("visibilitychange", visibility);
    publish(reason);
  }
  function retire() { close("closed"); }
  function visibility() { if (env.document.hidden) retire(); }
  // Keep stripping new fragments, even after a check has finished.
  env.addEventListener("hashchange", () => { strip(); retire(); });
  if (seal) {
    env.addEventListener("pagehide", retire);
    env.document.addEventListener("visibilitychange", visibility);
    expiry = setTimeout(retire, 5 * 60_000);
  }

  async function verify(code: string) {
    if (state !== "entry" || !seal || env.document.hidden || !/^\d{10}$/.test(code)) return;
    const controller = new AbortController();
    pending = controller;
    publish("checking");
    clearTimeout(expiry);
    expiry = setTimeout(() => close("unavailable"), 15_000);
    try {
      const { readVerificationJson, verificationSchema } =
        await import("../../supabase/functions/prescription-verification/contract.ts");
      if (controller.signal.aborted) return;
      const response = await (options.fetcher ?? fetch)(`${options.baseUrl}/functions/v1/prescription-verification`, {
        method: "POST", cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        headers: {
          "Content-Type": "application/json", "x-prescription-seal": seal,
          ...(options.publishableKey ? { apikey: options.publishableKey } : {}),
        },
        body: JSON.stringify({ action: "verify", code }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!response.ok || response.redirected) throw new Error();
      const record = verificationSchema.parse(await readVerificationJson(response, 65536));
      if (controller.signal.aborted) return;
      if (env.document.hidden) return retire();
      clearTimeout(expiry);
      expiry = setTimeout(retire, 2 * 60_000);
      publish(record);
    } catch {
      if (!controller.signal.aborted) close("unavailable");
    } finally {
      seal = "";
      pending = undefined;
    }
  }

  return Object.freeze({
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => state,
    verify,
    retire,
  });
}
