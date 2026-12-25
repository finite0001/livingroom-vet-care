import { useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export interface MessageTemplate {
  id: string;
  title: string;
  content: string;
  category: string;
  channel: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/** Call after any template save, so the list and every reply box agree. */
export const refreshMessageTemplates = (cache: QueryClient) => cache.invalidateQueries({ queryKey: ["message-templates"] });

export function useTemplates() {
  return useQuery({
    queryKey: ["message-templates"],
    // Short, so a template someone else saved appears when you come back to the page.
    staleTime: 15_000,
    queryFn: async (): Promise<MessageTemplate[]> => {
      const { data, error } = await supabase
        .from("message_templates")
        .select("*")
        .order("category")
        .order("title");
      if (error) throw error;
      return (data ?? []) as MessageTemplate[];
    },
  });
}

export function useCreateTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (template: { title: string; content: string; category: string; channel: string }) => {
      const { data, error } = await supabase.from("message_templates").insert(template).select().single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => { void refreshMessageTemplates(queryClient); },
  });
}

export function useUpdateTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, title, content, category, channel }: { id: string; title: string; content: string; category: string; channel: string }) => {
      const { error } = await supabase
        .from("message_templates")
        .update({ title, content, category, channel, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => { void refreshMessageTemplates(queryClient); },
  });
}

export function useDeleteTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      // DELETE is admin-only in RLS; a non-admin matches 0 rows with no error, so
      // select the deleted rows and treat an empty result as a failure rather than
      // reporting a false "deleted".
      const { data, error } = await supabase.from("message_templates").delete().eq("id", id).select("id");
      if (error) throw error;
      if (!data || data.length === 0) throw new Error("You don't have permission to delete this template");
    },
    onSuccess: () => { void refreshMessageTemplates(queryClient); },
  });
}
