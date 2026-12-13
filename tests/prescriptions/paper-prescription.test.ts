import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodePDFRawStream, PDFDocument, PDFRawStream } from "pdf-lib";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import { createPaperPrescription, PaperFormatError, preflightPaperPrescription } from "../../src/hub/features/pharmacy/paper-prescription.ts";
import { availableActions, destinationSchema, initialFields, parseRoute, stageLabel, validateFields } from "../../src/hub/features/pharmacy/model.ts";
import { addEvent, cvs, orderFixture, ownerPaper, vetsource } from "./pharmacy-fixture.ts";
import { actor, id } from "./fulfillment-fixture.ts";
import type { IssuedSeal } from "../../supabase/functions/prescription-verification/contract.ts";
import { prepareArtwork } from "../../src/hub/features/pharmacy/seal-graphics.ts";
import { printedSeal, testArtwork, testResources } from "./seal-fixture.ts";

const artwork = testArtwork();

test("the seal requires both the reviewed practice logo and the local QR encoder", async () => {
  for (const asset of ["mark", "writer"] as const) {
    const bytes = testResources();
    bytes[asset][0] ^= 1;
    await assert.rejects(prepareArtwork(bytes), /could not be verified/);
  }
  assert.equal((await artwork).paths.length, 14);
});

async function render(route: Parameters<typeof createPaperPrescription>[0],
  bundle: Parameters<typeof createPaperPrescription>[1], issued: IssuedSeal = printedSeal(route)) {
  return createPaperPrescription(route, bundle, issued, await artwork);
}

function reviewed() {
  const route = orderFixture();
  addEvent(route, "prepared", ownerPaper);
  addEvent(route, "in_progress", ownerPaper);
  const status = {
    authorization_id: route.authorization_id, authorization_hash: route.authorization_hash, checked_at: "2026-10-17T18:30:00Z",
    state: "active" as const, reason: null, replacement_id: null,
  };
  return { route, bundle: { prescription: route.artifact, status, dispense: null } };
}

test("a paper original for the owner requires no store, accepts no contact override and records no pharmacy fill", () => {
  const { route } = reviewed();
  assert.deepEqual(validateFields(initialFields(ownerPaper), route.portals).data, ownerPaper);
  for (const change of [{ name: "Unknown" }, { address: "Street" }, { phone: "3035550101" }, { fax: "3035550111" },
    { method: "portal" }, { method: "external_erx" }, { portal_revision: 1 }, { service: "Unreviewed" }]) {
    assert.throws(() => destinationSchema.parse({ ...ownerPaper, ...change }));
  }
  assert.deepEqual(parseRoute(route, actor, route), route);
  assert.equal(parseRoute({ ...route, previous_destination: ownerPaper }, actor, route).previous_destination, null);
  addEvent(route, "submitted", ownerPaper, "Handed to test owner, 9 am");
  assert.equal(stageLabel("submitted", "owner"), "Original given to owner");
  assert.deepEqual(availableActions(route), ["received", "declined"]);
  assert.deepEqual(parseRoute(route, actor, route), route);
});

test("a checked order produces one letter-sized, unsigned PDF without changing order history", async () => {
  const { route, bundle } = reviewed();
  bundle.prescription.medication.directions = "Sample instructions with ½, µ and é.\nSecond line.";
  const before = structuredClone(route);
  await preflightPaperPrescription(route, bundle, await artwork);
  const data = await render(route, bundle);
  assert.deepEqual(route, before);
  const pdf = await PDFDocument.load(data);
  assert.equal(pdf.getTitle(), "Veterinary prescription for handwritten signature");
  assert.equal(pdf.getPageCount(), 1);
  assert.deepEqual(pdf.getPage(0).getSize(), { width: 612, height: 792 });
  assert.equal(pdf.getForm().getFields().length, 0);
});

test("the printed vector symbol decodes to the issued link and leaves the paper code separate", async () => {
  const { route, bundle } = reviewed();
  const issued = printedSeal(route);
  const pdf = await PDFDocument.load(await render(route, bundle, issued));
  const stream = pdf.context.lookup(pdf.getPage(0).node.Contents()!.get(0));
  assert.ok(stream instanceof PDFRawStream);
  const content = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
  // Read back the black, one-module-high rectangles from the finished PDF.
  // This exercises the writer's polarity and vector conversion, including the
  // margin on the page, without needing a platform PDF viewer or camera in CI.
  const section = content.slice(content.lastIndexOf("\nq\n", content.lastIndexOf("\n0 g\n")));
  const transform = section.match(/1 0 0 1 ([\d.]+) ([\d.]+) cm\n1 0 0 1 0 0 cm\n([\d.]+) 0 0 -\3 0 0 cm\n0 g/);
  assert.ok(transform);
  const [, left, top, scale] = transform.map(Number);
  const runs = [...section.matchAll(/(\d+) (\d+) m\n(\d+) \2 l\n\3 (\d+) l\n\1 \4 l\nh/g)];
  const modules = Math.max(...runs.map(run => Number(run[3])));
  assert.ok(modules >= 21 && modules <= 73);
  assert.ok(Math.abs(left - 36 - 4 * scale) < 1e-6 && Math.abs(133 - top - 4 * scale) < 1e-6);
  assert.ok(Math.abs((modules + 8) * scale - 102) < 1e-6);
  const width = (modules + 8) * 4;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const run of runs) {
    const [, start, row, end, bottom] = run.map(Number);
    assert.ok(start < end && end <= modules && bottom <= modules && bottom === row + 1);
    for (let y = row * 4; y < bottom * 4; y++) for (let x = start * 4; x < end * 4; x++) {
      const pixel = ((y + 16) * width + x + 16) * 4;
      data.fill(0, pixel, pixel + 3);
    }
  }
  const wasmBinary = new Uint8Array(readFileSync(new URL(import.meta.resolve("zxing-wasm/reader/zxing_reader.wasm"))));
  await prepareZXingModule({ overrides: { wasmBinary, locateFile: () => "about:blank" }, fireImmediately: true });
  const result = await readBarcodes({ width, height: width, data, colorSpace: "srgb" }, { formats: ["QRCode"] });
  assert.deepEqual(result.map(r => [r.isValid, r.ecLevel, r.text]), [[true, "Q", issued.url]]);
  const digits = Buffer.from(issued.code.slice(0, 5) + "  " + issued.code.slice(5)).toString("hex");
  assert.ok(content.includes("<" + digits + "> Tj"));
});

test("only the original eligible signer with the exact current noncontrolled paper handoff can produce that PDF", async () => {
  const { route, bundle } = reviewed();
  const [head] = route.events;
  for (const change of [
    { actor_id: id(82) }, { signer_eligible: false }, { blocked_by: id(82) }, { state: "future" as const },
    { state: "cancelled" as const }, { state: "inactive" as const }, { state: "replaced" as const },
    { state: "expired" as const }, { client_id: id(82) }, { pet_id: id(82) }, { authorization_id: id(82) },
    { events: route.events.slice(1) }, { events: [] }, { events: [{ ...head, destination: cvs }] },
    { events: [{ ...head, destination: vetsource }] }, { events: [{ ...head, actor_id: id(52) }] },
    { events: [{ ...head, authorization_id: id(82) }] },
  ]) await assert.rejects(render({ ...route, ...change }, bundle));
  await assert.rejects(render(route, { ...bundle,
    prescription: { ...bundle.prescription, medication: { ...bundle.prescription.medication, directions: "Altered" } },
  }));
  for (const change of [
    { authorization_id: id(82) }, { authorization_hash: "1".repeat(64) }, { state: "cancelled" as const },
    { checked_at: "2026-08-12T12:00:00Z" }, { checked_at: "2027-10-01T06:00:00Z" },
  ]) await assert.rejects(render(route, { ...bundle, status: { ...bundle.status, ...change } }));
  // Valid through the end of the Denver date, even after UTC midnight.
  await render(route, { ...bundle, status: { ...bundle.status, checked_at: "2027-10-01T05:59:59Z" } });
  bundle.prescription.starts_on = "2026-10-18";
  await assert.rejects(render(route, bundle));
});

test("the paper path stops instead of silently losing credentials, characters or part of a long direction", async () => {
  for (const change of [{ practice_phone: null }, { practice_phone: "12345" }, { license_state: "WY" }]) {
    const { route, bundle } = reviewed();
    Object.assign(route.artifact.prescriber, change);
    await assert.rejects(render(route, bundle), PaperFormatError);
  }
  for (const directions of ["X".repeat(290), Array(80).fill("An extra line.").join("\n"), "Instructions \u03b2"]) {
    const { route, bundle } = reviewed();
    route.artifact.medication.directions = directions;
    await assert.rejects(render(route, bundle), PaperFormatError);
  }
});

test("download binds the issue receipt to the signing session, order, current event and practice website", async () => {
  const { route, bundle } = reviewed();
  const issued = printedSeal(route);
  const status = issued.status;
  const seal = status.seal;
  for (const invalid of [
    { ...issued, url: issued.url.replace("thelivingroom.vet", "example.invalid") },
    { ...issued, url: issued.url.replace("/rx#", "/rx?") },
    { ...issued, url: issued.url + "4" }, { ...issued, code: "12345" },
    { ...issued, status: { ...status, actor_id: id(831) } },
    { ...issued, status: { ...status, authorization_id: id(832) } },
    ...[{ event_id: id(833) }, { issued_at: "2027-12-25T01:00:00Z" }, { issued_at: "2025-12-01T01:00:00Z" },
      { revoked_at: "2026-12-30T18:32:00Z" }, { check_count: 1, last_checked_at: "2026-10-17T18:30:02Z" }]
      .map(change => ({ ...issued, status: { ...status, seal: { ...seal, ...change } } })),
  ]) await assert.rejects(render(route, bundle, invalid));
});
