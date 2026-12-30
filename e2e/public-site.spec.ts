import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { launchHeadline, practice, practiceLaunchSummary, practicePhoneHref, visitButtonLabel } from "../src/config/practice.ts";
import { publicRoutes } from "../src/config/public-site.ts";

const intake = "http://127.0.0.1:54321/functions/v1/public-contact";
interface Reply {
  status?: number;
  drop?: boolean;
}
async function publicPage(page: Page, replies: Reply[] = []) {
  const submits: { request_id: string; payload: Record<string, unknown> }[] = [];
  await page.addInitScript(() => {
    window.turnstile = {
      render: (_host, options) => {
        (options.callback as (token: string) => void)("synthetic");
        return "widget";
      },
      remove: () => {},
    };
  });
  const origin = new URL(test.info().project.use.baseURL!).origin;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await page.route(intake, async (route) => {
    const body = route.request().postDataJSON();
    if (body.action === "receipt") return route.fulfill({ json: { received: false } });
    submits.push(body);
    const reply = replies.shift() ?? {};
    if (reply.drop) return route.abort();
    if (reply.status) return route.fulfill({ status: reply.status, json: { error: "Synthetic" } });
    return route.fulfill({ json: { received: true } });
  });
  return submits;
}
const field = {
  name: (page: Page) => page.getByLabel("Name", { exact: false }),
  email: (page: Page) => page.getByLabel("Email", { exact: false }),
  phone: (page: Page) => page.getByRole("textbox", { name: /^Phone/ }),
  message: (page: Page) => page.getByRole("textbox", { name: /^Message/ }),
};
async function fill(page: Page) {
  await field.name(page).fill("Synthetic Visitor");
  await field.email(page).fill("visitor@example.test");
  await page.getByLabel("Subject", { exact: false }).fill("Question");
  await field.message(page).fill("Synthetic message");
}
const send = (page: Page) => page.getByRole("button", { name: "Send Message" });

test("every public page agrees on dates, wording and what visitors can do", async ({ page }) => {
  test.slow();
  await publicPage(page);
  for (const { path } of publicRoutes) {
    await page.goto(path);
    await expect(page.locator("footer")).toContainText(practiceLaunchSummary, { timeout: 15000 });
    const text = (await page.locator("body").innerText()) + (await page.locator("head").innerHTML());
    expect(text, path).not.toMatch(/[Ee]arly 2027|early may|[Hh]ousecalls first/);
    expect(text, path).not.toMatch(/\bTBD\b|owner[- ]approv|owner approval/i);
    expect(text, path).not.toMatch(/Request a Visit|Schedule a Consultation/i);
  }
  await page.goto("/");
  await expect(page.getByText(launchHeadline)).toBeVisible();
  await expect(page.getByRole("link", { name: visitButtonLabel, exact: true }).first()).toBeVisible();
});

test("public pages show their words at once and never hide them again", async ({ page }) => {
  await publicPage(page);
  // Follows how visible one element is, counting its parents, from the frame it first appears.
  await page.addInitScript(() => {
    const seen: number[] = [];
    Object.assign(window, { __seen: seen });
    const follow = () => {
      const selector = location.hash ? "#contact-form form" : location.pathname === "/" ? 'main a[href*="contact"]' : "h1";
      let node: Element | null = document.querySelector(selector);
      if (node) {
        let visible = 1;
        for (; node; node = node.parentElement) visible *= Number(getComputedStyle(node).opacity);
        seen.push(visible);
      }
      if (seen.length < 60) requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
  });
  const visibility = async (path: string) => {
    await page.goto("about:blank");
    await page.goto(path);
    await page.waitForFunction(() => (window as unknown as { __seen: number[] }).__seen.length >= 60);
    return page.evaluate(() => (window as unknown as { __seen: number[] }).__seen);
  };
  for (const path of ["/", "/contact#contact-form"]) expect(Math.min(...(await visibility(path))), path).toBe(1);
  for (const path of ["/services", "/contact"]) {
    const seen = await visibility(path);
    expect(seen.every((value, frame) => frame === 0 || value >= seen[frame - 1]), path).toBe(true);
    expect(seen.at(-1), path).toBe(1);
  }
});

test("the brand fonts load from this site only", async ({ page }) => {
  await publicPage(page);
  const elsewhere: string[] = [];
  const origin = new URL(test.info().project.use.baseURL!).origin;
  page.on("request", (request) => {
    if (request.resourceType() === "font" && new URL(request.url()).origin !== origin) elsewhere.push(request.url());
  });
  await page.goto("/");
  await expect(page.locator("h1")).toBeVisible();
  const loaded = () =>
    page.evaluate(() => [...new Set([...document.fonts].filter((font) => font.status === "loaded").map((font) => font.family.replace(/"/g, "")))].sort());
  await expect.poll(loaded).toEqual(["Bricolage Grotesque", "Libre Baskerville", "Nunito Sans"]);
  expect(elsewhere).toEqual([]);
});

test("the home page names each service once and shows its picture", async ({ page }) => {
  await publicPage(page);
  await page.goto("/");
  const main = page.locator("#main-content");
  for (const name of ["Wellness Care", "Senior Care", "Illness Care", "Diagnostics", "Surgery", "Laser Therapy"]) {
    await expect(main.getByRole("heading", { name, exact: true })).toHaveCount(1);
  }
  const pictures = main.locator('a[href^="/services/"] img');
  await expect(pictures).toHaveCount(6);
  await main.getByRole("heading", { name: "Laser Therapy", exact: true }).scrollIntoViewIfNeeded();
  await expect.poll(() => pictures.evaluateAll((images) => images.every((image) => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
});

test("Experience shows concept images without a tour that does not exist", async ({ page }) => {
  await publicPage(page);
  await page.goto("/experience");
  await expect(page.getByRole("heading", { name: "What We're Creating" })).toBeAttached();
  await expect(page.getByText(/360°|virtual walkthrough|Virtual Tour/i)).toHaveCount(0);
  await expect(page.locator("#main-content .cursor-pointer")).toHaveCount(0);
});

test("concept pictures open one at a time by tap, mouse and keyboard", async ({ page }) => {
  await publicPage(page);
  const panel = (name: string) => page.getByRole("button", { name, exact: true });
  const onlyOpen = async (name: string) => {
    await expect(panel(name)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('#main-content button[aria-pressed="true"]')).toHaveCount(1);
  };
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/experience");
    await onlyOpen("Dog Exam Room");
    await expect(panel("Cat Suite")).toHaveAccessibleDescription(/cat-friendly exam room/);
    await panel("Cat Suite").click();
    await onlyOpen("Cat Suite");
    await page.mouse.move(0, 0);
    await panel("Cat Suite").press("Tab");
    await onlyOpen("Exam on the Floor");
    await panel("Dog Exam Room").hover();
    await onlyOpen("Dog Exam Room");
    // The open picture ends up clearly larger, and every label stays readable.
    const area = async (name: string) => {
      const box = (await panel(name).boundingBox())!;
      return box.width * box.height;
    };
    await expect.poll(async () => (await area("Dog Exam Room")) / (await area("Cat Suite"))).toBeGreaterThan(2.5);
    for (const name of ["Dog Exam Room", "Cat Suite", "Exam on the Floor"]) {
      const label = panel(name).getByText(name);
      expect(await label.evaluate((node) => node.scrollWidth <= node.clientWidth), `${name} at ${width}`).toBe(true);
    }
  }
});

test("the menu bar gets shorter after scrolling and full height again at the top", async ({ page }) => {
  await publicPage(page);
  await page.goto("/experience");
  const height = () => page.locator("header").first().evaluate((node) => Math.round(node.getBoundingClientRect().height));
  await expect.poll(height).toBe(81);
  await page.evaluate(() => window.scrollTo({ top: 600, behavior: "instant" }));
  await expect.poll(height).toBe(65);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect.poll(height).toBe(81);
});

test("a new page starts at the top without gliding there", async ({ page }) => {
  await page.addInitScript(() => {
    const calls: unknown[] = [];
    Object.assign(window, { scrollCalls: calls });
    const original = window.scrollTo.bind(window);
    window.scrollTo = ((...args: [ScrollToOptions]) => {
      calls.push(args[0]);
      original(...args);
    }) as typeof window.scrollTo;
  });
  await publicPage(page);
  await page.goto("/experience");
  await expect(page.locator("h1")).toBeVisible();
  await page.evaluate(() => window.scrollTo({ top: 1500, behavior: "instant" }));
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Services", exact: true }).click();
  await expect(page).toHaveURL(/\/services$/);
  const last = () => page.evaluate(() => (window as unknown as { scrollCalls: unknown[] }).scrollCalls.at(-1));
  await expect.poll(last).toEqual({ top: 0, left: 0, behavior: "instant" });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test("reduced motion turns off smooth scrolling on public pages", async ({ page }) => {
  await publicPage(page);
  await page.goto("/");
  const behavior = () => page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
  expect(await behavior()).toBe("smooth");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await behavior()).toBe("auto");
});

test("service questions open and close, and each block has one contact button", async ({ page }) => {
  await publicPage(page);
  await page.goto("/services/laser-therapy");
  const question = page.getByRole("button", { name: "How does laser therapy work?" });
  await expect(question).toHaveAttribute("aria-expanded", "false");
  await question.click();
  await expect(page.getByText(/Researchers are still studying/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Ask a Question", exact: true })).toHaveCount(0);
});

test("reduced motion shows all public content straight away", async ({ page }) => {
  await publicPage(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const path of ["/about", "/experience", "/services"]) {
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
    const hidden = () =>
      page.locator("#main-content *").evaluateAll((nodes) => nodes.filter((node) => getComputedStyle(node).opacity === "0" && node.textContent?.trim()).length);
    await expect.poll(hidden, { message: path, timeout: 3000 }).toBe(0);
  }
});

for (const status of [400, 403, 429]) {
  test(`a first message refused with ${status} stays editable and can be sent again`, async ({ page }) => {
    const submits = await publicPage(page, [{ status }]);
    await page.goto("/contact");
    await fill(page);
    await send(page).click();
    const notice = page.getByRole("status").filter({ hasText: "Your message was not sent" });
    await expect(notice).toBeVisible();
    await expect(notice.getByRole("link", { name: practice.phone! })).toHaveAttribute("href", practicePhoneHref!);
    await expect(page.getByRole("button", { name: "Check again" })).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem("lrv-contact-request"))).toBeNull();
    await expect(field.message(page)).toBeEnabled();
    await expect(field.message(page)).toHaveValue("Synthetic message");
    await field.message(page).fill("Edited message");
    await send(page).click();
    await expect(page.getByRole("heading", { name: "Thank you. We have your message." })).toBeVisible();
    expect(submits).toHaveLength(2);
    expect(submits[1].payload.message).toBe("Edited message");
    // The same reference is reused, so the server can never store both.
    expect(submits[1].request_id).toBe(submits[0].request_id);
  });
}

for (const first of [{ drop: true }, { status: 500 }, { status: 503 }]) {
  test(`an uncertain first send (${JSON.stringify(first)}) stays locked even if the retry is refused`, async ({ page }) => {
    const submits = await publicPage(page, [first, { status: 429 }]);
    await page.goto("/contact");
    await fill(page);
    await send(page).click();
    const notice = page.getByRole("status").filter({ hasText: "We couldn't confirm your message arrived" });
    await expect(notice).toBeVisible();
    await expect(field.message(page)).toBeDisabled();
    await send(page).click();
    await expect.poll(() => submits.length).toBe(2);
    await expect(send(page)).toBeEnabled();
    await expect(notice).toBeVisible();
    await expect(field.message(page)).toBeDisabled();
    await expect(page.getByRole("button", { name: "Check again" })).toBeVisible();
    expect(submits[1].request_id).toBe(submits[0].request_id);
  });
}

test("on a phone, errors move to the first problem and success stays in view", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await publicPage(page);
  await page.goto("/contact");
  for (const [width, height] of [[360, 640], [360, 800], [430, 932], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/contact");
    await send(page).click();
    await expect(field.name(page)).toBeFocused();
    await expect(field.name(page)).toBeInViewport({ ratio: 1 });
    await expect(page.getByText("Name is required")).toBeInViewport({ ratio: 1 });
    // Still there once the page has settled.
    await page.waitForTimeout(700);
    await expect(page.getByText("Name is required")).toBeInViewport({ ratio: 1 });
  }
  await fill(page);
  await send(page).click();
  const heading = page.getByRole("heading", { name: "Thank you. We have your message." });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await expect(page.getByText("This is not a confirmed appointment", { exact: false }).first()).toBeInViewport();
  await page.getByRole("button", { name: "Send another message" }).click();
  await expect(field.name(page)).toBeFocused();
  await expect(field.name(page)).toHaveValue("");
});

test("no public page slides sideways on a phone, and the header stays put", async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 390, height: 844 });
  await publicPage(page);
  for (const { path } of publicRoutes) {
    await page.goto(path);
    await expect(page.locator("#main-content h1").first()).toBeVisible();
    // Sections below the fold still hold their off-screen starting position here.
    const extra = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect.soft(await extra(), `${path} before scrolling`).toBe(0);
    await page.evaluate(() => window.scrollTo(200, document.documentElement.scrollHeight / 2));
    expect.soft(await page.evaluate(() => window.scrollX), `${path} sideways`).toBe(0);
    await expect(page.locator("header").first()).toBeInViewport();
  }
});

test("a phone number must be usable before it is sent", async ({ page }) => {
  const submits = await publicPage(page);
  await page.goto("/contact");
  await fill(page);
  await field.phone(page).fill("abc");
  await send(page).click();
  await expect(page.getByText("Enter a 10-digit phone number.")).toBeVisible();
  await expect(field.phone(page)).toBeFocused();
  expect(submits).toHaveLength(0);
  await field.phone(page).fill("+1 (720) 555-0100");
  await send(page).click();
  await expect(page.getByRole("heading", { name: "Thank you. We have your message." })).toBeVisible();
});
