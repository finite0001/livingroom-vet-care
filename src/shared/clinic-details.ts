import { z } from "zod";
import { practice } from "../config/practice.ts";

/**
 * The clinic's own facts, saved by an administrator. Limits match
 * validate_clinic_details in the database.
 */
export interface ClinicOpeningStage {
  status: "planned" | "open";
  /** When a planned stage should open. May be blank once open. */
  target: string;
}
export interface ClinicDetails {
  /** The name clients see everywhere. */
  name: string;
  /** The registered business name. Blank until an administrator enters it. */
  legal_name: string;
  phone: string;
  email: string;
  address: { street: string; city: string; state: string; postal_code: string };
  emergency_instructions: string;
  opening: { housecall: ClinicOpeningStage; clinic: ClinicOpeningStage };
}
/** What anyone may read, with the version it came from. */
export interface PublicClinicDetails extends ClinicDetails {
  version: number;
}

const line = (label: string, low: number, high: number) => z.string()
  .refine((value) => value === value.trim(), `Remove the space before or after the ${label}`)
  .refine((value) => !/\p{Cc}/u.test(value), `Keep the ${label} on one line`)
  .min(low, `Enter the ${label}`).max(high, `Shorten the ${label}`);
const stage = z.strictObject({ status: z.enum(["planned", "open"]), target: line("opening target", 0, 60) })
  .refine((value) => value.status === "open" || value.target !== "", { path: ["target"], message: "Enter the opening target" });
const fields = {
  name: line("clinic name", 1, 120),
  legal_name: line("legal name", 0, 200),
  phone: z.string().regex(/^\([2-9]\d{2}\) [2-9]\d{2}-\d{4}$/, "Enter the phone number like (303) 555-0100"),
  email: z.string().min(3).max(254).regex(/^[^\s@<>]+@[^\s@<>.]+(\.[^\s@<>.]+)+$/, "Check the email address"),
  address: z.strictObject({
    street: line("street address", 1, 200),
    city: line("city", 1, 100),
    state: z.string().regex(/^[A-Z]{2}$/, "Use the two-letter state"),
    postal_code: z.string().regex(/^\d{5}(-\d{4})?$/, "Check the ZIP code"),
  }),
  emergency_instructions: line("emergency instructions", 1, 1000),
  opening: z.strictObject({ housecall: stage, clinic: stage }),
};
export const clinicDetailsSchema: z.ZodType<ClinicDetails> = z.strictObject(fields);
export const publicClinicDetailsSchema: z.ZodType<PublicClinicDetails> = z.strictObject({
  version: z.number().int().positive(), ...fields,
});

function builtInStage(mode: "housecall" | "clinic"): ClinicOpeningStage {
  const found = practice.launchStages.find((item) => item.serviceMode === mode);
  if (!found) throw new Error(`Missing opening stage: ${mode}`);
  return { status: found.status, target: found.targetWindow };
}

/** Shown only while the saved details cannot be read. It is built from src/config/practice.ts, never typed again. */
export const builtInClinicDetails: ClinicDetails = {
  name: practice.name,
  legal_name: practice.legalName,
  phone: practice.phone ?? "",
  email: practice.email ?? "",
  address: {
    street: practice.address.street, city: practice.address.city,
    state: practice.address.state, postal_code: practice.address.postalCode,
  },
  emergency_instructions: practice.emergencyInstructions,
  opening: { housecall: builtInStage("housecall"), clinic: builtInStage("clinic") },
};
