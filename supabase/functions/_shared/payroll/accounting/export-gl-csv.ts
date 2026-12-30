// Generic general-ledger CSV for any accounting system. Pure: returns text.
// ISO dates, one row per journal line, with the trail back to the source.

import { csvAmount, csvCell, csvFile } from "./money.ts";
import { assertBalanced } from "./journal.ts";
import type { JournalEntry } from "./types.ts";

export const GL_CSV_HEADERS = [
  "Document No",
  "Date",
  "Entry Type",
  "Account",
  "Account Type",
  "Description",
  "Debit",
  "Credit",
  "Memo",
  "Source Type",
  "Source Id",
  "Version",
  "Reverses",
  "Replaces",
];

export function generalLedgerCsv(entries: JournalEntry[]): string {
  const rows: string[][] = [GL_CSV_HEADERS.map((name) => csvCell(name))];
  for (const entry of entries) {
    assertBalanced(entry);
    for (const line of entry.lines) {
      rows.push([
        csvCell(entry.docNumber),
        csvCell(entry.date),
        csvCell(entry.kind),
        csvCell(line.account.name),
        csvCell(line.account.type),
        csvCell(line.description),
        csvAmount(line.debitCents),
        csvAmount(line.creditCents),
        csvCell(entry.memo),
        csvCell(entry.sourceType),
        csvCell(entry.sourceId),
        String(entry.version),
        csvCell(entry.reverses),
        csvCell(entry.replaces),
      ]);
    }
  }
  return csvFile(rows);
}
