import { z } from "zod";

export const modeSchema = z.enum(["clinic", "housecall", "teleconsult"]);
export type VisitMode = z.infer<typeof modeSchema>;

/** Mirrors public.clinical_visit_mode. The protected chart table stores the
 * non-travel category and a fixed location for a remote visit. */
export function encounterVisitMode(category: string, location: string | null): VisitMode {
  if (category === "teleconsult" || (category === "clinic" && location === "Teleconsult")) return "teleconsult";
  return category === "housecall" ? "housecall" : "clinic";
}

export function visitTypeLabel(mode: string | null | undefined): string {
  if (mode === "teleconsult") return "Teleconsult";
  if (mode === "housecall") return "House call";
  return mode === "clinic" ? "Clinic" : "Location unavailable";
}
