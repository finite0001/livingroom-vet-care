// A synthetic sign-in token for the payroll browser specs. It is well formed, so the app can read the
// assurance level from it; a signature that is not base64url makes every two-step check fail instead.
export type Assurance = "aal1" | "aal2";

export function syntheticToken(claims: Record<string, unknown>, aal: Assurance = "aal2"): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256", typ: "JWT" })}.${part({ ...claims, aal })}.${Buffer.from("synthetic").toString("base64url")}`;
}

/** What the database answers a sign-in that has not passed the code. */
export const twoStepRefusal = { status: 403, json: { code: "42501", message: "Two-step sign-in required", hint: "TWO_STEP_REQUIRED" } };
/** What a payroll server function answers it. */
export const twoStepFunctionRefusal = {
  status: 403,
  json: { error: "Payroll needs two-step sign-in. Turn it on for your account, then sign in again.", code: "TWO_STEP_NEEDED" },
};
