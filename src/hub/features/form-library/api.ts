import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { parseFormVisits } from "./visits.ts";
import { supabase } from "@/integrations/supabase/client";
import { approvalSchema, parseLibrary, type FormTarget, type SaveSection, type SectionChanges } from "./model.ts";

interface FormDatabase {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

async function rpc(name: string, actor: string, args: Record<string, unknown>) {
  const db = supabase as unknown as FormDatabase;
  const { data, error } = await db.rpc(name, { ...args, p_actor_id: actor });
  if (error) throw error;
  return data;
}

export const libraryKey = (actor: string) => ["procedure-form-library", actor] as const;
export const historyKey = (actor: string, sectionId: string) => ["procedure-form-history", actor, sectionId] as const;

export async function readLibrary(actor: string) {
  return parseLibrary(await rpc("read_procedure_form_library", actor, {}), actor);
}

export async function readSectionHistory(actor: string, sectionId: string) {
  return z.array(approvalSchema).parse(await rpc("read_procedure_form_history", actor, { p_section_id: sectionId }));
}

export async function saveSection(actor: string, draft: SaveSection) {
  const result = await rpc("save_procedure_form_section", actor, {
    p_section_id: draft.id, p_title: draft.title.trim(), p_kind: draft.kind, p_body: draft.body.trim(),
    p_expected_version: draft.expectedVersion, p_expected_published_version: draft.expectedPublishedVersion,
  });
  if (result !== draft.expectedVersion + 1) throw new Error("Check the latest saved version.");
  return result;
}

async function review(name: string, actor: string, targets: FormTarget[], args: Record<string, unknown>,
  note: string, confirmed: boolean) {
  if (!confirmed || !note.trim()) throw new Error("Confirm the wording and enter a review note.");
  const result = await rpc(name, actor, {
    ...args, p_targets: targets, p_review_note: note.trim(), p_confirmed: confirmed,
  });
  if (result !== targets.length) throw new Error("Check the published forms before trying again.");
  return result;
}

export function publishSection(actor: string, sectionId: string, version: number, targets: FormTarget[],
  note: string, confirmed: boolean) {
  return review("publish_procedure_form_section", actor, targets, { p_section_id: sectionId, p_version: version }, note, confirmed);
}

export function applySections(actor: string, targets: FormTarget[], changes: SectionChanges, note: string, confirmed: boolean) {
  return review("apply_procedure_form_sections", actor, targets, { p_changes: changes }, note, confirmed);
}

export async function refreshLibrary(cache: QueryClient, actor: string) {
  await Promise.all([
    "procedure-form-visits", "procedure-form-library", "procedure-form-history", "procedure-authorization-terms", "procedure-authorizations",
    "procedure-visit", "procedure-billing", "procedure-billing-origins", "procedure-text",
  ].map(key => cache.invalidateQueries({ queryKey: [key, actor] })));
}

export async function readFormVisits(actor: string, from: string, through: string) {
  const rows = await rpc("read_procedure_form_visits", actor, { p_from: from, p_through: through });
  return parseFormVisits(rows, actor, from, through);
}
