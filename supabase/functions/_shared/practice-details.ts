/**
 * What new documents print about the clinic until they read clinic settings.
 * Edge functions cannot import src/config/practice.ts; a test keeps the two equal.
 */
export const practiceDetails = {
  name: "The Living Room Vet",
  address: "2619 Spruce Street, Boulder, CO",
  domain: "thelivingroom.vet",
} as const;
