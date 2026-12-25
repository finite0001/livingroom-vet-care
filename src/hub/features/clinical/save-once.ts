import { supabase } from '@/integrations/supabase/client';
import type { Tables } from '@/integrations/supabase/types';

/**
 * New visit notes and addenda are sent with a request id, so the server saves each one
 * once: a repeat waits for the first copy and gets the same record back.
 * The text and its id stay in memory only.
 */
export interface SentSave<Text> {
  requestId: string;
  text: Text;
  /** Set once the server was asked to close it, so it is never sent again. */
  settling?: true;
}
const sameText = <Text extends object>(a: Text, b: Text) => JSON.stringify(a) === JSON.stringify(b);

interface NewNote {
  visit_at: string; visit_type: string; location: string;
  subjective: string; objective: string; assessment: string; plan: string;
}
interface ClinicalSaveRpc {
  rpc(name: 'save_new_clinical_encounter' | 'save_new_clinical_addendum' | 'settle_clinical_save', args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}
// Newer than the generated types. The rows returned are the existing tables' rows.
const db = supabase as unknown as ClinicalSaveRpc;
async function call(...args: Parameters<ClinicalSaveRpc['rpc']>): Promise<unknown> {
  const { data, error } = await db.rpc(...args);
  if (error) throw error;
  if (!data) throw new Error('No saved record was returned. Reload before retrying.');
  return data;
}

export const saveNewNote = (petId: string, { requestId, text }: SentSave<NewNote>) =>
  call('save_new_clinical_encounter', {
    p_request_id: requestId, p_pet_id: petId, p_visit_at: text.visit_at, p_visit_type: text.visit_type, p_location: text.location,
    p_subjective: text.subjective, p_objective: text.objective, p_assessment: text.assessment, p_plan: text.plan,
  }) as Promise<Tables<'clinical_encounters'>>;

export const saveNewAddendum = ({ requestId, text }: SentSave<{ encounter_id: string; content: string }>) =>
  call('save_new_clinical_addendum', { p_request_id: requestId, p_encounter_id: text.encounter_id, p_content: text.content });

/** The text was edited after a lost reply. Finds what the first save created, or closes it so a late copy is refused. */
export async function settleIfEdited<Text extends object>(sent: SentSave<Text> | null, text: Text): Promise<{ encounter_id: string | null; addendum_id: string | null } | null> {
  if (!sent || (!sent.settling && sameText(sent.text, text))) return null;
  sent.settling = true;
  return await call('settle_clinical_save', { p_request_id: sent.requestId }) as { encounter_id: string | null; addendum_id: string | null };
}
