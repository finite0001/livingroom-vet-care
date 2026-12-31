// Reads the assurance level from a session token that the auth server has
// ALREADY verified. Never call this on a token that has not been checked.
// The service-role RPCs cannot see the person's session, so the two-step
// sign-in rule for them is enforced by the functions, using this value.

export function sessionLevel(verifiedToken: string, userId: string): string | null {
  try {
    const part = verifiedToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "=")), (c) => c.charCodeAt(0))));
    return claims.sub === userId && typeof claims.aal === "string" ? claims.aal : null;
  } catch {
    return null;
  }
}
