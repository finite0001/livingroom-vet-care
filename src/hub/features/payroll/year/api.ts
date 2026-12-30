// The one door between these screens and the backend. The year is read and signed through the `payroll-law`
// server function, by pay managers, administrators and the outside accountant alike. The other saves
// (a check, a finding, a clinic answer) are database calls.
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { useAuth } from "@/hub/contexts/auth-context";
import { call } from "@/hub/features/workforce/leave-api";
import { invoke } from "../due/api";
import { buildView, statusSchema, type YearView } from "./model";

export const yearPath = (year: number) => `/hub/team/payroll/year/${year}`;
export async function readYear(year: number): Promise<YearView> {
  return buildView(statusSchema.parse(await invoke("payroll-law", { kind: "STATUS", year })));
}

export function useYear(year: number, enabled = true) {
  const user = useAuth().session?.user.id;
  return useQuery({ queryKey: ["workforce", "payroll-year", user, year], queryFn: () => readYear(year), enabled: Boolean(user) && enabled, retry: false });
}

// The database's own read holds two things the STATUS answer leaves out: open challenges and whose exempt W-4 it is.
const lawSchema = z.object({
  challenges: z
    .array(z.object({ id: z.string(), key: z.string(), result: z.string(), note: z.string().nullable(), reviewed_by: z.string().nullable(), reviewed_on: z.string(), can_decide: z.boolean() }))
    .optional(),
  clinic: z.object({ exempt_w4s: z.array(z.object({ staff_id: z.string(), name: z.string().nullable() })).optional() }).optional(),
});
export function useLawFacts(year: number) {
  const user = useAuth().session?.user.id;
  return useQuery({
    queryKey: ["workforce", "payroll-year", "law", user, year],
    queryFn: async () => lawSchema.parse(await call("payroll_law_read", { p_year: year })),
    enabled: Boolean(user),
    retry: false,
  });
}

const receipt = z.object({ id: z.string() });
async function saved(name: string, id: string, args: Record<string, unknown>) {
  if (receipt.parse(await call(name, { p_id: id, ...args })).id !== id) throw new Error("The save could not be checked. Refresh before trying again.");
}

export const saveReview = (id: string, data: { key: string; year: number; result: "UNCHANGED" | "UPDATED" | "PROBLEM"; tables_version: string; note?: string }) =>
  saved("payroll_law_review_save", id, { p_data: data });
export const closeFinding = (id: string, status: "REVIEWED" | "DISMISSED", reason: string) =>
  // The finding's own id is the request id.
  saved("payroll_law_finding_close", id, { p_status: status, p_reason: reason });
export const confirmClinic = (
  id: string,
  data: { year: number; kind: "FEDERAL_DEPOSIT_SCHEDULE"; schedule: string } | { year: number; kind: "FAMLI_EMPLOYEE_COUNT"; count: number },
) => saved("payroll_law_confirm_save", id, { p_data: data });
export async function signYear(id: string, year: number) {
  z.object({ kind: z.literal("SIGN"), year: z.literal(year) }).parse(await invoke("payroll-law", { kind: "SIGN", year, requestId: id }));
}
