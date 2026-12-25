import { useMemo } from "react";
import { getPracticeFacts, practice, type PracticeSettings } from "@/config/practice";
import type { ClinicDetails } from "./clinic-details";
import { useClinicDetails } from "./clinic-details-store";

/** Saved details over the built-in settings. Tagline, hours and website stay in src/config/practice.ts. */
export function withClinicDetails(details: ClinicDetails): PracticeSettings {
  return {
    ...practice,
    name: details.name,
    // The saved legal name starts blank. Until an administrator enters it, pages keep the built-in one.
    legalName: details.legal_name || practice.legalName,
    phone: details.phone,
    email: details.email,
    address: {
      street: details.address.street, city: details.address.city,
      state: details.address.state, postalCode: details.address.postal_code,
    },
    emergencyInstructions: details.emergency_instructions,
    launchStages: practice.launchStages.map((stage) => {
      const saved = details.opening[stage.serviceMode];
      return { ...stage, status: saved.status, targetWindow: saved.target };
    }),
  };
}

/** The clinic's facts and phrases for a page. Clinic settings changes them everywhere this is used. */
export function usePracticeFacts() {
  const { details } = useClinicDetails();
  return useMemo(() => getPracticeFacts(withClinicDetails(details)), [details]);
}
