import { PDFDocument, StandardFonts, type PDFFont, grayscale, rgb } from "pdf-lib";
import { issuedSealSchema, matchesSealOrigin, type IssuedSeal } from "../../../../supabase/functions/prescription-verification/contract.ts";
import { localArtwork, drawPracticeSeal, drawVerificationCode, type SealArtwork } from "./seal-graphics.ts";
import { denverCalendarDay } from "../care-reminders/date-tools.ts";
import { nativePrescriptionArtifactSchema } from "../prescriptions/prescription-api.ts";
import type { NativePrescriptionPrintV4 } from "../../../../supabase/functions/_shared/native-return-reconciliation.ts";
import { nativePrescriptionInstantMicros } from "../../../../supabase/functions/_shared/native-prescription-renderer.ts";
import { normalizePhone, type PharmacyRoute } from "./model.ts";

// Originals are for the signing veterinarian's paper handoff. Routine chart
// copies, release attachments and dispensing receipts keep their own formats.
export class PaperFormatError extends Error {}

function verifiedPaperOrder(route: PharmacyRoute, bundle: Pick<NativePrescriptionPrintV4, "prescription" | "status" | "dispense">) {
  const latest = route.events[0];
  const { status } = bundle;
  const signed = nativePrescriptionArtifactSchema.parse(bundle.prescription);
  const checkedDay = denverCalendarDay(status.checked_at);
  if (route.state !== "active" || !route.signer_eligible || route.blocked_by || latest?.stage !== "in_progress"
    || latest.destination.method !== "paper" || latest.actor_id !== route.actor_id
    || signed.fulfillment_mode !== "external_pharmacy" || signed.prescriber.user_id !== route.actor_id
    || signed.signature_name !== signed.prescriber.name || bundle.dispense !== null
    || status.state !== "active" || status.replacement_id !== null || status.reason !== null
    || signed.patient.id !== route.pet_id || signed.household.id !== route.client_id
    || signed.authorization_id !== route.authorization_id || signed.authorization_hash !== route.authorization_hash
    || status.authorization_id !== signed.authorization_id || status.authorization_hash !== signed.authorization_hash
    || latest.authorization_id !== signed.authorization_id || latest.authorization_hash !== signed.authorization_hash
    || checkedDay < signed.starts_on || checkedDay > signed.expires_on
    || nativePrescriptionInstantMicros(status.checked_at) < nativePrescriptionInstantMicros(signed.signed_at)
    || JSON.stringify(signed) !== JSON.stringify(nativePrescriptionArtifactSchema.parse(route.artifact))) {
    throw new Error("Refresh the signed order and handoff before printing.");
  }
  const doctor = signed.prescriber;
  if (!/^(CO|Colorado)$/i.test(doctor.license_state) || !doctor.license_number.trim()
      || !/^[2-9]\d{2}[2-9]\d{6}$/.test(normalizePhone(doctor.practice_phone ?? ""))) {
    throw new PaperFormatError("Check the Colorado license and practice phone on the signed order before printing.");
  }
  return signed;
}

// Never elide directions, split a word such as a decimal dose, or move the
// signature onto a separate sheet. Unsupported text needs a manual original.
const cannotFit = "The full signed text won’t fit safely on one page. Use the practice’s written prescription pad.";
function linesFor(text: string, font: PDFFont, size: number, width: number) {
  const lines: string[] = [];
  const fits = (line: string) => font.widthOfTextAtSize(line, size) <= width;
  for (const paragraph of text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n")) {
    let line = "";
    for (const part of paragraph.match(/ +|[^ ]+/g) ?? []) {
      if (fits(line + part)) line += part;
      else {
        if (!fits(part)) throw new PaperFormatError(cannotFit);
        lines.push(line.trimEnd());
        line = part.trimStart();
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

interface PaperBundle extends Pick<NativePrescriptionPrintV4, "prescription" | "status" | "dispense"> {}

async function composeOriginal(route: PharmacyRoute, bundle: PaperBundle, artwork: SealArtwork) {
  const a = verifiedPaperOrder(route, bundle);
  const doctor = a.prescriber;
  const pdf = await PDFDocument.create();
  pdf.setTitle("Veterinary prescription for handwritten signature");
  pdf.setCreator("Living Room Vet");
  const page = pdf.addPage([612, 792]);
  const plain = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const title = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const glyphs = new Set(plain.getCharacterSet());
  const margin = 44, edge = page.getWidth() - margin, width = edge - margin;
  const ink = grayscale(0.1), secondary = grayscale(0.28), line = grayscale(0.56);
  const forest = rgb(34 / 255, 73 / 255, 46 / 255);
  let y = page.getHeight() - margin;
  const text = (s: string, x: number, baseline: number, font: PDFFont, size: number, color: typeof ink | typeof forest = ink) =>
    page.drawText(s, { x, y: baseline, font, size, color });
  const rule = (y: number, x = margin, end = edge, heavy = false) =>
    page.drawLine({ start: { x, y }, end: { x: end, y }, thickness: heavy ? 1.6 : 0.6, color: heavy ? ink : line });
  const block = (s: string, x: number, box: number, font: PDFFont, size: number) => {
    if ([...s].some(c => !/^[\n\r\t]$/.test(c) && !glyphs.has(c.codePointAt(0)!))) {
      throw new PaperFormatError("This order contains characters the PDF cannot reproduce. Use the written prescription pad.");
    }
    for (const part of linesFor(s, font, size, box)) {
      if (y < 198) throw new PaperFormatError(cannotFit);
      if (part) text(part, x, y, font, size);
      y -= size + 4;
    }
  };
  const field = (label: string, value: string, strong = false) => {
    text(label, margin, y, bold, 10, secondary);
    block(value, margin + 103, width - 103, strong ? bold : plain, strong ? 13 : 11.5);
    y -= 7;
  };

  drawPracticeSeal(page, bold, artwork);
  text("Veterinary prescription", 130, y - 13, title, 23, forest);
  text("DATE WRITTEN", edge - 91, y + 2, bold, 9, secondary);
  text(denverCalendarDay(a.signed_at), edge - 91, y - 15, bold, 13);
  y -= 36;
  block(doctor.practice_name, 130, edge - 130, bold, 13);
  block(doctor.practice_address, 130, edge - 130, plain, 11);
  block("Phone  " + doctor.practice_phone, 130, edge - 130, plain, 11);
  y -= 2;
  rule(y, margin, edge, true);
  y -= 23;
  field("Animal", a.patient.name + "  /  " + a.patient.species, true);
  field("Owner", a.household.name);
  if (a.household.address.trim()) field("Owner address", a.household.address);
  rule(y + 1);
  y -= 23;
  field("Medication", a.medication.name, true);
  field("Strength", a.medication.strength);
  field("Form", a.medication.form);
  field("Route", a.medication.route);
  field("Quantity per fill", a.quantity_per_fill + " " + a.unit, true);
  field("Refills", String(a.refills_authorized));
  field("Directions", a.medication.directions);
  field("Valid dates", a.starts_on + "  through  " + a.expires_on);
  rule(y + 2);
  y -= 20;
  field("Veterinarian", doctor.name, true);
  field("License", doctor.license_state + " " + doctor.license_number);

  rule(166, margin, 387, true);
  rule(166, 412, edge, true);
  text("Veterinarian’s original handwritten signature", margin, 150, bold, 10);
  text("Date signed", 412, 150, bold, 10);
  rule(137);
  const host = new URL(artwork.origin).host + "/rx";
  if (bold.widthOfTextAtSize(host, 10) > 308) throw new PaperFormatError("Check the verification website address.");
  text("VERIFY AT", 151, 118, bold, 9, secondary);
  text(host, 212, 118, bold, 10, forest);
  text("Scan the QR, check the website address and enter this code.", 151, 101, plain, 10.5);
  text("Compare the details and handwritten signature. If in doubt, call the practice.", 151, 58, plain, 10);
  text("Order reference    " + a.authorization_id, 151, 41, plain, 9.5, secondary);
  return { pdf, page, bold, forest };
}

// Validate every field and load the local assets before a replacement can
// invalidate a previous original. The unsigned layout never leaves this module.
export async function preflightPaperPrescription(route: PharmacyRoute, bundle: PaperBundle, artwork?: SealArtwork) {
  await composeOriginal(route, bundle, artwork ?? await localArtwork());
}

export async function createPaperPrescription(route: PharmacyRoute, bundle: PaperBundle,
  issued: IssuedSeal, artwork?: SealArtwork) {
  const art = artwork ?? await localArtwork();
  const { status, url, code } = issuedSealSchema.parse(issued);
  if (status.actor_id !== route.actor_id || status.authorization_id !== route.authorization_id ||
      status.seal.event_id !== route.events[0]?.id || !matchesSealOrigin(url, art.origin) ||
      nativePrescriptionInstantMicros(status.seal.issued_at) < nativePrescriptionInstantMicros(route.artifact.signed_at) ||
      denverCalendarDay(status.seal.issued_at) < route.artifact.starts_on ||
      denverCalendarDay(status.seal.issued_at) > route.artifact.expires_on) {
    throw new Error("The verification seal does not match the signed order.");
  }
  const { pdf, page, bold, forest } = await composeOriginal(route, bundle, art);
  await drawVerificationCode(page, url);
  page.drawText(code.slice(0, 5) + "  " + code.slice(5), { x: 151, y: 76, font: bold, size: 19, color: forest });
  page.drawText("Seal ID  " + status.seal.id.slice(0, 8).toUpperCase(),
    { x: 429, y: 79, font: bold, size: 10.5, color: forest });
  return pdf.save();
}
