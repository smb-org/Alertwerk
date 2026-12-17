import { expect, test } from "@playwright/test";
import type { E2ESession } from "./session";

test.beforeEach(async ({ page }) => {
  const response = await page.context().request.post("/__test/session", {
    headers: { origin: `http://localhost:${process.env.E2E_PORT ?? 22175}` }
  });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  expect(cookie).toBeTruthy();
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
    url: `https://localhost:${process.env.E2E_PORT ?? 22175}`, secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  const session = JSON.parse(body) as E2ESession;
  await page.goto(session.settings);
  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
});

test("SPA shell keeps its frame and fixed save bar in place while tabs change", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const channelLink = page.getByRole("link", { name: "Kanäle" });
  await expect(channelLink).toHaveAttribute("href", "/channels");
  const sections = [
    { id: "rules", name: "Regeln" },
    { id: "alerts", name: "Alerts" },
    { id: "scene", name: "Szene" },
    { id: "lists", name: "Listen" },
    { id: "counters", name: "Zähler" },
    { id: "media", name: "Medien" },
    { id: "voice", name: "Stimme" },
    { id: "topfi", name: "Topfi" },
    { id: "connection", name: "Verbindung und Status" },
    { id: "event-log", name: "Event-Log" }
  ];
  const tabs = page.getByRole("tablist", { name: "Einstellungsbereiche" }).getByRole("tab");
  await expect(tabs).toHaveCount(sections.length);
  await expect(tabs).toHaveText(sections.map(({ name }) => name));
  await expect(page.locator("[data-panel]")).toHaveCount(sections.length);
  const sideNav = page.locator(".side-nav");
  const sideNavBefore = await sideNav.boundingBox();
  const savebar = page.locator(".savebar");
  const before = await savebar.boundingBox();
  expect(await savebar.evaluate((element) => getComputedStyle(element).position)).toBe("fixed");

  for (const { id, name } of sections) {
    const tab = page.getByRole("tab", { name });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(`[data-panel="${id}"]`)).toBeVisible();
    await expect(page.locator("[data-current-section]")).toHaveText(name);
    await expect(channelLink).toHaveAttribute("href", "/channels");

    const sideNavAfter = await sideNav.boundingBox();
    expect(sideNavAfter?.x).toBe(sideNavBefore?.x);
    expect(sideNavAfter?.y).toBe(sideNavBefore?.y);
    expect(sideNavAfter?.width).toBe(sideNavBefore?.width);
    expect(sideNavAfter?.height).toBe(sideNavBefore?.height);
    const after = await savebar.boundingBox();
    expect(after?.x).toBe(before?.x);
    expect(after?.y).toBe(before?.y);
    expect(after?.width).toBe(before?.width);
    expect(after?.height).toBe(before?.height);
  }

  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.getByRole("link", { name: "Kanäle" })).toBeVisible();
  const mobile = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
    savebarY: document.querySelector(".savebar")!.getBoundingClientRect().y,
    savebarHeight: document.querySelector(".savebar")!.getBoundingClientRect().height
  }));
  expect(mobile.width).toBeLessThanOrEqual(mobile.viewport);
  expect(mobile.savebarY + mobile.savebarHeight).toBe(800);
});

test.describe("overlay warning", () => {
  const overlayUrl = async (page: import("@playwright/test").Page) => page.evaluate(async () => {
    const response = await fetch("/api/c/4567/links");
    return (await response.json() as { links?: { overlay?: string } }).links?.overlay ?? null;
  });
  const chip = (page: import("@playwright/test").Page) => page.locator("[data-overlay-warning]");
  const popover = (page: import("@playwright/test").Page) => page.locator("[data-overlay-popover]");

  for (const size of [{ width: 1440, height: 900 }, { width: 360, height: 740 }]) {
    test(`overlay warning leads to the copied URL in two clicks at ${String(size.width)} px`, async ({ page, context }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.setViewportSize(size);
      const expected = await overlayUrl(page);
      expect(expected).toBeTruthy();
      await chip(page).click();
      const copy = popover(page).getByRole("button", { name: "Overlay-URL kopieren" });
      await expect(copy).toBeEnabled();
      await copy.click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
    });
  }

  test("overlay popover fits a 360 px wide window", async ({ page }) => {
    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 740 });
      await chip(page).click();
      await expect(popover(page)).toBeVisible();
      const boxes = await page.evaluate(() => {
        const rect = (element: Element | null) => {
          const box = element?.getBoundingClientRect();
          return box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom } : null;
        };
        const links = [...document.querySelectorAll(".global-status a, .global-status button")];
        return {
          popover: rect(document.querySelector("[data-overlay-popover]")),
          chip: rect(document.querySelector("[data-overlay-warning]")),
          channels: rect(links.find((element) => element.textContent === "Kanäle") ?? null),
          logout: rect(links.find((element) => element.textContent === "Abmelden") ?? null),
          scrollWidth: document.documentElement.scrollWidth,
          viewport: innerWidth
        };
      });
      for (const key of ["popover", "chip", "channels", "logout"] as const) {
        const box = boxes[key]!;
        expect(box, key).toBeTruthy();
        expect(box.left, `${key} left at ${String(width)}`).toBeGreaterThanOrEqual(0);
        expect(box.right, `${key} right at ${String(width)}`).toBeLessThanOrEqual(width);
      }
      expect(boxes.scrollWidth).toBeLessThanOrEqual(boxes.viewport);
      // Keine Überlappung im Kopf: Chip, "Kanäle", "Abmelden" nebeneinander.
      expect(boxes.chip!.right).toBeLessThanOrEqual(boxes.channels!.left);
      expect(boxes.channels!.right).toBeLessThanOrEqual(boxes.logout!.left);
      await page.keyboard.press("Escape");
    }
  });

  test("connecting an overlay closes the popover", async ({ page, context }) => {
    const url = await overlayUrl(page);
    expect(url).toBeTruthy();
    await chip(page).click();
    await popover(page).getByRole("button", { name: "Overlay-URL kopieren" }).focus();
    const overlay = await context.newPage();
    try {
      await overlay.goto(url!);
      await expect(page.locator("[data-shell-status]")).toContainText("Overlay verbunden", { timeout: 20_000 });
      await expect(popover(page)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.activeElement === document.querySelector("header.global-header"))).toBe(true);
    } finally {
      await overlay.close();
    }
  });

  test("shrinking the window below 1280 px with an open editor closes the popover", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("tab", { name: "Alerts" }).click();
    await page.locator("[data-alert-list] .alert-tile [data-alert-open]").first().click();
    await expect(page.locator("body")).toHaveAttribute("data-editor-open", "true");
    await chip(page).click();
    await popover(page).focus();
    await page.evaluate(() => {
      (window as unknown as { escapes: number }).escapes = 0;
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") (window as unknown as { escapes: number }).escapes++; });
    });
    await page.keyboard.press("Escape");
    await expect(popover(page)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { escapes: number }).escapes)).toBe(0);
    await chip(page).click();
    await popover(page).focus();
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect(popover(page)).toHaveCount(0);
    await expect(page.locator("[data-alert-back]")).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(popover(page)).toHaveCount(0);
  });

  test("connected chip stays hidden on a phone", async ({ page, context }) => {
    const url = await overlayUrl(page);
    expect(url).toBeTruthy();
    await page.setViewportSize({ width: 360, height: 740 });
    const overlay = await context.newPage();
    try {
      await overlay.goto(url!);
      await expect(page.locator("[data-shell-status]")).toContainText("Overlay verbunden", { timeout: 20_000 });
      await expect(page.locator("[data-shell-status]")).toBeHidden();
    } finally {
      await overlay.close();
    }
  });
});
