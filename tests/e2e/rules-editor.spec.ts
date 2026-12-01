import { expect, test } from "@playwright/test";
import { settingsPath, type E2ESession } from "./session";

test.beforeEach(async ({ page }) => {
  const response = await page.context().request.post("/__test/session", { headers: { origin: `http://localhost:${process.env.E2E_PORT ?? 22175}` } });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  expect(cookie).toBeTruthy();
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
    url: `https://localhost:${process.env.E2E_PORT ?? 22175}`, secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  const data = JSON.parse(body) as E2ESession;
  await page.goto(settingsPath(data));
  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
});

test("alert tiles open the full editor and return to the overview", async ({ page }) => {
  await page.getByRole("tab", { name: "Alerts" }).click();
  const tile = page.locator("[data-alert-list] .alert-tile").first();
  await expect(tile).toBeVisible();
  await tile.locator("[data-alert-open]").click();
  await expect(page.locator("body")).toHaveAttribute("data-editor-open", "true");
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  await expect(page.locator("[data-alert-overview]")).toBeHidden();
  await page.locator("[data-alert-back]").click();
  await expect(page.locator("body")).not.toHaveAttribute("data-editor-open", "true");
  await expect(page.locator("[data-alert-overview]")).toBeVisible();
});

test("rule variants keep a live weight sum and the rule switch persists", async ({ page }) => {
  await page.locator("[data-new-rule]").click();
  await page.locator("#name").fill("Raid Varianten");
  await page.locator("[data-add-choice]").click();
  const weights = page.locator("[data-choice-weight]");
  await weights.nth(0).fill("60");
  await weights.nth(1).fill("40");
  await expect(page.locator("[data-weight-sum]")).toHaveText("60 + 40 = 100");
  await expect(page.locator("[data-weight-status]")).toHaveAttribute("data-valid", "true");
  await expect(page.locator("[data-page-save]")).toBeEnabled();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("Regel gespeichert.");

  const rule = page.locator("[data-rule-id]").filter({ hasText: "Raid Varianten" });
  const toggle = rule.locator('[role="switch"]');
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(rule.locator('[role="switch"]')).toHaveAttribute("aria-checked", "false");
});
