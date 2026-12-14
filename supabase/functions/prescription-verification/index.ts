import { createEstimateDecisionLimiter } from "../_shared/estimate-decision-limiter.ts";
import { estimatePublicationRuntime } from "../_shared/estimate-publication-runtime.ts";
import { unavailable, verificationConfig, verificationHandler } from "./http.ts";

function runtime() {
  try {
    return verificationHandler({
      config: verificationConfig(name => Deno.env.get(name)),
      ...estimatePublicationRuntime(),
      limitStaff: createEstimateDecisionLimiter(),
      limitPublic: createEstimateDecisionLimiter(),
    });
  } catch {
    return async () => unavailable();
  }
}

Deno.serve(runtime());
