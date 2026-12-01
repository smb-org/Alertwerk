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
  await expect(page.getByRole("link", { name: "Kanäle" })).toHaveAttribute("href", "/channels");
  const tabs = page.getByRole("tablist", { name: "Einstellungsbereiche" }).getByRole("tab");
  await expect(tabs).toHaveCount(8);
  await expect(page.locator("[data-panel]")).toHaveCount(8);
  const savebar = page.locator(".savebar");
  const before = await savebar.boundingBox();
  expect(await savebar.evaluate((element) => getComputedStyle(element).position)).toBe("fixed");

  await page.getByRole("tab", { name: "Alerts" }).click();
  await expect(page.locator('[data-panel="alerts"]')).toBeVisible();
  await expect(page.locator('[data-panel="rules"]')).toBeHidden();
  expect((await savebar.boundingBox())?.y).toBe(before?.y);
  expect((await savebar.boundingBox())?.height).toBe(before?.height);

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
