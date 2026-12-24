import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hub/contexts/auth-context";
import { refreshScheduleFacts } from "@/hub/features/scheduling/refresh-schedule-facts";

export type TicketStatus = "OPEN" | "DVM_REVIEW" | "READY_FOR_SCHEDULING" | "CLOSED";
export type TicketFormType = "WELLNESS" | "ILLNESS" | "EUTHANASIA" | "HEALTH_CERTIFICATE";
export type PetSex = "MALE" | "FEMALE" | "UNKNOWN";

export interface Ticket {
  id: string;
  created_at: string;
  updated_at: string;
  conversation_id: string | null;
  form_type: TicketFormType;
  status: TicketStatus;
  client_name: string;
  client_contact: string;
  pet_name: string;
  species_breed: string | null;
  dob_age: string | null;
  sex: PetSex;
  rdvm: string | null;
  rdvm_records_requested: boolean;
  vaccine_status_reviewed: boolean;
  new_client: boolean;
  form_contract_sent: boolean;
  estimate_sent: boolean;
  dvm_review_needed: boolean;
  symptom_summary: string | null;
  consent_form_sent: boolean;
  confirm_with_jane: boolean;
  destination_country: string | null;
  travel_date: string | null;
  health_cert_form_sent: boolean;
  assigned_to_id: string | null;
  notes: string | null;
}

/** Everything staff can edit on a ticket. */
export type TicketFields = Omit<Ticket, "id" | "created_at" | "updated_at" | "conversation_id" | "form_type">;
/** ACTIVE is every ticket that is not closed. */
export type TicketFilter = TicketStatus | "ACTIVE" | "ALL";

export const TICKET_STATUSES: TicketStatus[] = ["OPEN", "DVM_REVIEW", "READY_FOR_SCHEDULING", "CLOSED"];
export const TICKET_FORM_TYPES: TicketFormType[] = ["WELLNESS", "ILLNESS", "EUTHANASIA", "HEALTH_CERTIFICATE"];

interface TicketStatusMeta {
  label: string;
  className: string;
}
/** The one place for ticket status names and colors. */
const TICKET_STATUS: Record<TicketStatus, TicketStatusMeta> = {
  OPEN: { label: "Open", className: "bg-info/10 text-info" },
  DVM_REVIEW: { label: "Vet review", className: "bg-warning/10 text-warning" },
  READY_FOR_SCHEDULING: { label: "Ready to book", className: "bg-success/10 text-success" },
  CLOSED: { label: "Closed", className: "bg-muted text-muted-foreground" },
};
export const statusLabel = (s: string) => TICKET_STATUS[s as TicketStatus]?.label ?? s;
export const statusClass = (s: string) => TICKET_STATUS[s as TicketStatus]?.className;
export const formTypeLabel = (t: string) =>
  ({ WELLNESS: "Wellness", ILLNESS: "Illness", EUTHANASIA: "Euthanasia", HEALTH_CERTIFICATE: "Health cert" } as Record<string, string>)[t] ?? t;

export function useTickets(status: TicketFilter = "ALL") {
  return useQuery<Ticket[]>({
    queryKey: ["tickets", status],
    staleTime: 20 * 1000,
    queryFn: async () => {
      let q = supabase.from("tickets").select("*").order("created_at", { ascending: false });
      if (status === "ACTIVE") q = q.neq("status", "CLOSED");
      else if (status !== "ALL") q = q.eq("status", status);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as Ticket[];
    },
  });
}

export function useTicket(id: string | undefined) {
  return useQuery<Ticket | null>({
    queryKey: ["ticket", id],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await supabase.from("tickets").select("*").eq("id", id!).maybeSingle();
      if (error) throw error;
      return (data as Ticket) ?? null;
    },
  });
}

export function useCreateTicket() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: Partial<Ticket> & { form_type: TicketFormType; client_name: string; client_contact: string; pet_name: string }) => {
      const { data, error } = await supabase.from("tickets").insert(input).select("id").single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => refreshScheduleFacts(queryClient, session?.user.id ?? ""),
  });
}

interface TicketUpdate {
  id: string;
  /** The version the changes were checked against. */
  expectedUpdatedAt: string;
  /** Only the fields this person changed, so a colleague's edits are never sent back. */
  changes: Partial<TicketFields>;
}

/** Resolves to null, saving nothing, when the ticket changed after it was checked. */
export function useUpdateTicket() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, expectedUpdatedAt, changes }: TicketUpdate) => {
      const { data, error } = await supabase
        .from("tickets")
        .update({ ...changes, updated_at: new Date().toISOString() })
        .eq("id", id)
        .eq("updated_at", expectedUpdatedAt)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      return data as Ticket | null;
    },
    onSuccess: (saved, { id }) => {
      if (saved) queryClient.setQueryData(["ticket", id], saved);
      refreshScheduleFacts(queryClient, session?.user.id ?? "");
    },
  });
}
