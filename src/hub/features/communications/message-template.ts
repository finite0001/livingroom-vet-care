const blank = /\{\{.*?\}\}/g;

export interface TemplateDetails {
  clientFirstName?: string | null;
}

interface TemplateBlank {
  name: string;
  /** What the app fills in by itself. Leave out when staff must type it. */
  fill?: { from: string; value: (details: TemplateDetails) => string | null | undefined };
}

/**
 * The one list of blanks a message template can use. The Templates page explains
 * it and every composer fills from it, so add or change a blank here only.
 */
export const templateBlanks: TemplateBlank[] = [
  { name: "client_name", fill: { from: "the client's first name", value: (details) => details.clientFirstName } },
  { name: "pet_name" },
  { name: "date" },
];

const token = (name: string) => `{{${name}}}`;
const joinWords = (words: string[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;

/** Fills the blanks we know. Anything else stays visible for staff to finish. */
export function fillTemplate(text: string, details: TemplateDetails): string {
  return templateBlanks.reduce((filled, { name, fill }) => {
    const value = fill?.value(details)?.trim();
    return value ? filled.replace(new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`, "gi"), () => value) : filled;
  }, text);
}

/** How the Templates page explains the blanks. */
export const templateBlanksHelp = [
  ...templateBlanks.flatMap(({ name, fill }) => (fill ? [`${token(name)} fills in ${fill.from}.`] : [])),
  `Fill in ${joinWords(templateBlanks.filter((item) => !item.fill).map(({ name }) => token(name)))} yourself before sending.`,
].join(" ");

/** Adds text below what is already typed. Nothing typed is ever replaced. */
export function appendToDraft(typed: string, added: string): string {
  return typed.trim() ? `${typed.trimEnd()}\n\n${added}` : added;
}

export function unfilledBlanks(...parts: string[]): string[] {
  return [...new Set(parts.flatMap((part) => part.match(blank) ?? []))];
}

/** Null when the message is ready to send. */
export function blanksMessage(...parts: string[]): string | null {
  const blanks = unfilledBlanks(...parts);
  if (!blanks.length) return null;
  return `Fill in ${joinWords(blanks)} before sending.`;
}
