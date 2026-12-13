import { expect, test, type Page } from "@playwright/test";
import { mockPharmacy } from "./fixtures/pharmacy";
import { addEvent, cvs } from "../tests/prescriptions/pharmacy-fixture";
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
async function chooseChewy(page: Page) {
  await button(page, "Choose pharmacy").click();
  await button(page, "Chewy").click();
  await review(page, "Save pharmacy");
}

test("signed order to PracticeHub, submission and pharmacy reply are three distinct actions", async ({ page }) => {
  const state = await mockPharmacy(page);
  await page.goto(pharmacyBase);
  await page.getByRole("link", { name: /^Review order/ }).click();
  await expect(page).toHaveURL(new RegExp("order=" + state.order.authorization_id));
  await chooseChewy(page);
  await expect(page.getByRole("link", { name: "Open Chewy PracticeHub" })).toHaveCount(0);
  await button(page, "Start handoff").click();
  await page.getByLabel(/I verified this patient/).check();
  await expect(button(page, "Review details")).toBeDisabled();
  await review(page, "Start handoff", true);
  await button(page, "Review handoff details").click();
  const portal = page.getByRole("link", { name: "Open Chewy PracticeHub" });
  await expect(portal).toHaveAttribute("href", resources.practicehub);
  await expect(portal).toHaveAttribute("rel", "noopener noreferrer");
  await expect(page.getByText("Reviewed address")).toBeVisible();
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
  addEvent(state.order, "prepared");
  addEvent(state.order, "in_progress");
  await page.goto(path(state.order));
  await button(page, "Review handoff details").click();
  const portal = page.getByRole("link", { name: "Open Chewy PracticeHub" });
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
  await page.goto(pharmacyBase);
  const input = page.getByRole("searchbox", { name: "Search pharmacy orders" });
  await input.fill(" missing ");
  await expect.poll(() => state.searches.at(-1)).toBe("open:missing");
  await input.fill("");
  await button(page, "Follow-up").click();
  await expect(page.getByText("No pharmacy orders need follow-up.")).toBeVisible();
  await button(page, "All").click();
  state.failRead = true;
  await page.getByRole("link", { name: /^Review order/ }).click();
  await expect(page.getByText("Current pharmacy order could not be loaded.")).toBeVisible();
  state.failRead = false;
  await button(page, "Try again").click();
  state.stale = true;
  await chooseChewy(page);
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
