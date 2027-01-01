import { openLine, openScene, openView } from "./navigation";
import type { ViewId } from "../../src/dashboard/shell/views";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { settingsPath, type E2ESession } from "./session";
import { createStandardAlertDocument } from "../../src/composition-presets";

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
  await page.goto(settingsPath(JSON.parse(body) as E2ESession));
  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
  await page.evaluate(() => document.fonts.ready);
});

const openSection = async (page: Page, section: string) => {
  await openView(page, section as ViewId);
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
    await openSection(page, "team");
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
    await openScene(page);
    await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
    const rows = page.locator(".scene-list-row[data-target-id]");
    await expect(rows.first()).toBeVisible();
    const measure = (row: ReturnType<Page["locator"]>) => row.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const left = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
      const title = left(".scene-list-title strong");
      const actions = left(".scene-row-remove");
      return { box, iconLeft: left(".scene-eye svg").left, titleLeft: title.left, actionsRight: actions.right, actionsBottom: actions.bottom, titleTop: title.top - box.top,
        heading: document.querySelector(".scene-list-head h2")!.getBoundingClientRect().left };
    });
    // Oben steht Topfi, er hat kein Auge.
    const second = rows.nth(1);
    const before = await measure(second);
    await second.click();
    await expect(second).toHaveClass(/is-selected/);
    const after = await measure(second);
    expect(after.titleLeft, "Text springt nicht").toBe(before.titleLeft);
    expect(after.actionsRight, "Knöpfe springen nicht").toBe(before.actionsRight);
    expect(after.titleTop, "Zeile springt nicht").toBe(before.titleTop);
    expect(after.heading, "Überschrift und Inhalt auf einer Kante").toBeCloseTo(after.iconLeft, 0);
    expect(after.iconLeft - after.box.left, "links").toBeGreaterThanOrEqual(4);
    expect(after.box.right - after.actionsRight, "rechts").toBeGreaterThanOrEqual(4);
    expect(after.titleTop, "oben").toBeGreaterThanOrEqual(4);
    expect(after.box.bottom - after.actionsBottom, "unten").toBeGreaterThanOrEqual(4);
    // 64.84 muss in die Zahlenfelder passen (Topfi-Zeile).
    await page.locator('.scene-list-row[data-target-id="topfi"]').click();
    const clipped = await page.locator(".scene-values-fields input").evaluateAll((inputs: HTMLInputElement[]) =>
      inputs.filter((input) => input.scrollWidth > input.clientWidth).length);
    expect(clipped, "Zahlenfelder abgeschnitten").toBe(0);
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
    await openLine(page);
    const rows = page.locator("#rules [data-rule-id]:not(.fallback-row)");
    await expect(rows).toHaveCount(3);
    await expect(page.locator("[data-rule-warning]").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    if (selected) {
      // Eine Ebene zur Zeit: Die Wahl öffnet die Werkbank, gemessen wird zurück in der Liste.
      await rows.nth(1).locator(".rule-info").click();
      await page.locator("[data-pane-back]").click();
    }
    const geometry = await rows.evaluateAll((elements) => elements.map((row) => {
      const rect = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
      return { row: row.getBoundingClientRect(), handle: rect(".rule-edit"), toggle: rect(".rule-toggle"),
        info: rect(".rule-info") };
    }));
    for (const { row, handle, toggle, info } of geometry) {
      expect(handle.right, "Griff links vom Text").toBeLessThanOrEqual(info.left);
      expect(info.right, "Text links vom Schalter").toBeLessThanOrEqual(toggle.left);
      expect(Math.max(handle.top, toggle.top, info.top), "Griff, Schalter und Text teilen sich eine Zeile")
        .toBeLessThan(Math.min(handle.bottom, toggle.bottom, info.bottom));
      expect(toggle.top - row.top, "kein Leerraum über dem Schalter").toBeLessThanOrEqual(40);
      expect(row.bottom - info.bottom, "unten kein Leerraum").toBeLessThanOrEqual(20);
      expect(handle.width, "Griff bedienbar").toBeGreaterThanOrEqual(24);
    }
  });
}

const mockRules = async (page: Page, withHint: boolean) => {
  await page.route(/\/api\/c\/4567\/rules\?event_type=/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const { rules } = await response.json() as { rules: object[] };
    // Eine Regel ohne Bedingung vorn macht die folgenden unerreichbar und gibt ihnen den langen Hinweis.
    await route.fulfill({ response, json: { rules: [...[0, 1, 2].map((index) => ({ ...rules.at(-1), id: 9001 + index,
      record_id: `copy-${String(index)}`, position: index, name: `Kopie ${String(index + 1)}`, is_fallback: false,
      is_legacy_fallback: false, choices: [], cooldown_s: 0, priority: 0, always_actions: [{ type: "ignore", count_as: null }],
      conditions: withHint && index === 0 ? { v: 1, all: [] } : { v: 1, all: [{ field: "twitch.viewers", op: "gte", value: 30 - index }] } })),
      ...rules] } });
  });
};

for (const { width, height } of viewports) {
  for (const withHint of [false, true]) {
    test(`the switch sits beside the rule name${withHint ? " even with a multi-line hint" : ""} at ${String(width)} x ${String(height)}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mockRules(page, withHint);
      await page.reload();
      await openLine(page);
      const rows = page.locator("#rules [data-rule-id]:not(.fallback-row)");
      await expect(rows).toHaveCount(3);
      if (withHint) await expect(page.locator("[data-rule-warning]").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const geometry = await rows.evaluateAll((elements) => elements.map((row) => {
        const rect = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
        const hint = row.querySelector("[data-rule-warning]")?.getBoundingClientRect();
        return { name: rect(".rule-title strong"), toggle: rect(".rule-toggle"), handle: rect(".rule-edit"), hint: hint?.height ?? 0 };
      }));
      if (withHint) expect(Math.max(...geometry.map((row) => row.hint)), "mehrzeiliger Hinweis").toBeGreaterThan(30 * (width < 600 ? 1 : 0));
      for (const { name, toggle, handle } of geometry) {
        const middle = (box: { top: number; height: number }) => box.top + box.height / 2;
        const slack = 2; // Die Mitte einer einzeiligen Zeile darf um Subpixel neben der Namenszeile liegen.
        expect(middle(toggle), "Schalter neben dem Namen").toBeGreaterThanOrEqual(name.top - slack);
        expect(middle(toggle), "Schalter neben dem Namen").toBeLessThanOrEqual(name.top + name.height + slack);
        expect(middle(handle), "Griff neben dem Namen").toBeGreaterThanOrEqual(name.top - slack);
        expect(middle(handle), "Griff neben dem Namen").toBeLessThanOrEqual(name.top + name.height + slack);
      }
    });
  }
}

test("the rule list placeholders are as tall as the rows and reserve exactly their space on the phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await mockRules(page, false);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/api\/c\/4567\/rules\?event_type=/, async (route) => { await gate; await route.fallback(); });
  await page.reload();
  await openLine(page);
  await expect(page.locator(".rules-skeleton-row")).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready);
  const heights = (selector: string) => page.locator(selector).evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
  const placeholder = await heights(".rules-skeleton-row");
  const reserve = await page.locator(".rules-reserved").evaluate((element) => parseFloat(getComputedStyle(element).minHeight));
  release();
  await expect(page.locator("#rules [data-rule-id]")).toHaveCount(4);
  const rows = await heights("#rules [data-rule-id]");
  const list = await page.locator(".rules-reserved").evaluate((element) => element.getBoundingClientRect().height);
  for (const [index, height] of placeholder.entries()) expect(Math.abs(height - rows[index]!), "Platzhalter wie Zeile").toBeLessThanOrEqual(1);
  expect(list, "die Liste füllt die Reserve genau").toBeLessThanOrEqual(reserve + 1);
  expect(reserve, "keine leere Reserve übrig").toBeLessThanOrEqual(rows.reduce((sum, height) => sum + height, 0) + 1);
});

/** Je Reiter: eine Regel mit allen drei Chips, eine normale, „Alle Verlängerungen“ und „Sonst“. */
const mockNarrowList = async (page: Page) => {
  await page.route(/\/api\/c\/4567\/rules\?event_type=/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const type = new URL(route.request().url()).searchParams.get("event_type")!;
    const response = await route.fetch();
    const { rules } = await response.json() as { rules: Array<Record<string, unknown> & { is_fallback: boolean }> };
    const fallback = rules.find((rule) => rule.is_fallback)!;
    const rule = (id: number, name: string, change: object) => ({ ...fallback, id, record_id: `narrow-${String(id)}`,
      event_type: type, name, is_fallback: false, is_legacy_fallback: false, include_gifts: type === "alertwerk.sub",
      priority: 0, cooldown_s: 0, always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }],
      conditions: { v: 1, all: [{ field: "twitch.viewers", op: "gte", value: id }] }, ...change });
    const own = type === "channel.subscription.gift" ? [] : [
      rule(9002, "Große Unterstützung", { priority: 1, cooldown_s: 3600,
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }] }),
      rule(9001, "Normale Regel", {}),
      rule(9000, "Umstellung", { is_legacy_fallback: true, include_gifts: false })
    ];
    await route.fulfill({ response, json: { rules: [...own, { ...fallback, event_type: type }] } });
  });
};

for (const width of [360, 390, 601, 700, 1024, 1280, 1519]) {
  test(`rule names and sentences stay readable at ${String(width)} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 739 });
    await mockNarrowList(page);
    await page.reload();
    await openLine(page);
    for (const [tab, rowCount] of [["channel.raid", 4], ["channel.subscription.gift", 3]] as const) {
      await page.locator(`[data-rule-tabs] [data-event="${tab}"]`).click();
      const rows = page.locator("#rules [data-rule-id]");
      await expect(rows).toHaveCount(rowCount);
      await page.evaluate(() => document.fonts.ready);
      const geometry = await rows.evaluateAll((elements) => elements.map((row) => {
        const box = row.getBoundingClientRect();
        const info = row.querySelector(".rule-info")!.getBoundingClientRect();
        const end = box.right - Number.parseFloat(getComputedStyle(row).paddingRight);
        const outside = [...row.querySelectorAll("button, .chip")].filter((element) => {
          const part = element.getBoundingClientRect();
          return part.width > 0 && (part.left < box.left - 0.5 || part.right > box.right + 0.5);
        }).length;
        return { id: row.getAttribute("data-rule-id"), width: info.width, missing: end - info.right, outside };
      }));
      for (const row of geometry) {
        expect(row.width >= 200 || row.missing <= 1, `${tab} ${row.id!}: ${String(Math.round(row.width))} px`).toBe(true);
        expect(row.outside, `${tab} ${row.id!}: außerhalb der Zeile`).toBe(0);
      }
      for (const menu of await rows.locator(".rule-menu>summary").all()) await menu.click({ trial: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        "kein waagerechtes Scrollen").toBeLessThanOrEqual(0);
    }
  });
}

test("Karte „Zuletzt“ verschiebt das Testpult auf dem Handy nicht", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const event = { seq: 1, type: "channel.raid", status: "done", phase: null, user_name: "Beispiel", rule_name: "Raid",
    received_at: 1, is_test: 1 };
  await page.route("**/events?*", async (route) => { await held; await route.fulfill({ json: { events: [event] } }); });
  await page.route("**/events/1", (route) => route.fulfill({ json: { ...event, playback: { tts_text: null, scene: {
    canvas: { w: 1920, h: 1080 }, state: "normal", visual_ms: 1000, visible_ms: 1000, volume: 0, sound: null, tts: null,
    layers: [] } } } }));
  await page.reload();
  await openSection(page, "desk");
  const top = () => page.locator(".lv-state").evaluate((element) => element.getBoundingClientRect().top + window.scrollY);
  await expect(page.locator(".lv-blank")).toBeVisible();
  const before = await top();
  release();
  await expect(page.locator(".lv-last")).toBeVisible();
  expect(await top()).toBeCloseTo(before, 0);
});

test("the editor toolbar above the stage never overlaps, clips or moves the stage", async ({ page }) => {
  test.setTimeout(60_000);
  const id = await page.evaluate(async (doc) => {
    const response = await fetch("/api/c/4567/alerts", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Werkzeugleiste", doc, expected_revision: 0 }) });
    return (await response.json() as { id: number }).id;
  }, createStandardAlertDocument());
  await page.reload();
  await openSection(page, "alerts");
  await page.locator(`[data-alert-open="${String(id)}"]`).click();
  await expect(page.locator("[data-layer-list]")).toBeVisible();

  for (const [width, height] of [[1024, 700], [1280, 560], [1366, 768], [1519, 739], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    const stage = new Set<number>();
    for (const type of ["text", "shape", "avatar"]) {
      await page.locator(`[data-add-layer="${type}"]`).click();
      await expect(page.locator(".layer-toolbar [data-toolbar-action=motion]")).toBeVisible();
      const found = await page.evaluate(() => {
        const bar = document.querySelector(".canvas-tools")!.getBoundingClientRect();
        const items = [...document.querySelectorAll(".canvas-tools :is(button,summary,select,.toolbar-value,.toolbar-tag)")]
          .map((node) => ({ name: node.getAttribute("aria-label") ?? node.textContent ?? "", box: node.getBoundingClientRect() }))
          .filter(({ box }) => box.width > 0);
        const bad = items.flatMap((a, index) => [
          ...(a.box.left < bar.left - 1 || a.box.right > bar.right + 1 ? [`abgeschnitten: ${a.name}`] : []),
          ...items.slice(index + 1).filter((b) =>
            Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 1 &&
            Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 1).map((b) => `${a.name} × ${b.name}`)
        ]);
        const column = document.querySelector(".canvas-column")!.getBoundingClientRect();
        return { bad, stage: Math.round(document.querySelector(".canvas-stage-area")!.getBoundingClientRect().top - column.top) };
      });
      expect(found.bad, `${String(width)} px, ${type}`).toEqual([]);
      stage.add(found.stage);
    }
    expect(stage.size, `Bühne springt bei ${String(width)} px`).toBe(1);
  }
});
