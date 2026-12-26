import type { Locator, Page } from "@playwright/test";

/** Rare actions sit under a closed "More". Opens the one whose hidden name contains `about`. */
export async function openMore(root: Page | Locator, about: string) {
  await root.locator("summary").filter({ hasText: `More actions for ${about}` }).first().click();
}
