import { expect, test, type Page } from "@playwright/test";
import type { E2ESession } from "./session";

const origin = () => `http://localhost:${process.env.E2E_PORT ?? 22175}`;

test.beforeEach(async ({ page }) => {
  const response = await page.context().request.post("/__test/session", { headers: { origin: origin() } });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
    url: `https://localhost:${process.env.E2E_PORT ?? 22175}`, secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  await page.goto((JSON.parse(body) as E2ESession).settings);
  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
  await page.evaluate(() => document.fonts.ready);
});

const openSection = async (page: Page, section: string) => {
  await page.locator(`[role="tab"][data-section="${section}"]`).click();
  await expect(page.locator(`[data-panel="${section}"]`)).toBeVisible();
};

const viewports = [{ width: 1519, height: 739 }, { width: 360, height: 740 }];

for (const { width, height } of viewports) {
  const at = ` at ${String(width)} x ${String(height)}`;

  test(`the event log reset button looks like the other small buttons${at}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openSection(page, "event-log");
    const reset = page.locator("[data-log-reset]");
    await expect(reset).toBeVisible();
    const style = (element: Element) => { const s = getComputedStyle(element);
      return { border: s.borderTopColor, background: s.backgroundColor, color: s.color, height: s.height }; };
    const reference = await page.evaluate(() => {
      const button = document.createElement("button");
      button.className = "btn-small";
      document.body.appendChild(button);
      const s = getComputedStyle(button);
      const result = { border: s.borderTopColor, background: s.backgroundColor, color: s.color, height: s.height };
      button.remove();
      return result;
    });
    expect(await reset.evaluate(style)).toEqual(reference);
  });

  test(`manager buttons keep their distance to the separators${at}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.route("**/api/c/4567/members", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      await route.fulfill({ json: { members: [{ user_id: "1", login: "besitzer", role: "owner" },
        ...[2, 3, 4].map((id) => ({ user_id: String(id), login: `manager_${String(id)}`, role: "manager" }))] } });
    });
    await page.reload();
    await openSection(page, "connection");
    const buttons = page.locator("[data-manager-list] .member-row button");
    await expect(buttons).toHaveCount(3);
    const gaps = await page.evaluate(() => [...document.querySelectorAll("[data-manager-list] .member-row")].flatMap((row) => {
      const button = row.querySelector("button");
      if (!button) return [];
      const rect = button.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      // The separator is the row's own bottom border or the next row's top border.
      return [{ above: rect.top - box.top, below: box.bottom - rect.bottom }];
    }));
    for (const gap of gaps) {
      expect(gap.above, "oben bis Trennlinie").toBeGreaterThanOrEqual(4);
      expect(gap.below, "unten bis Trennlinie").toBeGreaterThanOrEqual(4);
    }
  });

  test(`the counter name field and its create button are equally tall and aligned${at}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openSection(page, "counters");
    const input = page.locator(".counter-create-form input");
    const button = page.locator(".counter-create-form button[type=submit]");
    await expect(button).toBeVisible();
    const [field, action] = await Promise.all([input.boundingBox(), button.boundingBox()]);
    expect(action!.height).toBeCloseTo(field!.height, 0);
    if (width > 480) expect(action!.y + action!.height).toBeCloseTo(field!.y + field!.height, 0);
  });

  test(`the selected placement reaches beyond its content on all sides without shifting it${at}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openSection(page, "scene");
    await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
    const rows = page.locator(".scene-list-row[data-target-id]");
    await expect(rows.first()).toBeVisible();
    const measure = (row: ReturnType<Page["locator"]>) => row.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const left = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
      const title = left(".scene-list-title strong");
      const actions = left(".scene-list-title-actions");
      const controls = left("[data-scene-placement-controls]");
      return { box, titleLeft: title.left, actionsRight: actions.right, titleTop: title.top - box.top, controlsBottom: controls.bottom,
        controlsRight: controls.right, controlsLeft: controls.left,
        heading: document.querySelector(".scene-list h2")!.getBoundingClientRect().left,
        clipped: [...element.querySelectorAll<HTMLInputElement>("input")].filter((input) => input.scrollWidth > input.clientWidth).length };
    });
    const second = rows.nth(1);
    const before = await measure(second);
    await second.click();
    await expect(second).toHaveClass(/is-selected/);
    const after = await measure(second);
    expect(after.titleLeft, "Text springt nicht").toBe(before.titleLeft);
    expect(after.actionsRight, "Knöpfe springen nicht").toBe(before.actionsRight);
    expect(after.titleTop, "Zeile springt nicht").toBe(before.titleTop);
    expect(after.heading, "Überschrift und Inhalt auf einer Kante").toBeCloseTo(after.titleLeft, 0);
    expect(after.titleLeft - after.box.left, "links").toBeGreaterThanOrEqual(4);
    expect(after.box.right - Math.max(after.actionsRight, after.controlsRight), "rechts").toBeGreaterThanOrEqual(4);
    expect(after.titleTop, "oben").toBeGreaterThanOrEqual(4);
    expect(after.box.bottom - after.controlsBottom, "unten").toBeGreaterThanOrEqual(4);
    // 64.84 muss in die Zahlenfelder passen (Topfi-Zeile).
    const topfi = await measure(page.locator('.scene-list-row[data-target-id="topfi"]'));
    expect(topfi.clipped, "Zahlenfelder abgeschnitten").toBe(0);
  });
}

for (const selected of [false, true]) {
  test(`a rule row on the phone has no empty line above its switch${selected ? " when selected" : ""}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.route(/\/api\/c\/4567\/rules\?event_type=/, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const { rules } = await response.json() as { rules: object[] };
      // The first rule matches everything, so the next ones carry the "Wird nie erreicht" hint.
      await route.fulfill({ response, json: { rules: [0, 1, 2].map((index) => ({ ...rules.at(-1), id: 9001 + index,
        record_id: `copy-${String(index)}`, position: index, name: `Kopie ${String(index + 1)}`, is_fallback: false,
        is_legacy_fallback: false, choices: [], cooldown_s: 0, priority: 0, always_actions: [{ type: "ignore", count_as: null }],
        conditions: index === 0 ? { v: 1, all: [] } : { v: 1, all: [{ field: "twitch.viewers", op: "gte", value: 30 - index }] } })) } });
    });
    await page.reload();
    const rows = page.locator("#rules [data-rule-id]:not(.fallback-row)");
    await expect(rows).toHaveCount(3);
    await expect(page.locator("[data-rule-warning]").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    if (selected) await rows.nth(1).locator(".rule-info").click();
    const geometry = await rows.evaluateAll((elements) => elements.map((row) => {
      const rect = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
      return { row: row.getBoundingClientRect(), handle: rect(".rule-edit"), toggle: rect(".rule-toggle"),
        info: rect(".rule-info"), tags: rect(".rule-tags") };
    }));
    for (const { row, handle, toggle, info, tags } of geometry) {
      expect(handle.right, "Griff links vom Schalter").toBeLessThanOrEqual(toggle.left);
      expect(toggle.right, "Schalter links vom Text").toBeLessThanOrEqual(info.left);
      expect(Math.max(handle.top, toggle.top, info.top), "Griff, Schalter und Text teilen sich eine Zeile")
        .toBeLessThan(Math.min(handle.bottom, toggle.bottom, info.bottom));
      expect(toggle.top - row.top, "kein Leerraum über dem Schalter").toBeLessThanOrEqual(40);
      expect(tags.top, "Knöpfe unter dem Text").toBeGreaterThanOrEqual(info.bottom - 1);
      expect(row.bottom - tags.bottom, "unten kein Leerraum").toBeLessThanOrEqual(20);
      expect(handle.width, "Griff bedienbar").toBeGreaterThanOrEqual(24);
    }
  });
}
