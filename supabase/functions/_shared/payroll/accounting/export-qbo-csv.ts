// QuickBooks Online journal-entry import file (CSV). Pure: returns text.
//
// Columns follow Intuit's "Import journal entries" help article:
// Journal No., Journal Date, Account Name, Description, Debits, Credits.
// The import screen lets the person match columns by hand, so the header
// wording is a default, not a fixed format. Sub-accounts are "Parent:Sub".
// Rows that share a journal number form one entry.

import type { DateStyle } from "./money.ts";
import { csvAmount, csvCell, csvFile, formatDate } from "./money.ts";
import { assertBalanced } from "./journal.ts";
import type { JournalEntry } from "./types.ts";
import { PostingBlockedError } from "./types.ts";

/** Line limit per file from an Intuit accountant article. Not re-confirmed; set it lower if imports fail. */
export const QBO_CSV_MAX_LINES = 1000;

export const QBO_CSV_HEADERS = ["Journal No.", "Journal Date", "Account Name", "Description", "Debits", "Credits"];

export interface QboCsvOptions {
  /** How dates are written. The import screen asks which style the file uses. */
  dateStyle?: DateStyle;
  /** Adds a Memo column holding each entry's memo. Off by default. */
  includeMemo?: boolean;
  /** Adds a Location column. Needs location tracking turned on. */
  location?: string;
  /** Adds a Class column, by posting role. Needs class tracking turned on. */
  classByRole?: Record<string, string>;
  maxLines?: number;
}

export function qboJournalCsv(entries: JournalEntry[], options: QboCsvOptions = {}): string {
  const dateStyle = options.dateStyle ?? "MM/DD/YYYY";
  const header = [...QBO_CSV_HEADERS];
  if (options.includeMemo) header.push("Memo");
  if (options.location !== undefined) header.push("Location");
  if (options.classByRole !== undefined) header.push("Class");

  const seen = new Set<string>();
  const rows: string[][] = [header.map((name) => csvCell(name))];
  for (const entry of entries) {
    assertBalanced(entry);
    if (seen.has(entry.docNumber)) {
      throw new PostingBlockedError("DUPLICATE_DOC_NUMBER", `Entry ${entry.docNumber} is in this file twice.`);
    }
    seen.add(entry.docNumber);
    for (const line of entry.lines) {
      const row = [
        csvCell(entry.docNumber),
        csvCell(formatDate(entry.date, dateStyle)),
        csvCell(line.account.name),
        csvCell(line.description),
        csvAmount(line.debitCents),
        csvAmount(line.creditCents),
      ];
      if (options.includeMemo) row.push(csvCell(entry.memo));
      if (options.location !== undefined) row.push(csvCell(options.location));
      if (options.classByRole !== undefined) row.push(csvCell(options.classByRole[line.role] ?? ""));
      rows.push(row);
    }
  }
  const lineCount = rows.length - 1;
  if (lineCount === 0) throw new PostingBlockedError("EMPTY_FILE", "There is nothing to export.");
  if (lineCount > (options.maxLines ?? QBO_CSV_MAX_LINES)) {
    throw new PostingBlockedError(
      "FILE_TOO_LONG",
      `This file would have ${lineCount} lines. Export fewer entries at a time.`,
    );
  }
  return csvFile(rows);
}
