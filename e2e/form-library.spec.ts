import { expect, test, type Page } from "@playwright/test";
import { contacts, mockLibrary, path } from "./fixtures/form-library";

const fits = async (page: Page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
};
async function approve(page: Page) {
  const publish = page.getByRole("button", { name: "Publish section" });
  await expect(publish).toBeDisabled();
  const confirm = page.getByLabel(/I verified practice approval/);
  await confirm.check();
  await page.getByLabel("Review note").fill("Practice review");
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await publish.click();
}

test("a reviewed shared revision replaces only the affected section across two different forms", async ({ page }) => {
  const { writes, library } = await mockLibrary(page);
  await page.goto(path);
  await page.getByRole("button", { name: /Lab risks/ }).click();
  await page.getByRole("button", { name: "Edit wording" }).click();
  await page.getByLabel("Client wording").fill("New risk acknowledgment.");
  await expect(page.getByRole("tab", { name: "By procedure" })).toBeDisabled();
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText(/Draft saved/)).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: /Lab risks/ }).click();
  await page.getByRole("button", { name: "Review & publish" }).click();
  await expect(page.getByText(/2 procedures will change.*2 open requests/)).toBeVisible();
  const cbc = page.locator("summary").filter({ hasText: "Complete Blood Count" });
  await cbc.click();
  await expect(page.getByText("Proposed form")).toBeVisible();
  await expect(page.getByText("Original risk acknowledgment.", { exact: true }).last()).toBeVisible();
  await expect(page.getByText("Approve the named blood test.", { exact: true })).toHaveCount(2);
  expect(writes).toEqual(["save_procedure_form_section"]);
  await approve(page);
  await expect(page.getByText(/Section published. Updated 2 procedures/)).toBeVisible();
  expect(library.procedures.map(p => p.liability?.version)).toEqual([2, 2, undefined, undefined]);
  expect(library.procedures[0].consent?.id).not.toBe(library.procedures[1].consent?.id);
  await page.getByRole("button", { name: "Open Send & track" }).click();
  await expect(page.getByText(/No scheduled visits need a form/)).toBeVisible();
  expect(writes).toEqual(["save_procedure_form_section", "publish_procedure_form_section"]);
});

test("a veterinarian starts from a review example with no automatic assignment or delivery", async ({ page }) => {
  const { writes, library } = await mockLibrary(page, "DVM");
  library.sections = [];
  library.procedures = [library.procedures[2]];
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(path);
  await page.getByRole("button", { name: "New section" }).click();
  await expect(page.getByLabel("Client wording")).toHaveValue("");
  await page.getByLabel("Starting point").selectOption({ label: "Lab work and imaging" });
  await expect(page.getByLabel("Client wording")).toHaveValue(/I approve the test/);
  await fits(page);
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.getByRole("button", { name: "Review & publish" }).click();
  await expect(page.getByText(/No offered procedures use this wording yet/)).toBeVisible();
  await approve(page);
  await expect(page.getByText(/Section published. Choose By procedure/)).toBeVisible();
  expect(writes).toEqual(["save_procedure_form_section", "publish_procedure_form_section"]);
  expect(library.procedures[0].revision).toBe(0);
  await fits(page);
});

test("mobile bulk assignment preserves both consents, previews the waiver and requires explicit review", async ({ page }) => {
  const { writes, library } = await mockLibrary(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(path + "?tab=procedures");
  await page.getByRole("combobox", { name: "Category" }).selectOption("laboratory");
  await page.getByLabel("Form status").selectOption({ label: "Assigned" });
  await page.getByRole("button", { name: "Select all matching (2)" }).click();
  await page.getByRole("button", { name: /Choose wording/ }).click();
  await page.getByRole("combobox", { name: "Waiver", exact: true }).selectOption(contacts.waiver);
  await page.getByRole("button", { name: "Preview changes" }).click();
  await page.locator("summary").filter({ hasText: "Urinalysis" }).click();
  await expect(page.getByText("Only the agreed lab work.", { exact: true })).toBeVisible();
  await expect(page.getByText("Approve the named urine test.", { exact: true })).toHaveCount(2);
  await fits(page);
  const apply = page.getByRole("button", { name: "Apply changes" });
  await page.getByLabel("Review note").fill("Practice review");
  await expect(apply).toBeDisabled();
  expect(writes).toEqual([]);
  await page.getByLabel(/I confirm the practice/).check();
  await apply.click();
  await expect(page.getByText("Updated 2 forms. No messages sent.")).toBeVisible();
  expect(writes).toEqual(["apply_procedure_form_sections"]);
  expect(library.procedures.map(p => p.waiver?.id)).toEqual([contacts.waiver, contacts.waiver, undefined, undefined]);
  await fits(page);
});

test("non-reviewers can inspect published versions but cannot change wording or assignments", async ({ page }) => {
  const { writes } = await mockLibrary(page, "STAFF");
  await page.goto(path + "?procedure=" + contacts.cbc);
  await expect(page.getByRole("heading", { name: "Procedure forms" })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await page.getByRole("button", { name: /View form history for Complete Blood Count/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Approve the named blood test.");
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "Wording" }).click();
  await page.getByRole("button", { name: /Blood testing/ }).click();
  await expect(page.getByRole("button", { name: /New section|Edit wording|Review & publish/ })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("a rejected stale publication needs another review and cannot issue a message", async ({ page }) => {
  const state = await mockLibrary(page);
  state.conflict = true;
  await page.goto(path);
  await page.getByRole("button", { name: /Lab risks/ }).click();
  await page.getByRole("button", { name: "Edit wording" }).click();
  await page.getByLabel("Client wording").fill("Changed risk acknowledgment.");
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.getByRole("button", { name: "Review & publish" }).click();
  await approve(page);
  await expect(page.getByText(/Couldn’t confirm publication/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Publish section" })).toBeDisabled();
  expect(state.library.procedures[0].revision).toBe(1);
  expect(state.writes).toEqual(["save_procedure_form_section", "publish_procedure_form_section"]);
});

test("leaving an unsaved section needs confirmation and keeping it preserves the words", async ({ page }) => {
  const { writes } = await mockLibrary(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(path);
  await page.getByRole("button", { name: "New section" }).click();
  await page.getByLabel("Client wording").fill("Unfinished review.");
  const schedule = page.getByRole("button", { name: "Schedule", exact: true });
  await schedule.click();
  await expect(page.getByRole("alertdialog")).toContainText("unsaved wording");
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByLabel("Client wording")).toHaveValue("Unfinished review.");
  await schedule.click();
  await page.getByRole("button", { name: "Discard and leave" }).click();
  await expect(page).toHaveURL(/\/hub\/schedule/);
  expect(writes).toEqual([]);
});

test("removing one acknowledgment leaves the required consent in place on a narrow phone", async ({ page }) => {
  const { library, writes } = await mockLibrary(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(path + "?procedure=" + contacts.cbc);
  await page.getByRole("checkbox", { name: "Complete Blood Count" }).check();
  await page.getByRole("button", { name: "Choose wording" }).click();
  const consent = page.getByRole("combobox", { name: "Procedure consent", exact: true });
  await expect(consent).toBeVisible();
  await expect(consent.locator('option[value="remove"]')).toHaveCount(0);
  await page.getByRole("combobox", { name: "Liability acknowledgment", exact: true }).selectOption("remove");
  await page.getByRole("button", { name: "Preview changes" }).click();
  await expect(page.getByText("Liability acknowledgment will be removed")).toBeVisible();
  await expect(page.getByText("Approve the named blood test.", { exact: true })).toHaveCount(2);
  await fits(page);
  await page.getByLabel("Review note").fill("Practice review");
  await page.getByLabel(/I confirm the practice/).check();
  await page.getByRole("button", { name: "Apply changes" }).click();
  await expect(page.getByText("Updated 1 form. No messages sent.")).toBeVisible();
  expect(library.procedures[0].liability).toBeNull();
  expect(library.procedures[0].consent?.id).toBe(contacts.consent);
  expect(library.procedures[1].liability?.id).toBe(contacts.risk);
  expect(writes).toEqual(["apply_procedure_form_sections"]);
});

for (const source of ["/hub/deliveries", "/hub/tools/templates"]) {
  test(`staff reach the same private visit queue from ${source} without a send`, async ({ page }) => {
    const { writes } = await mockLibrary(page);
    await page.goto(source);
    await page.getByRole("link", { name: "Send & track forms" }).click();
    await expect(page.getByRole("heading", { name: "Visit signatures" })).toBeVisible();
    await expect(page.getByText(/No scheduled visits need a form/)).toBeVisible();
    expect(writes).toEqual([]);
  });
}
