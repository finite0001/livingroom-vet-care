// Showing what the server says is due. Nothing here works out an amount or a date.
import type { Agency, IsoDate } from "../../../../../supabase/functions/_shared/payroll/contract.ts";
import { addDays, formatDate } from "../../../../../supabase/functions/_shared/payroll/schedule/dates.ts";
import { periodLabel } from "../../../../../supabase/functions/_shared/payroll/payments/agency-site.ts";
import { AGENCY_NAMES } from "../../../../../supabase/functions/_shared/payroll/payments/batch.ts";
import { money } from "../model.ts";
import type { DueFiling, DuePayment } from "./api.ts";
import type { PaymentSetup } from "./reads.ts";

export const agencyName = (agency: Agency): string => AGENCY_NAMES[agency];

export type DueItem = DuePayment | DueFiling;
/** When to start: a payment has to leave before its due date. */
export const actBy = (item: DueItem): IsoDate => (item.type === "PAY" ? item.startBy : item.dueDate);

export interface DueGroups {
  overdue: DueItem[];
  soon: DueItem[];
  later: DueItem[];
  done: DueItem[];
}
/** Overdue first, then what must be started or is due in the next 14 days, then the rest. */
export function groupDue(items: DueItem[], today: IsoDate): DueGroups {
  const horizon = addDays(today, 14);
  const open = items.filter((i) => !i.done).sort((a, b) => actBy(a).localeCompare(actBy(b)) || a.dueDate.localeCompare(b.dueDate) || a.key.localeCompare(b.key));
  return {
    overdue: open.filter((i) => i.dueDate < today),
    soon: open.filter((i) => i.dueDate >= today && actBy(i) <= horizon),
    later: open.filter((i) => i.dueDate >= today && actBy(i) > horizon),
    done: items.filter((i) => i.done).sort((a, b) => b.dueDate.localeCompare(a.dueDate)),
  };
}

export interface Steps {
  siteName: string;
  siteUrl: string;
  steps: string[];
}
export interface HowToPay {
  /** Null when the agency's own steps are not set up and confirmed. */
  site: Steps | null;
  bankFile: boolean;
  check: boolean;
}
export function howToPay(task: DuePayment, setup: PaymentSetup, today: IsoDate): HowToPay {
  const found = setup.agencies.find((a) => a.agency === task.agency);
  const current = (on: string | null) => on !== null && on <= today && (setup.confirmedSince === null || on >= setup.confirmedSince);
  // A bank file can only be planned while there is still a day left to pay on.
  const bankFile = Boolean(today <= task.dueDate && found?.method === "ACH" && found.achConfirmedOn?.every(current));
  let site: Steps | null = null;
  const config = found?.site;
  if (config && [config.siteName, config.siteUrl, config.taxTypeLabel, config.periodLabelStyle, config.steps].every((c) => current(c.confirmedOn)) && config.steps.value.length > 0) {
    const values: Record<string, string> = {
      site: config.siteName.value,
      taxType: config.taxTypeLabel.value,
      period: periodLabel(task.periodEnd, config.periodLabelStyle.value),
      amount: money(task.outstandingCents),
      date: "the day you want it paid",
      dueDate: formatDate(task.dueDate),
      fundingAccount: "the clinic's bank account",
    };
    site = {
      siteName: config.siteName.value,
      siteUrl: config.siteUrl.value,
      steps: config.steps.value.map((step) => step.replace(/\{(\w+)\}/g, (all, name: string) => values[name] ?? all)),
    };
  }
  return { site, bankFile, check: found?.method === "CHECK" };
}

/** What gets recorded after paying. The tax split is sent only when the whole tax was paid with no credit taken off. */
export function depositData(item: DuePayment, method: "ACH" | "AGENCY_SITE" | "CHECK", confirmation: string, paidOn: IsoDate) {
  const lines = item.lines.filter((l) => l.cents !== 0);
  const whole = item.creditCents === 0 && item.outstandingCents === item.amountCents && lines.length > 0 && lines.every((l) => l.cents > 0);
  return {
    agency: item.agency,
    period_start: item.periodStart,
    period_end: item.periodEnd,
    amount_cents: item.outstandingCents,
    due_on: item.dueDate,
    paid_on: paidOn,
    method,
    confirmation: confirmation.trim(),
    ...(whole ? { lines } : {}),
  };
}
