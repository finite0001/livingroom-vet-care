import { z } from "zod";

/** One row of payroll_waiting_for_me(): what this person can decide now as the second person. */
export const waitingSchema = z.array(
  z.object({
    kind: z.string(),
    id: z.string(),
    payday: z.string().nullish(),
    staff_id: z.string().nullish(),
    name: z.string().nullish(),
    asked_by: z.string().nullish(),
    total_cents: z.number().nullish(),
  }),
);
type Row = z.infer<typeof waitingSchema>[number];
export interface WaitingItem extends Row {}

const root = "/hub/team/payroll";
const titles: Record<string, string> = {
  RUN: "Approve payroll",
  PAYMENTS: "Approve payments",
  PAYMENT_SETUP: "Approve payment settings",
  AGENCY_SETUP: "Approve how a tax office is paid",
  BANK_ACCOUNT: "Confirm a bank account",
  PAY_SPLIT: "Confirm a pay split",
  DEDUCTIONS: "Approve deductions",
  SAFETY: "Approve safety settings",
  EXPORT: "Approve a file with Social Security numbers",
  LAW_CHALLENGE: "Check a reported tax change",
};

export const approveTitle = (kind: string) => titles[kind] ?? "Something to approve";

/** Every item opens the same kind of page: that one thing, with its buttons. */
export function waitingLink(item: WaitingItem): { to: string; title: string } {
  return { title: approveTitle(item.kind), to: `${root}/approve/${item.kind}/${encodeURIComponent(item.id)}` };
}
