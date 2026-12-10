import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

export type ProcedureCategory =
  | "wellness"
  | "vaccines"
  | "diagnostics"
  | "urgent_care"
  | "surgery"
  | "dental"
  | "laser"
  | "euthanasia";
export type ProcedureSpecies = "dog" | "cat" | "both";

export interface Procedure {
  id: string;
  category: ProcedureCategory;
  subcategory: "laboratory" | "imaging" | null;
  name: string;
  synonyms: string[];
  species: ProcedureSpecies;
  provided: boolean;
  sort_order: number;
  version: number;
  updated_by: string | null;
  updated_at: string;
}

interface Table<Row> {
  Row: { [K in keyof Row]: Row[K] };
  Insert: Partial<Row>;
  Update: Partial<Row>;
  Relationships: [];
}
// Local typing until src/integrations/supabase/types.ts is regenerated from the
// migrated hosted schema. Do not hand-edit the generated types file.
interface ProceduresDatabase {
  public: {
    Tables: { procedures: Table<Procedure> };
    Views: Record<never, never>;
    Enums: Record<never, never>;
    CompositeTypes: Record<never, never>;
    Functions: {
      set_procedure_provided: {
        Args: { p_id: string; p_provided: boolean; p_expected_version: number };
        Returns: Procedure;
      };
    };
  };
}
const procedures = supabase as unknown as SupabaseClient<ProceduresDatabase>;

export async function listProcedures(): Promise<Procedure[]> {
  const { data, error } = await procedures
    .from("procedures")
    .select("*")
    .order("sort_order", { ascending: true });
  if (error) throw error;
  return (data ?? []) as Procedure[];
}

export async function setProcedureProvided(
  id: string,
  provided: boolean,
  expectedVersion: number,
): Promise<Procedure> {
  const { data, error } = await procedures.rpc("set_procedure_provided", {
    p_id: id,
    p_provided: provided,
    p_expected_version: expectedVersion,
  });
  if (error) throw error;
  return data as Procedure;
}

export const procedureCategoryLabels: Record<ProcedureCategory, string> = {
  wellness: "Wellness & Preventive",
  vaccines: "Vaccinations",
  diagnostics: "Diagnostics",
  urgent_care: "Urgent Care",
  surgery: "Surgery (Soft Tissue)",
  dental: "Dental",
  laser: "Laser Therapy",
  euthanasia: "End of Life",
};

export const procedureCategoryOrder: ProcedureCategory[] = [
  "wellness",
  "vaccines",
  "diagnostics",
  "urgent_care",
  "surgery",
  "dental",
  "laser",
  "euthanasia",
];
