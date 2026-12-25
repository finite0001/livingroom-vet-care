/**
 * New visit notes and addenda have no id until the server saves them. When a reply is
 * lost, look for the record before sending again, so a retry does not add a second one.
 * The text stays in memory only.
 */
interface SavedText {
  id: string;
  created_by: string | null;
}

/** What was sent, and which records already existed then. */
export interface UnconfirmedSave<Text> {
  text: Text;
  known: ReadonlySet<string>;
}
export function sendingNew<Text>(text: Text, existing: readonly { id: string }[]): UnconfirmedSave<Text> {
  return { text, known: new Set(existing.map(({ id }) => id)) };
}

/** The record an unconfirmed save created, or undefined when it did not get through. */
export function findSaved<Text extends object, Row extends SavedText & Record<keyof Text, unknown>>(
  sent: UnconfirmedSave<Text>, rows: readonly Row[], actorId: string,
): Row | undefined {
  const same = (key: string, a: unknown, b: unknown) =>
    key.endsWith("_at") ? Date.parse(String(a)) === Date.parse(String(b)) : a === b;
  return rows.find((row) => row.created_by === actorId && !sent.known.has(row.id)
    && Object.entries(sent.text).every(([key, value]) => same(key, value, row[key as keyof Row])));
}
