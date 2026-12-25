import type { EndOfDay, VisitWithoutReminder } from "./api";

export interface EndOfDayLine { key: string; text: string; links: { label: string; path: string }[] }
const many = (count: number, one: string, more = `${one}s`) => `${count} ${count === 1 ? one : more}`;
const dollars = (cents: string) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(cents) / 100);

const emailBlockers = {
  no_email: "This client stopped texts and has no email on file.",
  not_allowed: "This client stopped texts, and their email can't be used.",
  no_wording: "This client stopped texts, and no email wording is approved for this kind of visit. An administrator can approve it in Care reminders.",
};
export const noReminderReason = ({ channel, email_blocker: blocker }: Pick<VisitWithoutReminder, "channel" | "email_blocker">) => blocker
  ? emailBlockers[blocker]
  : channel === "SMS"
    ? "This client has stopped texts, or has not agreed to them."
    : "This client's email address is missing or can't be used.";

interface DayPaths { invoice: (clientId: string) => string; notes: (petId: string) => string; time: (at: string) => string }

/** Only what is still open, in the order to deal with it. An empty list means nothing is left. */
export function endOfDayLines(day: EndOfDay, to: DayPaths): { yours: EndOfDayLine[]; practice: EndOfDayLine[] } {
  const line = (key: string, count: number, text: string, links: EndOfDayLine["links"]) => (count > 0 ? [{ key, text, links }] : []);
  return {
    yours: day.open_shift
      ? [{ key: "shift", text: `You're still clocked in, since ${to.time(day.open_shift.clock_in_at)}.`, links: [{ label: "Clock out", path: "/hub/time" }] }]
      : [],
    practice: [
      ...line("notes", day.unsigned_notes.count, many(day.unsigned_notes.count, "note is not signed", "notes are not signed"),
        day.unsigned_notes.oldest_pet_id ? [{ label: "Open the oldest", path: to.notes(day.unsigned_notes.oldest_pet_id) }] : []),
      ...line("drafts", day.draft_invoices.count, many(day.draft_invoices.count, "draft invoice"),
        day.draft_invoices.oldest.map((item) => ({ label: item.client_name, path: to.invoice(item.client_id) }))),
      ...line("unpaid", day.unpaid_invoices.count, many(day.unpaid_invoices.count, "unpaid invoice"),
        day.unpaid_invoices.oldest.map((item) => ({ label: `${item.client_name}, ${dollars(item.amount_cents)}`, path: to.invoice(item.client_id) }))),
      ...line("tickets", day.open_tickets, many(day.open_tickets, "open ticket"), [{ label: "Open tickets", path: "/hub/tickets" }]),
      ...line("records", day.records_requests, many(day.records_requests, "records request"), [{ label: "Open records requests", path: "/hub/tools/record-requests" }]),
    ],
  };
}
