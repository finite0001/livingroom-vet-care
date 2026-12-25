import type { ClinicDetails } from "../../../shared/clinic-details.ts";

/** Every detail in screen order, with the one name staff see for it. */
const labels: [string, (details: ClinicDetails) => string][] = [
  ["Clinic name", (d) => d.name],
  ["Legal name", (d) => d.legal_name],
  ["Phone", (d) => d.phone],
  ["Email", (d) => d.email],
  ["Address", (d) => `${d.address.street}, ${d.address.city}, ${d.address.state} ${d.address.postal_code}`],
  ["Emergency instructions", (d) => d.emergency_instructions],
  ["Clinic opening", (d) => openingText(d.opening.clinic)],
  ["Housecalls opening", (d) => openingText(d.opening.housecall)],
];

function openingText(stage: ClinicDetails["opening"]["clinic"]) {
  if (stage.status === "open") return "Open now";
  return `Planned for ${stage.target}`;
}

export interface DetailRow { label: string; value: string }
export const detailRows = (details: ClinicDetails): DetailRow[] => labels.map(([label, value]) => ({ label, value: value(details) }));

/** The details that differ, with the newer value. Used for the history and for a conflict. */
export function changedDetails(before: ClinicDetails, after: ClinicDetails): DetailRow[] {
  const old = detailRows(before);
  return detailRows(after).filter((row, index) => row.value !== old[index].value);
}

/** "3035550100" becomes "(303) 555-0100". Anything else is left for the form to question. */
export function formatPhone(value: string) {
  const digits = value.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : value.trim();
}
