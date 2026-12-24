interface ReviewedProcedure {
  name?: string;
  consent?: string;
  authorization_id?: string | null;
  history: { current?: boolean; outcome?: string }[];
}
interface ReviewedVisit {
  encounter_id?: string | null;
  procedures?: ReviewedProcedure[];
}
export interface CompletionGaps {
  /** No medical note is linked. A note cannot be linked once the visit is completed. */
  note: boolean;
  /** Procedures whose required consent is not approved. */
  consents: string[];
}

/** What staff should know is missing before a visit is completed. */
export function completionGaps(visit: ReviewedVisit): CompletionGaps {
  return {
    note: !visit.encounter_id,
    consents: visit.procedures
      .filter((item) => {
        const outcome = item.history.find((entry) => entry.current)?.outcome;
        if (outcome === "deferred" || outcome === "skipped") return false;
        return item.consent !== "unconfigured" && !(item.consent === "approved" && item.authorization_id);
      })
      .map((item) => item.name),
  };
}

/** "Spay", "Spay and Nail trim", "Exam, Spay and Nail trim". */
export function listNames(names: string[]) {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
