import type { StaffDeparture } from "../../../shared/clinic-settings-schemas.ts";
import { reminderName } from "./reminder-names.ts";

const people = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const visitDay = (at: string) => new Date(at).toLocaleString("en-US", {
  weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Denver",
});

export interface DepartureLine { title: string; detail: string }
export interface DepartureLines {
  /** Needs a person to act, so it comes first. */
  toDo: DepartureLine[];
  /** Ends by itself; listed so no one is surprised. */
  stops: DepartureLine[];
}

/** Plain sentences for what ends when someone's access is turned off. Empty when nothing is attached to them. */
export function departureLines(departure: StaffDeparture): DepartureLines {
  const toDo: DepartureLine[] = [];
  const stops: DepartureLine[] = [];
  const add = (list: DepartureLine[], show: unknown, title: string, detail: string) => { if (show) list.push({ title, detail }); };
  const approvals = departure.reminder_approvals;
  const wording = departure.reminder_wording.filter((item) => item.in_use);
  const { count, next } = departure.visits_assigned;
  const links = departure.secure_links;

  add(toDo, approvals.length || wording.length, "Automatic reminders stop", [
    approvals.length ? `They approved: ${approvals.map(reminderName).join(", ")}.` : "",
    wording.length ? `They last changed the wording of: ${wording.map((item) => item.name).join(", ")}.` : "",
    "Next, you will be asked to read and approve each one again.",
  ].filter(Boolean).join(" "));
  add(toDo, count, people(count, "visit needs another veterinarian", "visits need another veterinarian"),
    `${next[0] ? `The first is ${visitDay(next[0].scheduled_at)}. ` : ""}Choose someone else for each on the Schedule.`);
  add(toDo, departure.visits_last_saved, people(departure.visits_last_saved, "visit stops sending reminders", "visits stop sending reminders"),
    "They saved these visits last. Open and save each visit to start its reminders again.");
  add(toDo, departure.care_reminders, people(departure.care_reminders, "care reminder stops", "care reminders stop"),
    "Open each pet's vaccine, lab or care plan and save it again.");
  add(toDo, departure.invoice_reminders, people(departure.invoice_reminders, "unpaid invoice stops sending reminders", "unpaid invoices stop sending reminders"),
    "Turn reminders on again from each household's Billing tab.");
  add(toDo, departure.queued_messages, people(departure.queued_messages, "message waiting to send will not go out", "messages waiting to send will not go out"),
    "Send them again from another account.");
  const linkParts = [
    links.documents && people(links.documents, "document"), links.payments && people(links.payments, "payment"),
    links.estimates && people(links.estimates, "estimate"), links.forms && people(links.forms, "visit form"),
  ].filter(Boolean);
  add(toDo, linkParts.length, "Links they sent to clients stop opening", [
    `${linkParts.join(", ")}. Send new links from another account.`,
    links.forms ? "A form already signed for a coming visit must be signed again." : "",
  ].filter(Boolean).join(" "));
  add(stops, departure.active_seals, people(departure.active_seals, "prescription seal", "prescription seals"),
    "A pharmacy can't check these prescriptions while their access is off. Review them first.");
  add(stops, departure.price_permission, "Permission to change prices", "It pauses with their access and returns if you turn it on again.");
  return { toDo, stops };
}
