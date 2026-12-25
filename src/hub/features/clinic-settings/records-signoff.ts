import type { RecordsSignoff } from "@/shared/clinic-settings-schemas";

export const recordsSignoffId = "records-release";

/** The database's own words for this approval. Do not reword without the veterinarian. */
export const signoffStatement = (formVersion: number) =>
  `Clinical acceptance of the release form and workflow, version ${formVersion}`;

export const signoffState: Record<RecordsSignoff["state"], string> = {
  never: "Not signed off yet",
  signed: "Signed off",
  withdrawn: "Withdrawn",
  older_form: "The package form has changed since this was signed",
  later: "Signed off, but not in effect yet",
};
