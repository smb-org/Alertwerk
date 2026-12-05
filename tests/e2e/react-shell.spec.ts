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
