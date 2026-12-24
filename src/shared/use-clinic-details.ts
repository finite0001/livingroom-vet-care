import { useQuery } from "@tanstack/react-query";
import { builtInClinicDetails, publicClinicDetailsSchema, type ClinicDetails } from "./clinic-details";
import { clinicRpc, clinicSettingsKey } from "./clinic-settings-api";

export interface ClinicDetailsView {
  details: ClinicDetails;
  /** True until the saved details arrive, or while they cannot be read. */
  builtIn: boolean;
}

/** The clinic's current details for any page, signed in or not. A page always has something to show. */
export function useClinicDetails(): ClinicDetailsView {
  const { data } = useQuery({
    queryKey: [...clinicSettingsKey, "public"],
    queryFn: async () => publicClinicDetailsSchema.parse(await clinicRpc("public_clinic_details")),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
  return data ? { details: data, builtIn: false } : { details: builtInClinicDetails, builtIn: true };
}
