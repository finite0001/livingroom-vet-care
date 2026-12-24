/**
 * How a typed phone number becomes the saved form (+13035550100).
 * Plain functions with no app imports, so staff and public forms can share them.
 */
const SEPARATORS = /[ ().-]/g;

/** Saved form of a number that already has its country code, else null. */
export function internationalPhone(value: string): string | null {
  const compact = value.trim().replace(SEPARATORS, "");
  return /^\+[1-9][0-9]{7,14}$/.test(compact) ? compact : null;
}

/** Accepts a US number with or without its 1; other countries need "+" and the code. */
export function phoneFromEntry(value: string): string | null {
  const compact = value.trim().replace(SEPARATORS, "");
  const us = /^1?([2-9][0-9]{9})$/.exec(compact);
  return us ? `+1${us[1]}` : internationalPhone(value);
}
