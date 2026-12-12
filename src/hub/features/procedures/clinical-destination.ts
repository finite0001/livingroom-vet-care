interface PlannedItem {
  name: string;
  category: string;
  subcategory?: string | null;
}

export function plannedTreatmentKind(item: PlannedItem) {
  if (item.category === "vaccines") return "vaccine";
  if (item.category === "urgent_care" && ["Urgent-Care Injection", "Nonsurgical Sedation"].includes(item.name)) {
    return "medication";
  }
  return null;
}

/** Navigation only. A booked item supplies no product, dose, order or charge. */
export function plannedCareLinks(item: PlannedItem, appointmentId: string, encounterId: string, procedureId: string) {
  const treatment = plannedTreatmentKind(item);
  const lab = item.category === "diagnostics" && item.subcategory === "laboratory";
  const links: { label: string; params: URLSearchParams }[] = [];
  if (treatment || lab) {
    const params = new URLSearchParams({
      tab: "medical", section: treatment ? "treatments" : "labs",
      [treatment ? "usage_appointment" : "planned_appointment"]: appointmentId,
      planned_encounter: encounterId, planned_procedure: procedureId,
    });
    const action = lab ? "Open lab work" : treatment === "vaccine" ? "Open treatment" : "Review recorded administration";
    links.push({ label: action + " for " + item.name, params });
  }
  const specialty = item.category === "diagnostics" && item.subcategory === "imaging" ? "imaging" :
    item.category === "dental" ? "dental" : item.category === "surgery" || item.name === "Nonsurgical Sedation" ? "anesthesia" : null;
  if (specialty) links.push({
    label: "Open " + specialty + " records for " + item.name,
    params: new URLSearchParams({tab: "medical", section: specialty}),
  });
  return links;
}
