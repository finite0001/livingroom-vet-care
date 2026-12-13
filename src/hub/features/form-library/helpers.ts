import type { AuthorizationTerms } from "../../../../supabase/functions/procedure-authorization/contract.ts";
import {
  sectionKinds, type FormLibrary, type FormProcedure, type FormSection, type FormTarget,
  type FormPreview, type SectionChanges, type SectionKind, type SectionRef,
} from "./model.ts";

export { sectionKinds };
export const sectionLabels: Record<SectionKind, string> = {
  consent: "Procedure consent", waiver: "Waiver", liability: "Liability acknowledgment",
};

export function formTargets(procedures: FormProcedure[]): FormTarget[] {
  return procedures.map(p => ({ procedure_id: p.id, procedure_version: p.version, expected_revision: p.revision }));
}

export function linkedProcedures(library: FormLibrary, section: FormSection): FormProcedure[] {
  return library.procedures.filter(p => p[section.kind]?.id === section.id);
}

export function sectionName(library: FormLibrary, ref: SectionRef | null) {
  return ref ? library.sections.find(s => s.id === ref.id)?.approved?.title ?? "" : "";
}

export function isChanged(procedure: FormProcedure, changes: SectionChanges) {
  return (procedure.revision > 0 && procedure.version !== procedure.procedure_version) ||
    sectionKinds.some(key => changes[key] !== undefined && (procedure[key]?.id !== changes[key]?.id ||
      procedure[key]?.version !== changes[key]?.version));
}

interface PreviewResult { forms: FormPreview[]; error: string | null }
const fail = (error: string): PreviewResult => ({ forms: [], error });

/** Preview is all-or-nothing, like publication. Never substitute newer wording for a retained older reference. */
export function previewForms(library: FormLibrary, procedures: FormProcedure[], changes: SectionChanges,
  publishing?: FormSection): PreviewResult {
  const sections = new Map(library.sections.map(s => [s.id, s]));
  const forms: FormPreview[] = [];
  if (publishing && (!publishing.draft || sections.get(publishing.id)?.draft?.version !== publishing.draft.version)) {
    return fail("Refresh the saved draft before reviewing.");
  }
  const ids = new Set(procedures.map(p => p.id));
  if (ids.size !== procedures.length || (publishing && linkedProcedures(library, publishing).some(p => p.provided && !ids.has(p.id)))) {
    return fail("The affected procedures changed. Review the list again.");
  }
  for (const procedure of procedures) {
    if (!procedure.provided || (publishing && procedure[publishing.kind]?.id !== publishing.id)) {
      return fail("The affected procedures changed. Review the list again.");
    }
    const terms: Partial<AuthorizationTerms> = {};
    for (const kind of sectionKinds) {
      if (publishing?.kind === kind) {
        terms[kind] = publishing.draft!.body;
        continue;
      }
      const chosen = changes[kind] === undefined ? procedure[kind] : changes[kind];
      if (!chosen) continue;
      const section = sections.get(chosen.id);
      if (section?.kind !== kind || section.approved?.version !== chosen.version) {
        return fail(`Choose a current ${sectionLabels[kind].toLowerCase()} for ${procedure.name} before continuing.`);
      }
      terms[kind] = section.approved.body;
    }
    if (!terms.consent) return fail(`Choose procedure consent for ${procedure.name} first.`);
    forms.push({ procedure, terms: { ...terms, consent: terms.consent } });
  }
  return { forms, error: null };
}
