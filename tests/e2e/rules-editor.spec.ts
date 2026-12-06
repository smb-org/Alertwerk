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
  await expect(page.locator("[data-weight-status]")).toHaveText("");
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

test("always and variant side-effect rows stay inside their cards at desktop and mobile widths", async ({ page }) => {
  const seeded = await page.evaluate(async () => {
    const alertsResponse = await fetch("/api/c/4567/alerts");
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    let alertId = alerts.alerts[0]?.id;
    if (alertId === undefined) {
      const createAlert = await fetch("/api/c/4567/alerts", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: `Satz layout alert ${crypto.randomUUID()}`, expected_revision: 0,
          doc: { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
            tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
            duration: { mode: "media", min_ms: 4000, max_ms: 15000 }, layers: [] } })
      });
      const createdAlert = await createAlert.json() as { id?: number; error?: string };
      if (!createAlert.ok || createdAlert.id === undefined) throw new Error(createdAlert.error ?? "Could not create layout alert.");
      alertId = createdAlert.id;
    }
    const counterResponse = await fetch("/api/c/4567/counters", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: `Satz layout ${crypto.randomUUID()}` })
    });
    const counter = await counterResponse.json() as { name?: string; error?: string };
    if (!counterResponse.ok || !counter.name) throw new Error(counter.error ?? "Could not create layout counter.");
    const counterName = counter.name;
    const response = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      // Migration 12 rule shape: the counter side effect remains in the selected variant's actions.
      body: JSON.stringify({ event_type: "channel.raid", name: `Satz layout ${crypto.randomUUID()}`,
        enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
        choices: [
          { weight_pct: 50, actions: [{ type: "alert", alert_id: alertId! }] },
          { weight_pct: 50, actions: [
            { type: "alert", alert_id: alertId! }, { type: "counter", counter: counterName, delta: 1 }
          ] }
        ], expected_revision: 0 })
    });
    const rule = await response.json() as { id?: number; error?: string };
    return { status: response.status, id: rule.id, error: rule.error };
  });
  expect(seeded.status, seeded.error).toBe(201);
  expect(seeded.id).toBeTruthy();
  await page.reload();
  const rule = page.locator(`#rules [data-rule-id="${String(seeded.id)}"]`);
  await expect(rule).toBeVisible();
  await rule.locator(".rule-info").click();
  const details = page.locator("[data-variant-actions-details]");
  await details.locator("summary").click();

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 360, height: 740 }]) {
    await page.setViewportSize(viewport);
    const addLink = page.locator("#extra [data-add-always]");
    await addLink.scrollIntoViewIfNeeded();
    const addGeometry = await page.evaluate(() => {
      const section = document.querySelector<HTMLElement>("#extra")!;
      const link = section.querySelector<HTMLElement>("[data-add-always]")!;
      return { section: section.getBoundingClientRect().toJSON(), link: link.getBoundingClientRect().toJSON(),
        whiteSpace: getComputedStyle(link).whiteSpace };
    });
    expect(Math.abs(addGeometry.link.x - addGeometry.section.x), "the add link starts at the section edge")
      .toBeLessThanOrEqual(1);
    expect(addGeometry.link.height, "the add link stays on one line").toBeLessThanOrEqual(32);
    expect(addGeometry.whiteSpace).toBe("nowrap");

    await details.scrollIntoViewIfNeeded();
    const variantAddLink = details.locator("[data-add-variant-action]");
    await variantAddLink.scrollIntoViewIfNeeded();
    const variantAddGeometry = await variantAddLink.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      whiteSpace: getComputedStyle(element).whiteSpace
    }));
    expect(variantAddGeometry.height, `the variant add link stays on one line at ${viewport.width}px`)
      .toBeLessThanOrEqual(32);
    expect(variantAddGeometry.whiteSpace).toBe("nowrap");
    if (viewport.width === 360) {
      const emptyVariant = page.locator("[data-choice-row]").first();
      const emptyVariantPlacement = await emptyVariant.evaluate((row) => {
        const addLink = row.querySelector<HTMLElement>("[data-add-variant-action]")!;
        const playbackSelects = row.querySelectorAll<HTMLElement>("[data-choice-actions] select");
        return { addTop: addLink.getBoundingClientRect().top,
          lastPlaybackBottom: playbackSelects.item(playbackSelects.length - 1)!.getBoundingClientRect().bottom };
      });
      expect(emptyVariantPlacement.addTop, "the empty variant add link follows its last playback select at 360px")
        .toBeGreaterThan(emptyVariantPlacement.lastPlaybackBottom);
    }
    const rowGeometry = await details.locator("[data-variant-action]").evaluate((element) => {
      const row = element.closest("[data-choice-row]")!;
      const box = (selector: string) => element.querySelector<HTMLElement>(selector)!.getBoundingClientRect().toJSON();
      return { card: row.getBoundingClientRect().toJSON(), type: box("[data-variant-kind]"),
        counter: box("[data-variant-counter]"), delta: box("[data-variant-delta]"),
        remove: box("[aria-label='Zusatzaktion entfernen']") };
    });
    for (const control of [rowGeometry.type, rowGeometry.counter, rowGeometry.delta, rowGeometry.remove]) {
      expect(control.x, `control left edge fits at ${viewport.width}px`).toBeGreaterThanOrEqual(rowGeometry.card.x);
      expect(control.x + control.width, `control right edge fits at ${viewport.width}px`)
        .toBeLessThanOrEqual(rowGeometry.card.x + rowGeometry.card.width + 1);
    }
    if (viewport.width > 700) {
      for (const control of [rowGeometry.counter, rowGeometry.delta, rowGeometry.remove]) {
        const typeCenter = rowGeometry.type.y + rowGeometry.type.height / 2;
        const controlCenter = control.y + control.height / 2;
        expect(Math.abs(controlCenter - typeCenter), `desktop variant controls share one line at ${viewport.width}px`)
          .toBeLessThanOrEqual(1);
      }
    } else {
      const typeCenter = rowGeometry.type.y + rowGeometry.type.height / 2;
      const removeCenter = rowGeometry.remove.y + rowGeometry.remove.height / 2;
      expect(Math.abs(removeCenter - typeCenter), "mobile remove stays beside the type selector").toBeLessThanOrEqual(1);
      expect(rowGeometry.counter.y).toBeGreaterThan(rowGeometry.type.y);
      expect(rowGeometry.delta.y).toBeGreaterThan(rowGeometry.counter.y);
    }
  }
});
