export interface PracticeLaunchStage {
  serviceMode: "housecall" | "clinic";
  label: string;
  /** Words used when this stage is named inside a phrase. */
  careLabel: string;
  visitsLabel: string;
  leadLabel: string;
  status: "planned" | "open";
  targetWindow: string;
}

export interface PracticeSettings {
  name: string;
  legalName: string;
  tagline: string;
  address: { street: string; city: string; state: string; postalCode: string };
  timezone: string;
  phone: string | null;
  email: string | null;
  emergencyPhone: string | null;
  emergencyInstructions: string;
  domain: string | null;
  hours: string | null;
  contactPath: string;
  launchStages: readonly PracticeLaunchStage[];
}

/** Weekdays use 0 = Sunday. Hours are Mountain Time on a 24-hour clock. */
export const plannedHours = { weekdays: [1, 2, 3, 4, 5, 6], daysLabel: "Monday–Saturday", opensAt: 9, closesAt: 17 };
const clock = (hour: number) => `${hour % 12 || 12} ${hour < 12 ? "am" : "pm"}`;
export const plannedHoursLabel = `${clock(plannedHours.opensAt)}–${clock(plannedHours.closesAt)} Mountain Time`;

// This file is the only place for these facts. Pages, search text, the sitemap,
// public/*.txt and structured data read them from here.
// Publish contacts and opening hours only after the practice confirms them.
// Target windows are planning estimates, not confirmed appointment availability.
export const practice: PracticeSettings = {
  name: "The Living Room Vet",
  legalName: "The Living Room Vet PLLC",
  tagline: "Where Wellness Feels Like Home",
  address: { street: "2619 Spruce Street", city: "Boulder", state: "CO", postalCode: "80302" },
  timezone: "America/Denver",
  phone: "(720) 764-6677",
  email: "admin@thelivingroom.vet",
  emergencyPhone: null,
  emergencyInstructions: "If your pet may be having an emergency now, or at any time we are closed, go to a 24-hour emergency veterinary hospital. Don't wait for a reply from us.",
  domain: "thelivingroom.vet",
  hours: `${plannedHours.daysLabel}, ${plannedHoursLabel}`,
  contactPath: "/contact#contact-form",
  // List stages in opening order. Set status to "open" when one opens: buttons,
  // the home page line and every date sentence follow.
  launchStages: [
    { serviceMode: "clinic", label: "Clinic", careLabel: "clinic", visitsLabel: "clinic visits", leadLabel: "A Boulder clinic", status: "planned", targetWindow: "Early May 2027" },
    { serviceMode: "housecall", label: "Housecalls", careLabel: "housecall", visitsLabel: "housecalls", leadLabel: "Boulder housecalls", status: "planned", targetWindow: "Late 2027" },
  ],
};

/** "Early May 2027" reads "early May 2027" inside a sentence; month names keep their capital. */
export function targetWindowInSentence(targetWindow: string) {
  return targetWindow.replace(/^(Early|Mid|Late)\b/, (word) => word.toLowerCase());
}

/** One sentence without its full stop, e.g. "Clinic planned for early May 2027, housecalls planned for late 2027". */
export function getPracticeLaunchSummary(settings: PracticeSettings = practice) {
  return settings.launchStages
    .map((stage, index) => {
      const label = index === 0 ? stage.label : stage.label.toLowerCase();
      return `${label} ${stage.status === "open" ? "now open" : `planned for ${targetWindowInSentence(stage.targetWindow)}`}`;
    })
    .join(", ");
}

const anyOpen = (settings: PracticeSettings) => settings.launchStages.some((stage) => stage.status === "open");
const anyPlanned = (settings: PracticeSettings) => settings.launchStages.some((stage) => stage.status === "planned");

/** The summary as full sentences, with the date caution only while something is still planned. */
export function getPracticeLaunchStatement(settings: PracticeSettings = practice) {
  return `${getPracticeLaunchSummary(settings)}.${anyPlanned(settings) ? " Opening targets are subject to change." : ""}`;
}

/** Home page line, e.g. "A Boulder clinic first. Housecalls to follow." */
export function getLaunchHeadline(settings: PracticeSettings = practice) {
  const open = settings.launchStages.filter((stage) => stage.status === "open").map((stage) => stage.label);
  const planned = settings.launchStages.filter((stage) => stage.status === "planned");
  if (!planned.length) return `${joinWords(open, "and")} now open.`;
  const first = open.length ? `${joinWords(open, "and")} now open.` : `${planned[0].leadLabel} first.`;
  const later = (open.length ? planned : planned.slice(1)).map((stage) => stage.label);
  return later.length ? `${first} ${joinWords(later, "and")} to follow.` : first;
}

function joinWords(labels: string[], word: "and" | "or") {
  const text = labels.join(` ${word} `);
  return text.charAt(0).toUpperCase() + text.slice(1).replace(/ (and|or) ([A-Z])/g, (_match, joiner: string, letter: string) => ` ${joiner} ${letter.toLowerCase()}`);
}

/** Visits cannot be requested until a launch stage opens, so buttons invite questions until then. */
export function getVisitButtonLabel(settings: PracticeSettings = practice) {
  return anyOpen(settings) ? "Request a Visit" : "Ask About a Visit";
}

/** Capitalize the first letter, or every word for titles. */
export const sentenceCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export const titleCase = (text: string) => text.split(" ").map((word) => (word === "and" ? "&" : sentenceCase(word))).join(" ");

/** Every phrase a page builds from the settings. Pages get these from usePracticeFacts, so a saved change reaches them all. */
export function getPracticeFacts(settings: PracticeSettings = practice) {
  const practiceAddress = `${settings.address.street}, ${settings.address.city}, ${settings.address.state}`;
  return {
    practice: settings,
    practiceAddress,
    practiceMapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(practiceAddress)}`,
    practicePhoneHref: settings.phone ? `tel:+1${settings.phone.replace(/\D/g, "")}` : null,
    anyStageOpen: anyOpen(settings),
    clinicStage: settings.launchStages.find((stage) => stage.serviceMode === "clinic"),
    /** "clinic and housecall", in opening order. */
    careTypes: settings.launchStages.map((stage) => stage.careLabel).join(" and "),
    /** "clinic visits or housecalls", in opening order. */
    visitTypes: settings.launchStages.map((stage) => stage.visitsLabel).join(" or "),
    launchHeadline: getLaunchHeadline(settings),
    practiceLaunchStatement: getPracticeLaunchStatement(settings),
    practiceLaunchSummary: getPracticeLaunchSummary(settings),
    visitButtonLabel: getVisitButtonLabel(settings),
  };
}

/** The same phrases from the built-in settings, for search text and other build-time files. */
export const {
  practiceAddress, practiceMapsUrl, practicePhoneHref, anyStageOpen, clinicStage, careTypes, visitTypes,
  launchHeadline, practiceLaunchStatement, practiceLaunchSummary, visitButtonLabel,
} = getPracticeFacts();
