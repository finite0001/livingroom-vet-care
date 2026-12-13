import { z } from "zod";
import type { AuthorizationTerms } from "../../../../supabase/functions/procedure-authorization/contract.ts";

export const sectionKinds = ["consent", "waiver", "liability"] as const;
export type SectionKind = typeof sectionKinds[number];
const id = z.string().guid();
const revision = z.number().int().positive();
const text = (limit: number) => z.string().max(limit).refine(s => !!s.trim());
const instant = z.string().datetime({ offset: true });
const version = { version: revision, title: text(120), body: text(12000) };
export const approvalSchema = z.object({
  ...version, reviewed_by: id, reviewer: z.string().nullable(), reviewed_at: instant, review_note: text(500),
}).strict();
const draftSchema = z.object({
  ...version, edited_by: id, editor: z.string().nullable(), edited_at: instant,
}).strict();
const sectionSchema = z.object({
  id, kind: z.enum(sectionKinds), approved: approvalSchema.nullable(), draft: draftSchema.nullable(),
}).strict();
const ref = z.object({ id, version: revision }).strict();
const procedureSchema = z.object({
  id, name: z.string().min(1), species: z.enum(["both", "cat", "dog"]),
  category: z.enum(["wellness", "vaccines", "diagnostics", "urgent_care", "surgery", "dental", "laser", "euthanasia"]),
  subcategory: z.enum(["laboratory", "imaging"]).nullable(), provided: z.boolean(), version: revision,
  revision: z.number().int().nonnegative(), procedure_version: revision.nullable(),
  consent: ref.nullable(), waiver: ref.nullable(), liability: ref.nullable(),
  open_requests: z.number().int().nonnegative(),
}).strict();
const librarySchema = z.object({
  actor_id: id, can_manage: z.boolean(), sections: z.array(sectionSchema), procedures: z.array(procedureSchema),
}).strict();

export interface FormLibrary extends z.infer<typeof librarySchema> {}
export interface FormSection extends z.infer<typeof sectionSchema> {}
export interface FormProcedure extends z.infer<typeof procedureSchema> {}
export interface ApprovedSection extends z.infer<typeof approvalSchema> {}
export interface DraftSection extends z.infer<typeof draftSchema> {}
export interface SectionRef extends z.infer<typeof ref> {}
export interface SectionChanges { consent?: SectionRef; waiver?: SectionRef | null; liability?: SectionRef | null }
export interface FormTarget { procedure_id: string; procedure_version: number; expected_revision: number }
export interface FormPreview { procedure: FormProcedure; terms: AuthorizationTerms }
export interface SaveSection {
  id: string; kind: SectionKind; title: string; body: string;
  expectedVersion: number; expectedPublishedVersion: number;
}

export function parseLibrary(input: unknown, actor: string): FormLibrary {
  const data = librarySchema.parse(input);
  const sections = new Map(data.sections.map(s => [s.id, s]));
  const inconsistent = data.actor_id !== actor || sections.size !== data.sections.length ||
    new Set(data.procedures.map(p => p.id)).size !== data.procedures.length ||
    data.sections.some(s => (!s.approved && !s.draft) ||
      (s.draft && (!data.can_manage || s.draft.version <= (s.approved?.version ?? 0)))) ||
    data.procedures.some(p => {
      if (!p.revision) return Boolean(p.procedure_version || p.consent || p.waiver || p.liability || p.open_requests);
      if (!p.consent || !p.procedure_version || p.procedure_version > p.version) return true;
      return sectionKinds.some(kind => {
        const selected = p[kind];
        if (!selected) return false;
        const section = sections.get(selected.id);
        return section?.kind !== kind || !section.approved || selected.version > section.approved.version;
      });
    });
  if (inconsistent) throw new Error("The forms list is out of date. Refresh before continuing.");
  return data;
}
