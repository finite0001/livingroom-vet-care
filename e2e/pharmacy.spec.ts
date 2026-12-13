import { expect, test, type Page } from "@playwright/test";
import { mockPharmacy } from "./fixtures/pharmacy";
import { addEvent, cvs, ownerPaper, vetcove, vetsource } from "../tests/prescriptions/pharmacy-fixture";
import { PDFDocument } from "pdf-lib";
import { readFile } from "node:fs/promises";
import { pharmacyBase, pharmacyPath, resources, type Target } from "../src/hub/features/pharmacy/model";

const path = (r: Target) => pharmacyPath(r.authorization_id, r.pet_id, r.client_id);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const fits = async (page: Page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
};
async function review(page: Page, label: string, classify = false) {
  await expect(button(page, "Review details")).toBeDisabled();
  if (classify) await page.getByLabel(/I verified this is a noncontrolled/).check();
  await page.getByRole("checkbox").last().check();
  await button(page, "Review details").click();
  await button(page, label).click();
}
async function chooseVetsource(page: Page) {
  await button(page, "Choose pharmacy").click();
  await button(page, "Vetsource").click();
  await expect(button(page, "Vetcove")).toHaveCount(0);
  await review(page, "Save pharmacy");
}

test("signed order to Vetsource, submission and pharmacy reply are three distinct actions", async ({ page }) => {
  const state = await mockPharmacy(page);
  state.order.portals.vetsource = { enabled: true, revision: 1 };
  await page.goto(pharmacyBase);
  await page.getByRole("link", { name: /^Review order/ }).click();
  await expect(page).toHaveURL(new RegExp("order=" + state.order.authorization_id));
  await chooseVetsource(page);
  await expect(button(page, "Open Vetsource")).toHaveCount(0);
  await button(page, "Start handoff").click();
  await page.getByLabel(/I verified this patient/).check();
  await expect(button(page, "Review details")).toBeDisabled();
  await review(page, "Start handoff", true);
  await button(page, "Review handoff details").click();
  await expect(page.getByText("Reviewed address")).toBeVisible();
  const opened = page.waitForEvent("popup");
  await button(page, "Open Vetsource").click();
  const tab = await opened;
  await expect(tab).toHaveTitle("Local practice portal");
  expect(await tab.evaluate(() => window.opener === null)).toBe(true);
  expect(state.launches).toEqual([{ url: resources.vetsource, method: "GET", referrer: null }]);
  await tab.close();
  expect(state.writes).toEqual(["prepared", "in_progress"]);
  await button(page, "Record submission").click();
  await page.getByLabel("Submission reference or handoff details").fill("Synthetic submission number");
  await review(page, "Record submission");
  await expect(page.getByRole("heading", { name: "Awaiting pharmacy reply" })).toBeVisible();
  await expect(button(page, "Start handoff")).toHaveCount(0);
  await button(page, "Confirm receipt").click();
  await page.getByLabel("Pharmacy confirmation or contact").fill("Synthetic confirmation");
  await review(page, "Confirm receipt");
  await expect(page.getByRole("heading", { name: "Pharmacy receipt confirmed" })).toBeVisible();
  await expect(button(page, "Choose pharmacy")).toHaveCount(0);
  expect(state.writes).toEqual(["prepared", "in_progress", "submitted", "received"]);
  expect(state.outside).toEqual([]);
});

test("staff can verify a specific CVS but cannot submit, even after a lost save response", async ({ page }) => {
  const state = await mockPharmacy(page, false);
  state.loseSave = true;
  await page.setViewportSize({ width: 360, height: 820 });
  await page.goto(path(state.order));
  await button(page, "Choose pharmacy").click();
  await button(page, "CVS").click();
  await expect(page.getByRole("link", { name: "Find a CVS location" })).toHaveAttribute("href", resources.cvs);
  await page.getByLabel(/Street address/).fill(cvs.address!);
  await page.getByLabel("Pharmacy phone").fill("(303) 555-0100");
  await page.getByLabel(/How will the order/).selectOption("fax");
  await page.getByLabel(/I confirmed the client/).check();
  await button(page, "Review details").click();
  await expect(page.getByText(/Use 10-digit US numbers/)).toBeVisible();
  await page.getByLabel("Verified pharmacy fax").fill("303-555-0101");
  await page.getByRole("link", { name: "All pharmacy orders" }).click();
  await button(page, "Keep editing").click();
  await fits(page);
  await review(page, "Save pharmacy");
  await button(page, "Recover original operation").click();
  await expect(page.getByText("Practice record updated.")).toBeVisible();
  await expect(button(page, "Start handoff")).toHaveCount(0);
  await expect(button(page, "Record earlier submission")).toHaveCount(0);
  expect(state.order.events[0].destination).toEqual(cvs);
  expect(state.writes).toEqual(["prepared"]);
  expect(state.outside).toEqual([]);
  await fits(page);
});

test("retail location changes clear the last destination, prior external submissions never open a new send", async ({ page }) => {
  const state = await mockPharmacy(page);
  state.order.previous_destination = cvs;
  await page.goto(path(state.order));
  await button(page, "Choose pharmacy").click();
  await button(page, "Use these details").click();
  await expect(page.getByLabel("Verified pharmacy fax")).toHaveValue("(303) 555-0101");
  await button(page, "Walgreens").click();
  await expect(page.getByLabel("Pharmacy phone")).toHaveValue("");
  await expect(page.getByLabel("Verified pharmacy fax")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Find a Walgreens location" })).toHaveAttribute("href", resources.walgreens);
  await page.getByLabel(/Street address/).fill("52 Example Street, Denver, CO 80202");
  await page.getByLabel("Pharmacy phone").fill("7205550120");
  await page.getByLabel(/How will the order/).selectOption("external_erx");
  await page.getByLabel(/Name of the practice/).fill("Test eRx");
  await review(page, "Save pharmacy");
  await button(page, "Record earlier submission").click();
  await page.getByLabel(/Submission reference/).fill("Test service reference");
  await review(page, "Record earlier submission", true);
  await expect(button(page, "Confirm receipt")).toBeVisible();
  expect(state.writes).toEqual(["prepared", "submitted"]);
  expect(state.outside).toEqual([]);
});

test("a cancelled handoff requires follow-up and a stale browser cannot reopen the working copy", async ({ page }) => {
  const state = await mockPharmacy(page);
  state.order.portals.vetsource = { enabled: true, revision: 1 };
  addEvent(state.order, "prepared");
  addEvent(state.order, "in_progress");
  await page.goto(path(state.order));
  await button(page, "Review handoff details").click();
  const portal = button(page, "Open Vetsource");
  await expect(portal).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(portal).toHaveCount(0);
  state.order.state = "cancelled";
  state.order.can_resolve = true;
  await button(page, "Review handoff details").click();
  await expect(page.getByText(/handoff could not be verified/)).toBeVisible();
  await expect(portal).toHaveCount(0);
  await button(page, "Refresh order").click();
  await expect(page.getByText(/Contact the pharmacy now/)).toBeVisible();
  await button(page, "Close follow-up").click();
  await page.getByLabel("Pharmacy contact and final outcome").fill("Verified cancellation number");
  await review(page, "Close follow-up");
  await expect(page.getByText("This order is closed to new submissions.")).toBeVisible();
  expect(state.writes).toEqual(["resolved"]);
  expect(state.outside).toEqual([]);
});

test("search and follow-up use the server queue, failed reads and stale writes never show success", async ({ page }) => {
  const state = await mockPharmacy(page);
  state.order.portals.vetsource = { enabled: true, revision: 1 };
  await page.goto(pharmacyBase);
  const input = page.getByRole("searchbox", { name: "Search pharmacy orders" });
  await input.fill(" missing ");
  await expect.poll(() => state.searches.at(-1)).toBe("open:missing");
  await input.fill("");
  await button(page, "Follow-up").click();
  await expect(page.getByText("No pharmacy orders need follow-up.")).toBeVisible();
  await button(page, "All").click();
  const reference = state.order.authorization_id.slice(0, 8);
  await input.fill(reference);
  await expect.poll(() => state.searches.at(-1)).toBe("all:" + reference);
  await expect(page.getByText("Order reference " + reference)).toBeVisible();
  state.failRead = true;
  await page.getByRole("link", { name: /^Review order/ }).click();
  await expect(page.getByText("Current pharmacy order could not be loaded.")).toBeVisible();
  state.failRead = false;
  await button(page, "Try again").click();
  state.stale = true;
  await chooseVetsource(page);
  await expect(page.getByText(/server rejected this operation/)).toBeVisible();
  await expect(page.getByText("Practice record updated.")).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test("a fax order copy requires a fresh check and does not mark anything submitted", async ({ page }) => {
  const state = await mockPharmacy(page);
  addEvent(state.order, "prepared", cvs);
  addEvent(state.order, "in_progress", cvs);
  await page.goto(path(state.order));
  await button(page, "Review handoff details").click();
  const opened = page.waitForEvent("popup");
  await button(page, "Print order copy").click();
  const copy = await opened;
  await expect(copy.getByText("Synthetic medication", { exact: false }).first()).toBeVisible();
  await copy.close();
  expect(state.printReads).toBe(1);
  expect(state.writes).toEqual([]);
  expect(state.outside).toEqual([]);
  expect(state.order.events[0].stage).toBe("in_progress");
});

test("both portals start off and the former pharmacy is blocked even through custom fields", async ({ page }) => {
  const state = await mockPharmacy(page);
  await page.goto(pharmacyBase);
  await expect(page.getByRole("link", { name: "Pharmacy settings" })).toHaveCount(0);
  await page.getByRole("link", { name: /^Review order/ }).click();
  await button(page, "Choose pharmacy").click();
  await expect(button(page, "CVS")).toBeVisible();
  await expect(button(page, "Walgreens")).toBeVisible();
  await expect(page.getByRole("button", { name: /vetsource|vetcove|chewy|practicehub/i })).toHaveCount(0);
  await expect(page.locator("a[href*=chewy], a[href*=vetcove], a[href*=vetsource]")).toHaveCount(0);
  await button(page, "Other pharmacy").click();
  await page.getByLabel("Pharmacy name").fill("Chewy Pharmacy");
  await page.getByLabel(/Street address/).fill(cvs.address!);
  await page.getByLabel("Pharmacy phone").fill(cvs.phone!);
  await page.getByLabel(/How will the order/).selectOption("phone");
  await page.getByLabel(/I confirmed the client/).check();
  await button(page, "Review details").click();
  await expect(page.getByText(/cannot be entered manually/)).toBeVisible();
  await page.getByLabel("Pharmacy name").fill("Example Pharmacy");
  await page.getByLabel(/How will the order/).selectOption("external_erx");
  await page.getByLabel(/Name of the practice/).fill("Practice Hub");
  await page.getByLabel(/I confirmed the client/).check();
  await button(page, "Review details").click();
  await expect(page.getByText(/cannot be entered manually/)).toBeVisible();
  expect(state.writes).toEqual([]);
  expect(state.launches).toEqual([]);
  expect(state.outside).toEqual([]);
});

test("administrator selects either portal independently, recovers a lost reply and can turn both off", async ({ page }) => {
  const state = await mockPharmacy(page, false, true);
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto(pharmacyBase);
  await page.getByRole("link", { name: "Pharmacy settings" }).click();
  const box = page.getByRole("region", { name: "Pharmacy portals" });
  await expect(box.getByText("Off", { exact: true })).toHaveCount(2);
  await expect(box.getByRole("link")).toHaveCount(0);
  await expect(box.getByText(/chewy|practicehub/i)).toHaveCount(0);
  await button(page, "Enable Vetsource").click();
  await box.getByRole("button", { name: "Cancel" }).click();
  expect(state.changes).toEqual([]);
  await button(page, "Enable Vetcove").click();
  state.loseChange = true;
  await button(page, "Confirm enable").click();
  await expect(button(page, "Disable Vetcove")).toBeVisible();
  await expect(button(page, "Enable Vetsource")).toBeVisible();
  await page.reload();
  await button(page, "Enable Vetsource").click();
  await button(page, "Confirm enable").click();
  await expect(box.getByText("On", { exact: true })).toHaveCount(2);
  await button(page, "Disable Vetcove").click();
  await button(page, "Confirm disable").click();
  await expect(button(page, "Enable Vetcove")).toBeVisible();
  state.settingConflict = true;
  await button(page, "Disable Vetsource").click();
  await button(page, "Confirm disable").click();
  await expect(box.getByText(/Portal settings changed/)).toBeVisible();
  await expect(button(page, "Disable Vetsource")).toBeVisible();
  state.settingConflict = false;
  await button(page, "Disable Vetsource").click();
  await button(page, "Confirm disable").click();
  await expect(box.getByText("Off", { exact: true })).toHaveCount(2);
  expect(state.changes).toEqual(["vetcove", "vetsource", "vetcove", "vetsource"]);
  expect(state.outside).toEqual([]);
  expect(state.writes).toEqual([]);
  expect(state.launches).toEqual([]);
  await fits(page);
});

test("staff cannot change portal access or open a prepared order on the veterinarian’s behalf", async ({ page }) => {
  const state = await mockPharmacy(page, false);
  state.order.portals.vetcove = { enabled: true, revision: 1 };
  await page.goto("/hub/settings#pharmacy-portals");
  await expect(page.getByRole("heading", { name: "Email signature" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Pharmacy portals" })).toHaveCount(0);
  expect(state.settingsReads).toBe(0);
  await page.goto(path(state.order));
  await button(page, "Choose pharmacy").click();
  await button(page, "Vetcove").click();
  await expect(button(page, "Vetsource")).toHaveCount(0);
  await review(page, "Save pharmacy");
  await expect(button(page, "Change pharmacy")).toBeVisible();
  await expect(button(page, "Start handoff")).toHaveCount(0);
  await expect(button(page, "Open Vetcove")).toHaveCount(0);
  expect(state.order.events[0].destination).toEqual(vetcove);
  expect(state.changes).toEqual([]);
  expect(state.launches).toEqual([]);
});

test("a stale preparation must be reselected after disabling and re-enabling", async ({ page }) => {
  const state = await mockPharmacy(page);
  addEvent(state.order, "prepared", vetsource);
  state.order.portals.vetsource = { enabled: true, revision: 3 };
  await page.goto(pharmacyBase);
  await button(page, "Follow-up").click();
  await expect(page.getByText("Choose an available pharmacy")).toBeVisible();
  await page.getByRole("link", { name: /^Review order/ }).click();
  await expect(page.getByText(/Portal access changed/)).toBeVisible();
  await expect(button(page, "Start handoff")).toHaveCount(0);
  await button(page, "Change pharmacy").click();
  await expect(button(page, "Vetsource")).toHaveAttribute("aria-pressed", "false");
  await button(page, "Vetsource").click();
  await review(page, "Save pharmacy");
  await expect(button(page, "Start handoff")).toBeVisible();
  expect(state.order.events[0].destination.portal_revision).toBe(3);
  expect(state.writes).toEqual(["prepared"]);
});

test("Vetcove opens only its fixed sign-in page and is rechecked on every click", async ({ page }) => {
  const state = await mockPharmacy(page);
  state.order.portals.vetcove = { enabled: true, revision: 1 };
  addEvent(state.order, "prepared", vetcove);
  addEvent(state.order, "in_progress", vetcove);
  await page.goto(path(state.order));
  await button(page, "Review handoff details").click();
  const opened = page.waitForEvent("popup");
  await button(page, "Open Vetcove").click();
  const portal = await opened;
  await expect(portal).toHaveTitle("Local practice portal");
  expect(state.launches).toEqual([{ url: resources.vetcove, method: "GET", referrer: null }]);
  await portal.close();
  await button(page, "Review handoff details").click();
  await expect(button(page, "Open Vetcove")).toBeVisible();
  state.order.portals.vetcove = { enabled: false, revision: 2 };
  await button(page, "Open Vetcove").click();
  await expect(page.getByText(/Could not verify portal access/)).toBeVisible();
  expect(state.launches).toHaveLength(1);
  await button(page, "Refresh order").click();
  await expect(page.getByText(/Portal access changed/)).toBeVisible();
  await expect(button(page, "Review handoff details")).toHaveCount(0);
  await expect(button(page, "Record earlier submission")).toBeVisible();
  await expect(button(page, "Confirm unsent")).toBeVisible();
  expect(state.writes).toEqual([]);
  expect(state.outside).toEqual([]);
});

test("paper for an owner creates a local PDF only after review, then records the handoff separately", async ({ page }) => {
  const state = await mockPharmacy(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(path(state.order));
  await button(page, "Choose pharmacy").click();
  await button(page, "Paper for owner").click();
  await expect(page.getByLabel(/Street address/)).toHaveCount(0);
  await expect(page.getByText(/owner can choose the pharmacy later/)).toBeVisible();
  await review(page, "Save pharmacy");
  expect(state.order.events[0].destination).toEqual(ownerPaper);
  await expect(button(page, "Download PDF to sign")).toHaveCount(0);
  await button(page, "Start handoff").click();
  await review(page, "Start handoff", true);
  await button(page, "Review handoff details").click();
  await expect(page.getByText(/paper.*handwritten signature|PDF needs your handwritten signature/)).toBeVisible();
  await fits(page);
  const pending = page.waitForEvent("download");
  await button(page, "Download PDF to sign").click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe("prescription-to-sign.pdf");
  const report = await PDFDocument.load(await readFile(await file.path()));
  expect(report.getTitle()).toMatch(/handwritten signature/);
  expect(report.getPageCount()).toBe(1);
  expect(report.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
  expect(state.printReads).toBe(1);
  expect(state.issuedAgainst).toEqual([null]);
  expect(state.sealReads).toBeGreaterThanOrEqual(2);
  expect(state.writes).toEqual(["prepared", "in_progress"]);
  await expect(page.getByText(/PDF prepared/)).toBeVisible();
  await expect(page.getByText("Awaiting owner handoff")).toBeVisible();
  await expect(page.getByText("Checks · 0")).toBeVisible();
  expect(await page.evaluate(() => [location.href, document.body.innerHTML, JSON.stringify(localStorage),
    JSON.stringify(sessionStorage)].join(" "))).not.toMatch(/rx1\.[0-9a-f]{48}|4609100001/);
  await expect(button(page, "Download PDF to sign")).toHaveCount(0);
  await button(page, "Record owner handoff").click();
  await page.getByLabel(/Who received the signed original/).fill("Test owner at checkout, 9:00 am");
  const label = "Seal ID " + state.seal!.id.slice(0, 8).toUpperCase();
  await page.getByLabel(/I signed the paper original/).check();
  await expect(button(page, "Review details")).toBeDisabled();
  await page.getByRole("checkbox", { name: new RegExp(label) }).check();
  await button(page, "Review details").click();
  await expect(page.getByRole("region", { name: "Review pharmacy action" })).toContainText(label);
  await button(page, "Record owner handoff").click();
  await expect(page.getByRole("heading", { name: "Original given to owner" })).toBeVisible();
  await expect(page.getByText("Available for verification")).toBeVisible();
  expect(state.submittedSeals).toEqual([state.seal!.id]);
  await expect(page.getByText(/Pharmacy receipt and filling are unconfirmed/)).toBeVisible();
  await expect(button(page, "Review handoff details")).toHaveCount(0);
  expect(state.writes).toEqual(["prepared", "in_progress", "submitted"]);
  expect(state.outside).toEqual([]);
  expect(state.launches).toEqual([]);
});

test("cancelled orders and changed access stop a paper download even after the original was reviewed", async ({ page }) => {
  const state = await mockPharmacy(page);
  addEvent(state.order, "prepared", ownerPaper);
  addEvent(state.order, "in_progress", ownerPaper);
  const downloads: string[] = [];
  page.on("download", d => downloads.push(d.suggestedFilename()));
  await page.goto(path(state.order));
  await button(page, "Review handoff details").click();
  await expect(button(page, "Download PDF to sign")).toBeVisible();
  state.order.signer_eligible = false;
  await button(page, "Download PDF to sign").click();
  await expect(page.getByText(/Could not verify the current order/)).toBeVisible();
  await button(page, "Refresh order").click();
  await expect(button(page, "Review handoff details")).toHaveCount(0);
  await expect(button(page, "Record owner handoff")).toHaveCount(0);
  state.order.signer_eligible = true;
  await page.reload();
  await button(page, "Review handoff details").click();
  await expect(button(page, "Download PDF to sign")).toBeVisible();
  state.order.state = "cancelled";
  await button(page, "Download PDF to sign").click();
  await expect(page.getByText(/Could not verify the current order/)).toBeVisible();
  await button(page, "Refresh order").click();
  await expect(page.getByRole("heading", { name: "Order cancelled" })).toBeVisible();
  expect(state.issuedAgainst).toEqual([]);
  expect(downloads).toEqual([]);
  expect(state.writes).toEqual([]);
  expect(state.outside).toEqual([]);
  expect(state.launches).toEqual([]);
});

async function paperWorkflow(page: Page, existing = false) {
  const state = await mockPharmacy(page);
  addEvent(state.order, "prepared", ownerPaper);
  const event = addEvent(state.order, "in_progress", ownerPaper);
  if (existing) state.seal = {
    id: crypto.randomUUID(), event_id: event.id, issued_at: "2026-10-17T18:00:00Z",
    check_count: 0, last_checked_at: null, revoked_at: null,
  };
  const downloads: string[] = [];
  page.on("download", file => downloads.push(file.suggestedFilename()));
  return { state, downloads };
}

async function reviewPaper(page: Page) {
  await button(page, "Review handoff details").click();
  await expect(button(page, "Download PDF to sign")).toBeEnabled();
}

test("a replacement needs confirmation for the latest original and a stale tab cannot silently replace it", async ({ page }) => {
  const { state, downloads } = await paperWorkflow(page, true);
  const prior = state.seal!.id;
  await page.goto(path(state.order));
  await reviewPaper(page);
  await button(page, "Download PDF to sign").click();
  await expect(page.getByText(/Its QR will stop working/)).toBeVisible();
  await button(page, "Cancel").click();
  expect(state.issuedAgainst).toEqual([]);
  expect(state.printReads).toBe(0);
  await button(page, "Download PDF to sign").click();
  const pending = page.waitForEvent("download");
  await button(page, "Confirm replacement").click();
  await pending;
  expect(state.issuedAgainst).toEqual([prior]);
  const replacement = state.seal!.id;
  expect(replacement).not.toEqual(prior);
  await reviewPaper(page);
  await button(page, "Download PDF to sign").click();
  const concurrent = crypto.randomUUID();
  state.seal!.id = concurrent;
  await button(page, "Confirm replacement").click();
  await expect(page.getByText(/No PDF was downloaded/)).toBeVisible();
  expect(state.issuedAgainst).toEqual([prior, replacement]);
  expect(state.seal!.id).toBe(concurrent);
  expect(downloads).toEqual(["prescription-to-sign.pdf"]);
  expect(state.outside).toEqual([]);
});

test("the eligible prescriber can void a delivered QR after reviewing its checks without cancelling the order", async ({ page }) => {
  const { state, downloads } = await paperWorkflow(page, true);
  addEvent(state.order, "submitted", ownerPaper, "Given to owner");
  addEvent(state.order, "received", ownerPaper, "Pharmacy confirmed receipt");
  await page.goto(path(state.order));
  const panel = page.getByRole("region", { name: "Paper verification" });
  await expect(panel).toContainText("Available for verification");
  await expect(button(page, "Download PDF to sign")).toHaveCount(0);
  state.seal!.check_count = 2;
  state.seal!.last_checked_at = "2026-10-17T19:00:00Z";
  await button(page, "Refresh QR status").click();
  await expect(panel).toContainText("Checks · 2 · Last checked Oct 17, 2026");
  await button(page, "Void latest QR").click();
  await button(page, "Cancel").click();
  expect(state.revocations).toEqual([]);
  await button(page, "Void latest QR").click();
  await button(page, "Confirm void").click();
  await expect(panel).toContainText("QR voided");
  await expect(panel).toContainText("contact the owner and pharmacy");
  await expect(button(page, "Void latest QR")).toHaveCount(0);
  await page.reload();
  await expect(panel).toContainText("QR voided");
  await expect(panel).toContainText("Checks · 2");
  expect(state.revocations).toEqual([state.seal!.id]);
  expect(state.writes).toEqual([]);
  expect(downloads).toEqual([]);
  expect(state.outside).toEqual([]);
});

test("staff can see check history but cannot issue or void a QR", async ({ page }) => {
  const state = await mockPharmacy(page, false);
  addEvent(state.order, "prepared", ownerPaper);
  const event = addEvent(state.order, "in_progress", ownerPaper);
  event.actor_id = state.order.artifact.prescriber.user_id;
  addEvent(state.order, "submitted", ownerPaper, "Owner handoff").actor_id = event.actor_id;
  state.seal = {
    id: crypto.randomUUID(), event_id: event.id, issued_at: "2026-10-17T18:00:00Z",
    check_count: 1, last_checked_at: "2026-10-17T19:00:00Z", revoked_at: null,
  };
  await page.goto(path(state.order));
  await expect(page.getByText(/Checks · 1 · Last checked/)).toBeVisible();
  await expect(button(page, "Void latest QR")).toHaveCount(0);
  await expect(button(page, "Download PDF to sign")).toHaveCount(0);
  expect(state.issuedAgainst).toEqual([]);
  expect(state.revocations).toEqual([]);
});

test("a voided seal remains the expected predecessor when a new paper original is needed", async ({ page }) => {
  const { state } = await paperWorkflow(page, true);
  const prior = state.seal!.id;
  state.seal!.revoked_at = "2026-10-17T18:10:00Z";
  await page.goto(path(state.order));
  await reviewPaper(page);
  const pending = page.waitForEvent("download");
  await button(page, "Download PDF to sign").click();
  await pending;
  expect(state.issuedAgainst).toEqual([prior]);
  expect(state.seal!.id).not.toBe(prior);
  await expect(page.getByText("Awaiting owner handoff")).toBeVisible();
});

test("failed QR reads block printing and a lost issuance reply is reconciled without a second issue", async ({ page }) => {
  const { state, downloads } = await paperWorkflow(page);
  state.failSealRead = true;
  await page.goto(path(state.order));
  await button(page, "Review handoff details").click();
  await expect(page.getByText(/written prescription pad/)).toBeVisible();
  await expect(button(page, "Download PDF to sign")).toBeDisabled();
  state.failSealRead = false;
  state.loseIssue = true;
  await button(page, "Refresh QR status").click();
  await button(page, "Download PDF to sign").click();
  await expect(page.getByText(/No PDF was downloaded/)).toBeVisible();
  await expect(page.getByText("Awaiting owner handoff")).toBeVisible();
  await reviewPaper(page);
  await button(page, "Download PDF to sign").click();
  await expect(button(page, "Confirm replacement")).toBeVisible();
  expect(state.issuedAgainst).toEqual([null]);
  expect(downloads).toEqual([]);
  expect(state.outside).toEqual([]);
});

for (const change of ["foreign URL", "wrong handoff", "newer QR", "voided QR", "cancelled order", "blur"] as const) {
  test("no PDF is released after the issuance reply changes · " + change, async ({ page }) => {
    const { state, downloads } = await paperWorkflow(page);
    state.afterIssue = async issued => {
      if (change === "foreign URL") issued.url = "https://example.test/rx#rx1." + "a".repeat(48);
      if (change === "wrong handoff") issued.status.seal.event_id = state.order.events[1].id;
      if (change === "newer QR") state.seal!.id = crypto.randomUUID();
      if (change === "voided QR") state.seal!.revoked_at = "2026-10-17T19:15:00Z";
      if (change === "cancelled order") state.order.state = "cancelled";
      if (change === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    };
    await page.goto(path(state.order));
    await reviewPaper(page);
    await button(page, "Download PDF to sign").click();
    await expect(page.getByText(/No PDF was downloaded/)).toBeVisible();
    await expect(button(page, "Download PDF to sign")).toHaveCount(0);
    await expect(page.getByText(/PDF prepared/)).toHaveCount(0);
    expect(state.issuedAgainst).toEqual([null]);
    expect(downloads).toEqual([]);
    expect(state.writes).toEqual([]);
    expect(state.outside).toEqual([]);
  });
}

test("missing local artwork stops a replacement before it can invalidate the existing QR", async ({ page }) => {
  const { state, downloads } = await paperWorkflow(page, true);
  const prior = state.seal!.id;
  await page.goto(path(state.order));
  await reviewPaper(page);
  await page.route("**/brand/living-room-vet-mark.svg", route => route.abort());
  await button(page, "Download PDF to sign").click();
  await button(page, "Confirm replacement").click();
  await expect(page.getByText(/written prescription pad/)).toBeVisible();
  expect(state.seal!.id).toBe(prior);
  expect(state.issuedAgainst).toEqual([]);
  expect(downloads).toEqual([]);
});

test("a stale void confirmation cannot retire a newer original", async ({ page }) => {
  const { state } = await paperWorkflow(page, true);
  const prior = state.seal!.id;
  await page.goto(path(state.order));
  await button(page, "Void latest QR").click();
  state.seal!.id = crypto.randomUUID();
  await button(page, "Confirm void").click();
  await expect(page.getByText(/Could not confirm the QR was voided/)).toBeVisible();
  await expect(button(page, "Void latest QR")).toBeEnabled();
  expect(state.revocations).toEqual([prior]);
  expect(state.seal!.revoked_at).toBeNull();
});

test("an earlier unsent paper handoff never appears verifiable after a different submission", async ({ page }) => {
  const { state } = await paperWorkflow(page, true);
  addEvent(state.order, "not_sent", ownerPaper, "Unused paper");
  addEvent(state.order, "prepared", cvs);
  addEvent(state.order, "submitted", cvs, "Separate prior fax");
  await page.goto(path(state.order));
  await expect(page.getByText("Earlier handoff · verification unavailable")).toBeVisible();
  await expect(button(page, "Download PDF to sign")).toHaveCount(0);
  await expect(button(page, "Confirm receipt")).toBeEnabled();
  state.order.state = "cancelled";
  await button(page, "Refresh order").click();
  await expect(page.getByText("Verification unavailable for this order")).toBeVisible();
  expect(state.writes).toEqual([]);
});

test("a changed paper ID blocks handoff and requires a new matching acknowledgement", async ({ page }) => {
  const { state } = await paperWorkflow(page, true);
  const initial = state.seal!.id;
  await page.goto(path(state.order));
  await button(page, "Record owner handoff").click();
  await page.getByLabel(/Who received the signed original/).fill("Given to the owner in person");
  await page.getByRole("checkbox", { name: new RegExp(initial.slice(0, 8).toUpperCase()) }).check();
  await page.getByLabel(/I signed the paper original/).check();
  await button(page, "Review details").click();
  state.seal!.id = crypto.randomUUID();
  await button(page, "Record owner handoff").click();
  await expect(page.getByText(/server rejected this operation/)).toBeVisible();
  const revised = page.getByRole("checkbox", { name: new RegExp(state.seal!.id.slice(0, 8).toUpperCase()) });
  await expect(revised).toBeVisible();
  await expect(revised).not.toBeChecked();
  await expect(button(page, "Review details")).toBeDisabled();
  await expect(page.getByLabel(/Who received the signed original/)).toHaveValue("Given to the owner in person");
  expect(state.submittedSeals).toEqual([]);
  expect(state.writes).toEqual([]);
});

test("the latest QR must be readable and unused paper voided before recording a written-pad handoff", async ({ page }) => {
  const { state } = await paperWorkflow(page, true);
  await page.goto(path(state.order));
  await expect(button(page, "Void latest QR")).toBeVisible();
  state.failSealRead = true;
  await button(page, "Record owner handoff").click();
  await expect(page.getByText(/Could not check the latest QR/)).toBeVisible();
  await page.getByLabel(/Who received the signed original/).fill("Signed written original");
  await page.getByLabel(/I signed the paper original/).check();
  await expect(button(page, "Review details")).toBeDisabled();
  state.failSealRead = false;
  await button(page, "Refresh QR status").click();
  await expect(page.getByText(/void the unused QR first/)).toBeVisible();
  await button(page, "Cancel").click();
  await button(page, "Void latest QR").click();
  await button(page, "Confirm void").click();
  await expect(page.getByText("QR voided")).toBeVisible();
  await button(page, "Record owner handoff").click();
  await expect(page.getByText(/No active QR for this handoff/)).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Seal ID/ })).toHaveCount(0);
  await page.getByLabel(/Who received the signed original/).fill("Owner received written original");
  await review(page, "Record owner handoff");
  await expect(page.getByRole("heading", { name: "Original given to owner" })).toBeVisible();
  await expect(page.getByText("QR voided")).toBeVisible();
  expect(state.submittedSeals).toEqual([null]);
});

test("a historical paper handoff has no QR identity to acknowledge", async ({ page }) => {
  const state = await mockPharmacy(page);
  addEvent(state.order, "prepared", ownerPaper);
  await page.goto(path(state.order));
  await button(page, "Record earlier paper handoff").click();
  await page.getByLabel(/Who received the signed original/).fill("Owner received signed paper previously");
  await review(page, "Record earlier paper handoff", true);
  await expect(page.getByRole("heading", { name: "Original given to owner" })).toBeVisible();
  expect(state.sealReads).toBe(0);
  expect(state.issuedAgainst).toEqual([]);
  expect(state.submittedSeals).toEqual([null]);
});
