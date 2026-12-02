import { expect, test } from "@playwright/test";
import { settingsPath, type E2ESession } from "./session";

interface RuleApiItem { id: number; record_id: string; revision: number }
const rulesByPage = new WeakMap<import("@playwright/test").Page, RuleApiItem[]>();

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
  const baseline = await page.evaluate(async () => {
    const response = await fetch("/api/c/4567/rules");
    if (!response.ok) throw new Error(`Could not capture rule test state: ${response.status}`);
    return (await response.json() as { rules: RuleApiItem[] }).rules;
  });
  rulesByPage.set(page, baseline);
});

test.afterEach(async ({ page }) => {
  const baseline = rulesByPage.get(page);
  if (!baseline || page.isClosed() || !new URL(page.url()).pathname.startsWith("/settings/")) return;
  rulesByPage.delete(page);
  await page.evaluate(async (originalRules) => {
    const response = await fetch("/api/c/4567/rules");
    if (!response.ok) throw new Error(`Could not read rules for cleanup: ${response.status}`);
    const current = (await response.json() as { rules: RuleApiItem[] }).rules;
    const originalIds = new Set(originalRules.map((rule) => rule.id));
    for (const rule of current) {
      if (originalIds.has(rule.id)) continue;
      const deleted = await fetch(`/api/c/4567/rules/${String(rule.id)}`, {
        method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: rule.revision, expected_record_id: rule.record_id })
      });
      if (!deleted.ok) throw new Error(`Could not delete test rule: ${deleted.status} ${await deleted.text()}`);
    }
  }, baseline);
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
  const ruleName = `Raid Varianten ${Math.random().toString(36).slice(2, 8)}`;
  await page.locator("[data-new-rule]").click();
  await page.locator("#name").fill(ruleName);
  await page.locator("[data-add-choice]").click();
  const weights = page.locator("[data-choice-weight]");
  await weights.nth(0).fill("60");
  await weights.nth(1).fill("40");
  await expect(page.locator("[data-weight-sum]")).toHaveText("60 + 40 = 100");
  await expect(page.locator("[data-weight-status]")).toHaveAttribute("data-valid", "true");
  await expect(page.locator("[data-page-save]")).toBeEnabled();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("Regel gespeichert.");

  const rule = page.locator("[data-rule-id]").filter({ hasText: ruleName });
  const toggle = rule.locator('[role="switch"]');
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(rule.locator('[role="switch"]')).toHaveAttribute("aria-checked", "false");
});
