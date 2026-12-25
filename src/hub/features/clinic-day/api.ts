import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

async function rpc(call: PromiseLike<{ data: unknown; error: unknown }>): Promise<unknown> {
  const { data, error } = await call;
  if (error) throw error;
  return data;
}
const count = z.number().int().nonnegative();
const invoice = z.object({ id: z.string(), client_id: z.string(), client_name: z.string() });

export const endOfDaySchema = z.object({
  open_shift: z.object({ id: z.string(), clock_in_at: z.string() }).nullable(),
  draft_invoices: z.object({ count, oldest: z.array(invoice) }),
  unpaid_invoices: z.object({ count, oldest: z.array(invoice.extend({ amount_cents: z.string().regex(/^\d+$/) })) }),
  open_tickets: count,
  unsigned_notes: z.object({ count, oldest_pet_id: z.string().nullable() }),
  records_requests: count,
});
export type EndOfDay = z.infer<typeof endOfDaySchema>;
export const readEndOfDay = async (actor: string) =>
  endOfDaySchema.parse(await rpc(supabase.rpc("read_end_of_day", { p_actor_id: actor })));

const visitSchema = z.object({
  id: z.string(), scheduled_at: z.string(), client_id: z.string(), client_name: z.string(),
  phone: z.string().nullable(), pet_name: z.string().nullable(), channel: z.enum(["SMS", "EMAIL"]),
  // Set when the client stopped texts: why the reminder can't go by email instead.
  email_blocker: z.enum(["no_email", "not_allowed", "no_wording"]).nullish(),
});
const emailVisitSchema = z.object({ id: z.string(), scheduled_at: z.string(), client_id: z.string(), client_name: z.string(), email: z.string() });
export type VisitWithoutReminder = z.infer<typeof visitSchema>;
const visitsSchema = z.object({
  count, visits: z.array(visitSchema),
  /** Going by email because the client stopped texts. Nothing to do. */
  by_email: z.object({ count, visits: z.array(emailVisitSchema) }).default({ count: 0, visits: [] }),
});
export const readVisitsWithoutReminder = async (actor: string) =>
  visitsSchema.parse(await rpc(supabase.rpc("read_visits_without_reminder", { p_actor_id: actor })));

const inquiryConsentSchema = z.object({
  phone: z.string().nullable(), client_id: z.string().nullable(), agreed_at: z.string().nullable(), wording: z.string().nullable(),
  reason: z.enum(["not_given", "not_linked", "different_phone", "stopped", "already_recorded", "shared_phone"]).nullable(),
});
export const readInquiryConsent = async (actor: string, inquiry: string) =>
  inquiryConsentSchema.parse(await rpc(supabase.rpc("read_inquiry_sms_consent", { p_actor_id: actor, p_inquiry_id: inquiry })));
export const recordInquiryConsent = (actor: string, inquiry: string, client: string) =>
  rpc(supabase.rpc("record_inquiry_sms_consent", { p_actor_id: actor, p_inquiry_id: inquiry, p_client_id: client }));
