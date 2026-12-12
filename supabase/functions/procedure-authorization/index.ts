import { createEstimateDecisionLimiter } from "../_shared/estimate-decision-limiter.ts";
import { estimatePublicationRuntime } from "../_shared/estimate-publication-runtime.ts";
import { procedureAuthorizationConfig } from "./capability.ts";
import { authorizationHandler, unavailable } from "./http.ts";

function runtime() {
  try {
    return authorizationHandler({
      ...estimatePublicationRuntime(),
      config: procedureAuthorizationConfig(name => Deno.env.get(name)),
      rateLimit: createEstimateDecisionLimiter(),
    });
  } catch {
    return async () => unavailable();
  }
}

Deno.serve(runtime());
