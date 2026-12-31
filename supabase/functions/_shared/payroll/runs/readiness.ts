// Whether a person's regular deductions are ready for a payday: the answer the calculation gives, for screens
// that show it before anyone runs payroll. Same rule, codes and words as workforce.inhouse_setup_checks (180800).

import type { IsoDate } from "../contract.ts";

/** What payroll_deductions_read gives for each saved set. */
export interface SavedDeductionSet {
  staff_id: string;
  /** The first payday it applies to. */
  effective_from: IsoDate;
  /** WAITING for a second person, REJECTED, or approved: IN_FORCE, UPCOMING or PAST. */
  status: string;
}

export interface DeductionReadiness {
  ready: boolean;
  code: "DEDUCTIONS_PENDING" | "DEDUCTIONS_MISSING" | null;
  /** What stops payroll, in the words the pay run uses. Null when ready. */
  message: string | null;
}

export const deductionsMissing = (name: string): string => `${name} needs regular deductions entered, even if there are none.`;
export const deductionsPending = (name: string): string => `${name} has a deduction change waiting for approval.`;

/** `payday`: the next payday they are paid on. Null when none is set yet; then any saved set counts. */
export function deductionReadiness(person: { staffId: string; name: string }, payday: IsoDate | null, sets: SavedDeductionSet[]): DeductionReadiness {
  const mine = sets.filter((s) => s.staff_id === person.staffId && s.status !== "REJECTED" && (payday === null || s.effective_from <= payday));
  if (mine.some((s) => s.status === "WAITING")) return { ready: false, code: "DEDUCTIONS_PENDING", message: deductionsPending(person.name) };
  if (mine.length === 0) return { ready: false, code: "DEDUCTIONS_MISSING", message: deductionsMissing(person.name) };
  return { ready: true, code: null, message: null };
}
