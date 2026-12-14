import type { EstimatePublicationDependencies } from "../_shared/estimate-publication-http.ts";
import { issuedSealSchema, readVerificationJson, sealIssueSchema, sealTokenSchema,
  verificationRequestSchema, verificationSchema } from "./contract.ts";

interface Configuration { origin: string; issuance: boolean }
interface Dependencies extends EstimatePublicationDependencies {
  config: Configuration;
  limitStaff: () => Promise<boolean>;
  limitPublic: () => Promise<boolean>;
}

export function verificationConfig(read: (name: string) => string | undefined): Configuration {
  const origin = read("PRESCRIPTION_VERIFICATION_ORIGIN");
  const backend = read("SUPABASE_URL");
  if (!origin || !backend || read("PRESCRIPTION_VERIFICATION_PUBLIC_ENABLED") !== "true") throw new Error("Disabled");
  const url = new URL(origin);
  const production = backend === "https://mgadheotkdnrsatfivjy.supabase.co";
  const staging = backend === "https://kothoqicubowyhwfsrte.supabase.co";
  const clinic = "https://thelivingroom.vet";
  const loopback = ["localhost", "127.0.0.1"].includes(url.hostname);
  const ownedLocal = ["127.0.0.1", "localhost", "kong"].includes(new URL(backend).hostname);
  if (url.origin !== origin || !(
    (production && origin === clinic) ||
    (staging && origin !== clinic && url.protocol === "https:" && !loopback) ||
    (ownedLocal && loopback && url.protocol === "http:")
  )) throw new Error("Unverified practice origin");
  return { origin, issuance: read("PRESCRIPTION_VERIFICATION_ISSUANCE_ENABLED") === "true" };
}

const privateHeaders = {
  "Content-Type": "application/json", "Cache-Control": "private, no-store", Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", Vary: "Origin",
};
export function unavailable(headers: HeadersInit = privateHeaders) {
  return new Response(JSON.stringify({ error: "Prescription verification unavailable" }), { status: 404, headers });
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

// Two independent values on the original. Generate digits without modulo bias,
// preserve leading zeros and retain only the combined, origin-bound digest.
function paperCode() {
  let code = "";
  while (code.length < 10) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 250) code += String(b % 10);
      if (code.length === 10) break;
    }
  }
  return code;
}
async function proof(origin: string, token: string, code: string) {
  const bytes = new TextEncoder().encode(["paper-prescription-v1", origin, token, code].join("\n"));
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export function verificationHandler({ config, service, authenticate, limitStaff, limitPublic }: Dependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.headers.get("origin") !== config.origin) return unavailable();
    const headers = {
      ...privateHeaders, "Access-Control-Allow-Origin": config.origin, "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type,x-prescription-seal,apikey,authorization,x-client-info",
    };
    const fail = () => unavailable(headers);
    const json = (data: unknown) => new Response(JSON.stringify(data), { headers });
    try {
      if (new URL(request.url).search || request.headers.has("cookie")) return fail();
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return fail();
      const auth = request.headers.get("authorization");
      const sealHeader = request.headers.get("x-prescription-seal");
      if (auth !== null) {
        if (!config.issuance || sealHeader !== null || !await limitStaff()) return fail();
        const bearer = /^Bearer ([^\s,]+)$/.exec(auth);
        if (!bearer) return fail();
        const input = sealIssueSchema.parse(await readVerificationJson(request, 2048));
        const staff = await authenticate(bearer[1]);
        if (!staff || staff.actorId !== input.actor_id) return fail();
        const token = "rx1." + hex(crypto.getRandomValues(new Uint8Array(24)));
        const code = paperCode();
        const sealId = crypto.randomUUID();
        // All authority for issuance stays with the current staff session.
        const { data, error } = await staff.db.rpc("issue_prescription_seal", {
          p_actor_id: staff.actorId, p_authorization_id: input.authorization_id,
          p_pet_id: input.pet_id, p_client_id: input.client_id, p_authorization_hash: input.authorization_hash,
          p_event_id: input.event_id, p_expected_seal_id: input.expected_seal_id,
          p_seal_id: sealId, p_digest: await proof(config.origin, token, code),
        });
        if (error) throw error;
        const issued = issuedSealSchema.parse({ status: data, url: config.origin + "/rx#" + token, code });
        const { status } = issued;
        if (status.actor_id !== staff.actorId || status.authorization_id !== input.authorization_id ||
          status.seal.id !== sealId || status.seal.event_id !== input.event_id) return fail();
        return json(issued);
      }
      if (!await limitPublic()) return fail();
      const token = sealTokenSchema.parse(sealHeader);
      const { code } = verificationRequestSchema.parse(await readVerificationJson(request, 256));
      const { data, error } = await service.rpc("verify_prescription_seal", {
        p_digest: await proof(config.origin, token, code),
      });
      if (error) throw error;
      return json(verificationSchema.parse(data));
    } catch {
      // No raw credentials, clinical text, validation errors or query details.
      return fail();
    }
  };
}
