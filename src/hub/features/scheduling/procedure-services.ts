import type { Procedure } from "../procedures/api.ts";

export const additionalPetExam = "Additional-Pet Exam";
export const remoteService = "Teleconsult";
export const openingLabs = [
  "Complete Blood Count (CBC)",
  "Serum Chemistry Panel",
  "Pre-Anesthetic Panel",
  "Urinalysis",
  "Fecal Exam (Intestinal Parasite Screen)",
];

const suggestedChoices: Record<string, string[]> = {
  "Wellness visit": ["Annual Wellness Exam", "Puppy Exam", "Kitten Exam", "Senior / Geriatric Exam", "Microchip Implantation", "Nail Trim"],
  "Sick visit": ["Urgent Care / Sick Exam", "Urgent-Care Injection", "Nonsurgical Sedation", ...openingLabs],
  "Vaccine / technician visit": ["Technician Appointment", "DAPPL Combo"],
  "Second-Opinion Exam": ["Second-Opinion Exam"],
  [additionalPetExam]: [additionalPetExam],
  [remoteService]: [remoteService],
  "Laboratory visit": openingLabs,
  "Nonsurgical procedure": ["Nonsurgical Sedation", "Urgent-Care Injection"],
};

// Propose only existing, offered procedures. A reviewer can amend these
// choices before publication. No service or fee is attached to a patient.
export function starterProcedureIds(name: string, procedures: Procedure[]) {
  return procedures.filter((p) => p.provided &&
    (suggestedChoices[name]?.includes(p.name)
      || (["Vaccine / technician visit", "Wellness visit"].includes(name) && p.category === "vaccines")))
    .map((p) => p.id);
}

export function serviceReviewIssue(
  selected: Pick<Procedure, "id" | "name">[],
  eligible: Procedure[],
  virtual: boolean,
) {
  const names = new Set(selected.map((item) => item.name));
  if (virtual && (!names.has(remoteService) || names.size !== 1))
    return "Select a reviewed teleconsult type and add the Teleconsult service.";
  if (!virtual && names.has(remoteService)) return "Use the Teleconsult location for a virtual visit.";
  if (names.has("DAPPL Combo") && (names.has("Leptospirosis")
    || names.has("DHPP / DAPP (Distemper-Adenovirus-Parvo-Parainfluenza)")))
    return "Review the DAPPL combination and remove duplicate component services.";
  if (names.has("Nonsurgical Sedation") && (names.has("Aural Flush (Sedated Ear Cleaning)")
    || eligible.some((p) => p.category === "surgery" && names.has(p.name))))
    return "Review surgery or included sedation separately from nonsurgical sedation.";
  return null;
}
