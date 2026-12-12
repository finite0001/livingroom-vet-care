import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { invoiceOriginSchema, originSchema, parseProcedureBilling, pricingSchema, type ReviewedService } from "./procedure-billing";

// The generated Supabase catalog is refreshed only from the migrated database.
interface BillingRpc {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}
export async function billingRpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await (supabase as unknown as BillingRpc).rpc(name, args);
  if (error) throw error;
  return data;
}

export function useProcedureBilling(actorId: string | undefined, petId?: string, encounterId?: string) {
  return useQuery({
    queryKey: ["procedure-billing", actorId, petId, encounterId],
    enabled: Boolean(actorId && petId && encounterId),
    retry: false,
    queryFn: async () => {
      if (!actorId || !petId || !encounterId) throw new Error("Open a patient visit first.");
      return parseProcedureBilling(await billingRpc("read_procedure_billing", {
        p_actor_id: actorId, p_pet_id: petId, p_encounter_id: encounterId,
      }), actorId, petId, encounterId);
    },
  });
}

const originsSchema = z.object({
  actor_id: z.string().guid(), client_id: z.string().guid(),
  estimates: z.array(originSchema.extend({ retired: z.boolean() })),
  invoices: z.array(invoiceOriginSchema),
}).strict();

export function useProcedureOrigins(actorId: string | undefined, clientId: string, estimates: string[], invoices: string[]) {
  return useQuery({
    queryKey: ["procedure-billing-origins", actorId, clientId, estimates, invoices],
    enabled: Boolean(actorId && (estimates.length || invoices.length)),
    retry: false,
    queryFn: async () => {
      const result = originsSchema.parse(await billingRpc("read_procedure_billing_origins", {
        p_actor_id: actorId, p_client_id: clientId, p_estimate_ids: estimates, p_invoice_ids: invoices,
      }));
      if (result.actor_id !== actorId || result.client_id !== clientId ||
        result.estimates.some(e => !estimates.includes(e.id)) || result.invoices.some(i => !invoices.includes(i.id)))
        throw new Error("The visit links differ from the selected records.");
      return result;
    },
  });
}

export function useBillingReviews(actorId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["procedure-billing-reviews", actorId],
    enabled: Boolean(enabled && actorId),
    retry: false,
    queryFn: async () => {
      const result = z.object({ actor_id: z.string().guid(), reviews: z.array(pricingSchema) }).strict().parse(
        await billingRpc("read_procedure_billing_reviews", { p_actor_id: actorId }),
      );
      if (result.actor_id !== actorId || new Set(result.reviews.map(r => r.procedure_id)).size !== result.reviews.length)
        throw new Error("Review history could not be verified.");
      return result.reviews;
    },
  });
}

export function useServiceSearch(actorId: string | undefined, term: string, enabled: boolean) {
  return useQuery({
    queryKey: ["procedure-service-catalog", actorId, term],
    enabled: Boolean(enabled && actorId),
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("catalog_products").select("id,name,version,unit,unit_price_cents,active")
        .eq("kind", "service")
        .ilike("name", "%" + term.replace(/[%_]/g, "") + "%")
        .order("active", { ascending: false }).order("name").order("id").limit(51);
      if (error) throw error;
      return (data ?? []) as (ReviewedService & { active: boolean })[];
    },
  });
}
