/**
 * The only place for our 988 wording and the check that decides when to show it.
 * The check runs in the browser. It never blocks, changes or reports a message.
 */
export const crisisSupport = {
  grief: "Losing a pet, or facing a hard decision about one, can hurt deeply.",
  concern: "We're sorry you're hurting. Please don't wait for our reply.",
  help: "If you're thinking about harming yourself, or need someone to talk to, 988 is free, confidential and open 24 hours a day.",
  danger: "If you're in immediate danger, call 911.",
  callHref: "tel:988",
  textHref: "sms:988",
} as const;

// First-person wording only. The database marks texts and emails with the same wording
// (message_mentions_self_harm); a change here needs a migration there. People writing to a veterinarian also describe a pet that
// is dying, being put to sleep, or hurting itself, and those must not match.
const selfHarmWording = [
  /\bsuicid(?:e|al)\b/,
  /\bself[- ]harm(?:ing)?\b/,
  /\bkill(?:ing)? myself\b/,
  /\bharm(?:ing)? myself\b/,
  /\b(?:want|wanna|going|gonna|thinking (?:about|of)|thoughts of) (?:to )?hurt(?:ing)? myself\b/,
  /\b(?:end|ending|take|taking) my (?:own )?life\b(?! (?:jacket|vest))/,
  /\bi (?:\w+ ){0,2}(?:want|wanna|wish) (?:to )?die\b(?! my hair)/,
  /\bi wish i (?:was|were) dead\b/,
  /\bi(?:'d| would|'m| am) (?:\w+ )?better off dead\b/,
  /\bbetter off without me\b/,
  /\bi (?:\w+ ){0,2}(?:don't|dont|do not) want to (?:live|be alive|wake up|be here anymore)\b/,
  /\bi(?: have|'ve got|'ve| got) (?:no reason|nothing) (?:left )?to live\b/,
  /\bi (?:can't|cant|cannot|can not) go on (?:living|without)\b/,
];

export function mentionsSelfHarm(text: string): boolean {
  const plain = text.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ");
  return selfHarmWording.some((pattern) => pattern.test(plain));
}

/** Procedures where grief support belongs beside the form. */
export const isEndOfLifeProcedure = (procedureName: string) => /euthan|end[- ]of[- ]life/i.test(procedureName);
