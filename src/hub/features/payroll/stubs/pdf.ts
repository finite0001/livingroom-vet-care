import { PDFDocument, StandardFonts, type PDFFont } from "pdf-lib";
import { money, shortDay } from "../model.ts";
import type { Statement, StatementLine, StubNames, StubRow } from "./model.ts";
import { stubNotice } from "./model.ts";

/** A letter-size pay statement with everything the screen shows. */
export async function renderStubPdf(stub: StubRow, statement: Statement, names: StubNames): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([612, 792]);
  let y = 744;
  // The built-in PDF fonts only hold Latin letters; anything else becomes "?".
  const safe = (text: string) => text.replace(/[^\x20-\x7e\xa0-\xff–]/g, "?");
  const text = (value: string, x: number, f: PDFFont = font, size = 10) => page.drawText(safe(value), { x, y, size, font: f });
  const right = (value: string, edge: number, f: PDFFont = font) => text(value, edge - f.widthOfTextAtSize(safe(value), 10), f);
  const down = (by = 15) => {
    y -= by;
    if (y < 48) {
      page = pdf.addPage([612, 792]);
      y = 744;
    }
  };
  const line = (l: StatementLine, f: PDFFont = font) => {
    text(l.label, 48, f);
    if (l.hours !== null) right(`${l.hours} h`, 372, f);
    right(money(l.cents), 470, f);
    right(money(l.ytdCents), 564, f);
    down();
    if (l.rates) {
      text(l.rates.map((r) => `${r.hours} h at ${money(r.rateCents)}`).join(", "), 60, font, 9);
      down(13);
    }
  };
  const section = (title: string, lines: StatementLine[]) => {
    if (lines.length === 0) return;
    down(6);
    text(title, 48, bold);
    right("This pay", 470, bold);
    right("This year", 564, bold);
    down();
    lines.forEach((l) => line(l));
  };

  text("Pay statement", 48, bold, 16);
  down(22);
  text(names.employer, 48, bold);
  down();
  text(names.employerAddress, 48);
  down(20);
  text(`Employee: ${names.employee}`, 48);
  down();
  text(`Pay period: ${shortDay(stub.content.periodStart)} to ${shortDay(stub.content.periodEnd)}, ${stub.content.periodEnd.slice(0, 4)}`, 48);
  down();
  text(`Payday: ${shortDay(stub.payday)}, ${stub.payday.slice(0, 4)}`, 48);
  down();
  text(`Total hours worked: ${statement.hoursWorked ?? "not recorded (salary)"}`, 48);
  down();
  if (statement.regularRateCents !== null) {
    text(`Regular rate: ${money(statement.regularRateCents)} an hour`, 48);
    down();
  }
  const notice = stubNotice(stub);
  if (notice) {
    text(notice, 48, bold);
    down();
  }
  section("Earnings", statement.earnings);
  line(statement.gross, bold);
  section("Taxes", statement.taxes);
  section("Deductions", statement.deductions);
  down(6);
  if (statement.reimbursements.cents !== 0 || statement.reimbursements.ytdCents !== 0) line(statement.reimbursements);
  line(statement.net, bold);
  return pdf.save();
}
