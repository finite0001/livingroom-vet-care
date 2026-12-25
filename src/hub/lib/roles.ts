/**
 * The one list of staff roles, their names on screen, and who may do what in the menus and pages.
 * The database decides every permission; these only choose what a screen offers.
 */
export const staffRoles = ["ADMIN", "DVM", "TECH", "STAFF"] as const;
export type StaffRole = (typeof staffRoles)[number];

export const roleLabels: Record<StaffRole, string> = {
  ADMIN: "Administrator",
  DVM: "Veterinarian",
  TECH: "Technician",
  STAFF: "Front desk & staff",
};

/** Sees every administrator page and setting. */
export const isAdministrator = (hasRole: (role: string) => boolean) => hasRole("ADMIN");

/** Signs visit notes, as with prescriptions. An administrator needs the veterinarian role as well. */
export const canSignNotes = (hasRole: (role: string) => boolean) => hasRole("DVM");

/** Reviews clinic set-up: visit types, task checklists, forms and restocking rules. */
export const canManageSetup = (hasRole: (role: string) => boolean) =>
  isAdministrator(hasRole) || hasRole("DVM");
