/** The server refuses to sign for a client with no name or address. Staff can fix that themselves. */
export const missingClientAddress = (error: unknown) =>
  !!error && typeof error === "object" && "message" in error && /^Household name and address required/.test(String(error.message));
