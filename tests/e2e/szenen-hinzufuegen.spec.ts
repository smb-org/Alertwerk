import type { Locator, Page } from "@playwright/test";
import { widgetKindInfo, type WidgetKind, type WidgetView } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { layoutOf } from "./layout";
import { openScene } from "./navigation";
import { saveScene } from "./scene-controls";
import { settingsPath, type E2ESession } from "./session";

/*
 * Das Fenster „Hinzufügen“, gemessen und bedient. Was in welcher Szene liegt, steht meist nur in den Antworten: Der
 * Testkanal gehört auch den anderen Specs. Nur „Neu anlegen“ schreibt wirklich und räumt danach auf.
 */

const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;

type Where = "main" | "irl" | "pause";
const widgetsHere: Array<[string, WidgetKind, boolean]> = [["Hot Words", "hot_words", true], ["Sponsor-Banner", "text_image", true],
  ["Chat-Box", "web_page", false]];
const alertsHere: Array<[string, string]> = [["Raid-Banner", "channel.raid"], ["Follow-Leiste", "channel.follow"],
  ["Sub-Karte", "alertwerk.sub"], ["Kanalpunkte-Karte", "channel.channel_points_custom_reward_redemption.add"],
  ["Bits-Ticker", "channel.cheer"]];
/** Was fehlt: wenig wie auf dem Bild, oder genug, dass jede Spalte rollt. */
const few = { widgets: [["Social-Leiste", []], ["Gleich geht’s los", ["pause"]]] as Array<[string, Where[]]>,
  alerts: [["Geschenkregen", "channel.subscription.gift", []], ["Hype-Zug", "channel.hype_train.begin", ["irl"]]] as
    Array<[string, string | null, Where[]]> };
const many = { widgets: Array.from({ length: 16 }, (_, index): [string, Where[]] => [`Leiste ${String(index + 1)}`, index < 6 ? [] : ["pause"]]),
  alerts: [...few.alerts, ...Array.from({ length: 42 }, (_, index): [string, string | null, Where[]] =>
    [index === 0 ? "Ein Alert mit einem Namen von 40 Zeichen" : `Zusatz ${String(index)}`, index % 3 ? "channel.cheer" : null, []])] };

/** `crowd`: so viele Alerts liegen in der Szene, statt der fünf aus dem Bild. */
interface Filling { missing?: typeof few; isEmpty?: boolean; crowd?: number }

async function openFilled(page: Page, { missing = few, isEmpty = false, crowd = alertsHere.length }: Filling = {}): Promise<void> {
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  const answer = (path: string, change: (data: never) => unknown) => page.route(`**/api/c/4567${path}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const real = await route.fetch();
    await route.fulfill({ response: real, json: change(await real.json() as never) });
  });
  await answer("/alerts", (data: { alerts: Array<{ doc: object }> }) => {
    const here = isEmpty ? [] : Array.from({ length: crowd }, (_, index): [string, string] =>
      alertsHere[index] ?? [`Dabei ${String(index + 1)}`, "channel.cheer"]).map(([name, event], index) => ({ name, event, places: [{ overlay: "main",
      on: index !== 4, place: null }], frame: { w: 800, h: 300, x: 4 + index % 3 * 30, y: 8 + index % 2 * 40, sw: 22 } }));
    const away = missing.alerts.map(([name, event, places]) => ({ name, event,
      places: places.map((overlay) => ({ overlay, on: true, place: { x: 0, y: 0, sw: 20 } })), frame: { w: 800, h: 300, x: 1, y: 1, sw: 20 } }));
    return { ...data, alerts: [...here, ...away].map(({ name, event, places, frame }, index) => ({ ...data.alerts[0], id: 9001 + index,
      record_id: `dazu-alert-${String(index)}`, name, doc: { ...data.alerts[0]!.doc, frame }, places,
      used_by: event ? [{ name: "Regel", event }] : [] })) };
  });
  await answer("/widgets", (data: object) => {
    const all: Array<[string, WidgetKind, Where[], boolean]> = [
      ...(isEmpty ? [] : widgetsHere.map(([name, kind, shown]): [string, WidgetKind, Where[], boolean] => [name, kind, ["main"], shown])),
      ...missing.widgets.map(([name, places]): [string, WidgetKind, Where[], boolean] => [name, "text_image", places, false])];
    return { ...data, widgets: all.map(([name, kind, overlays, shown], index) => {
      const place = { x: 66, y: 8 + index * 22 % 60, sw: 25 };
      return { id: 801 + index, record_id: `dazu-widget-${String(index)}`, revision: 1, kind, name,
        settings: widgetKindInfo(kind)!.defaults(), place, places: overlays.map((overlay) => ({ overlay, place })),
        shown_in: shown ? ["main"] : [], live: null, chat: "ok", overlay_outdated: false, overlay_denied: false,
        content_print: "abdruck", address_host: kind === "web_page" ? "chat.example.org" : null,
        address_revision: kind === "web_page" ? 1 : null };
    }) };
  });
  await answer("/overlays", (data: { overlays: Array<{ key: string }> }) => {
    const main = { ...data.overlays.find((scene) => scene.key === "main")!, w: 1920, h: 1080, name: "Gaming", topfi: !isEmpty };
    const other = (key: string, name: string, topfi: boolean) => ({ ...main, key, name, record_id: `dazu-${key}`, revision: 1, topfi });
    return { ...data, overlays: [main, other("irl", "Just Chatting", isEmpty), other("pause", "Pause", false)] };
  });
  await answer("/config", (data: { config: object }) => ({ ...data, config: { ...data.config, scene_bg: { kind: "checker" },
    alert_box: { preset: "16:9", w: 1920, h: 1080 } } }));
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
  await page.evaluate(async () => { await document.fonts.ready; });
}

const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png`, animations: "disabled" });
};
const addButton = (page: Page) => page.locator("[data-scene-add]").filter({ visible: true });
const dialog = (page: Page) => page.getByRole("dialog");
const search = (page: Page) => dialog(page).getByRole("searchbox");
const item = (page: Page, name: string) => dialog(page).locator(".scene-add-have [data-item]").filter({ has: page.locator("strong", { hasText: name }) });
const row = (page: Page, target: string) => page.locator(`.scene-list-row[data-target-id="${target}"]`);

const kindEntry = (page: Page, kind: WidgetKind) => dialog(page).locator(`[data-add-kind="${kind}"]`);

async function boxOf(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  return (await locator.boundingBox())!;
}
async function expectInView(page: Page): Promise<void> {
  const { width, height } = page.viewportSize()!;
  const box = await boxOf(dialog(page));
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(height + 0.5);
}
/** Ziele unter 44 px im Fenster. */
const smallTargets = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("dialog[open] :is(button,input)")]
  .filter((element) => element.offsetWidth > 0).map((element) => ({ name: element.textContent, rect: element.getBoundingClientRect() }))
  .filter(({ rect }) => rect.width < 44 || rect.height < 44)
  .map(({ name, rect }) => `${name ?? ""}: ${String(rect.width)} × ${String(rect.height)}`));

for (const [width, height] of [[1519, 739], [1100, 739]] as const) {
  test(`the add window keeps its size at ${String(width)} x ${String(height)}, with few entries and with many`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openFilled(page);
    await shot(page, `${String(width)}x${String(height)}-knopf`);
    const head = await boxOf(page.locator(".scene-list-head").first());
    const button = await boxOf(addButton(page));
    expect(button.x + button.width).toBeLessThanOrEqual(head.x + head.width + 0.5);
    await addButton(page).click();
    await expect(search(page)).toBeFocused();
    await expectInView(page);
    const small = await boxOf(dialog(page));
    expect([small.width, small.height]).toEqual([660, 480]);
    // Der Innenabstand ist 16 px, und die rechte Spalte hat die Breite aus dem Entwurf.
    const inner = await boxOf(search(page));
    expect([inner.x - small.x, small.x + small.width - inner.x - inner.width]).toEqual([17, 17]);
    expect((await boxOf(dialog(page).locator(".scene-add-new"))).width).toBe(252);
    await shot(page, `${String(width)}x${String(height)}-wenig`);

    await openFilled(page, { missing: many });
    await addButton(page).click();
    const full = await boxOf(dialog(page));
    expect([full.width, full.height]).toEqual([660, 480]);
    await expect(page.locator(".scene-add-have .scene-add-scroll")).toHaveAttribute("data-more", "");
    await shot(page, `${String(width)}x${String(height)}-voll`);
    // Die Einträge rollen in ihrer Spalte; Titel, Suche und die Seite bleiben stehen.
    const title = await boxOf(dialog(page).getByRole("heading", { name: "Zu Gaming hinzufügen" }));
    await dialog(page).locator("[data-item]").first().hover();
    await page.mouse.wheel(0, 4000);
    await expect(page.locator(".scene-add-have .scene-add-scroll")).not.toHaveAttribute("data-more", "");
    expect(await boxOf(dialog(page).getByRole("heading", { name: "Zu Gaming hinzufügen" }))).toEqual(title);
    expect(await page.evaluate(() => [scrollX, scrollY, document.documentElement.scrollHeight <= innerHeight])).toEqual([0, 0, true]);
    expect((await layoutOf(page)).sideways).toEqual([]);

    await dialog(page).getByRole("button", { name: /^Alerts/u }).click();
    await shot(page, `${String(width)}x${String(height)}-alerts`);
    await dialog(page).getByRole("button", { name: /^Alle/u }).click();
    await search(page).fill("hype");
    await shot(page, `${String(width)}x${String(height)}-suche`);
    await search(page).fill("xyz");
    await expect(dialog(page).locator(".scene-add-have").getByText("Nichts gefunden.")).toBeVisible();
    expect(await boxOf(dialog(page))).toEqual(full);
    await shot(page, `${String(width)}x${String(height)}-nichts-gefunden`);
  });
}

/** Nach zwei Bildern, ohne zu warten: Ein späterer Abruf zeichnet neu und trüge die Marke nach. */
const hasMore = (page: Page, list: string): Promise<boolean> => page.evaluate((list) => new Promise<boolean>((done) => {
  requestAnimationFrame(() => requestAnimationFrame(() => done(document.querySelector(list)!.parentElement!.hasAttribute("data-more"))));
}), list);

test("a freshly opened window says at once that more entries follow below", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page, { missing: many });
  await addButton(page).click();
  await expect(search(page)).toBeFocused();
  expect(await hasMore(page, ".scene-add-have .scene-add-list")).toBe(true);
});

test("keyboard, browser back and a click beside the window: focus ends up where it belongs", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page);
  const address = page.url();
  await addButton(page).click();
  await page.keyboard.press("ArrowDown");
  await expect(item(page, "Social-Leiste")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(search(page)).toBeFocused();
  // Tab bleibt im Fenster.
  for (let step = 0; step < 14; step += 1) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest("dialog")))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(addButton(page)).toBeFocused();

  await addButton(page).click();
  await search(page).fill("social");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);

  await addButton(page).click();
  await page.goBack();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL(address);
  await expect(page.locator("[data-scene-overview]")).toBeVisible();

  await addButton(page).click();
  await page.mouse.click(1400, 700);
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator("[data-scene-own-settings]")).toBeVisible();

  await addButton(page).click();
  await search(page).fill("social");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(row(page, "widget:804")).toBeFocused();
  await expect(row(page, "widget:804")).toHaveAttribute("aria-current", "true");
  await expect(row(page, "widget:804")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("[data-scene-announce]")).toHaveText("„Social-Leiste“ kommt mit „Speichern“ dazu.");
  // Danach verlässt „Zurück“ wieder die Szene.
  await page.locator("[data-page-discard]").click();
  await page.goBack();
  await expect(page).not.toHaveURL(address);
});

test("with the list folded the button sits above the stage, and the chosen entry opens the list", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page);
  await page.getByRole("button", { name: "Liste ein- und ausklappen" }).click();
  const button = page.locator(".scene-bar [data-scene-add]");
  await button.click();
  await expectInView(page);
  expect((await boxOf(dialog(page))).x).toBeCloseTo((await boxOf(button)).x, 0);
  await shot(page, "1519x739-liste-eingeklappt");
  await item(page, "Geschenkregen").click();
  await expect(page.locator("[data-scene-list]")).toBeVisible();
  await expect(page.locator('.scene-list-row[aria-current="true"]')).toBeFocused();
  await expect(page.locator('.scene-list-row[aria-current="true"]')).toContainText("Geschenkregen");
});

test("an empty scene has the button as its main action", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page, { isEmpty: true });
  await expect(addButton(page)).toHaveCount(1);
  await expect(addButton(page)).toHaveClass(/btn-primary/u);
  await shot(page, "1519x739-leer");
});

test("at 390 px the window takes the width, one column at a time, with 44 px targets", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFilled(page);
  expect((await boxOf(addButton(page))).height).toBeGreaterThanOrEqual(44);
  await addButton(page).click();
  await expectInView(page);
  const small = await boxOf(dialog(page));
  await openFilled(page, { missing: many });
  await addButton(page).click();
  const full = await boxOf(dialog(page));
  expect([small, full]).toEqual([{ x: 8, y: 8, width: 374, height: 640 }, { x: 8, y: 8, width: 374, height: 640 }]);
  expect(await smallTargets(page)).toEqual([]);
  expect((await layoutOf(page)).sideways).toEqual([]);
  await shot(page, "390x844-vorhandenes");
  const scrolled = await page.evaluate(() => scrollY);
  await dialog(page).locator("[data-item]").first().hover();
  await page.mouse.wheel(0, 5000);
  await page.mouse.wheel(0, 5000);
  expect(await page.evaluate(() => scrollY)).toBe(scrolled);
  await dialog(page).getByRole("button", { name: "Neu anlegen" }).click();
  await expect(dialog(page).getByText("Neue Alerts legst du unter „Alerts“ an.")).toBeVisible();
  await expect(dialog(page).locator("[data-item]").first()).toBeHidden();
  await expect(kindEntry(page, "web_page")).toBeVisible();
  expect(await smallTargets(page)).toEqual([]);
  await shot(page, "390x844-neu");
  // Eine Bildschirmtastatur nimmt Höhe weg: Das Fenster folgt.
  await page.setViewportSize({ width: 390, height: 480 });
  await expect.poll(async () => (await boxOf(dialog(page))).height).toBe(464);
});

test("at 844 x 390 search, close and hits are reachable", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openFilled(page, { missing: many });
  await addButton(page).click();
  await expectInView(page);
  for (const part of [search(page), dialog(page).getByRole("button", { name: "Schließen" }), dialog(page).locator("[data-item]").first()]) {
    await expect(part).toBeInViewport({ ratio: 1 });
  }
  await shot(page, "844x390");
  const closeBox = await boxOf(dialog(page).getByRole("button", { name: "Schließen" }));
  expect(closeBox.y + closeBox.height).toBeLessThanOrEqual((await boxOf(search(page))).y);
  await item(page, "Leiste 1").first().click();
  await expect(page.locator('.scene-list-row[aria-current="true"]')).toBeInViewport({ ratio: 1 });
});

/* Der Editor als Ganzes. */

type Region = "Kopf" | "Liste" | "Bühne" | "Einstellungen";

/** Wo der Fokus steht und ob man ihn sieht. */
const focused = (page: Page) => page.evaluate(() => {
  const at = document.activeElement;
  if (!at || at === document.body) return { region: "body", isRinged: false, name: "body" };
  const region = [[".scene-head", "Kopf"], ["[data-scene-list]", "Liste"], ["[data-scene-middle]", "Bühne"], [".scene-settings-column", "Einstellungen"]]
    .find(([selector]) => at.closest(selector!))?.[1] ?? "anderswo";
  const style = getComputedStyle(at);
  return { region, isRinged: style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= 2,
    name: at.getAttribute("aria-label") ?? at.textContent?.trim().slice(0, 40) ?? at.tagName };
});

/** Eine Taste; danach steht der Fokus sichtbar auf etwas. */
async function press(page: Page, key: string): Promise<void> {
  await page.keyboard.press(key);
  await expect.poll(async () => { const { isRinged, region, name } = await focused(page); return isRinged ? "" : `${region}: ${name}`; },
    { message: `nach ${key}: kein sichtbarer Fokus` }).toBe("");
}

/** Tabulatortaste, bis das Ziel den Fokus hat. */
async function tabTo(page: Page, target: Locator, key: "Tab" | "Shift+Tab" = "Tab"): Promise<void> {
  for (let step = 0; step < 80; step += 1) {
    await press(page, key);
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error("Das Ziel ist mit der Tabulatortaste nicht zu erreichen.");
}

test("with keys alone: add, place, switch off, remove, bring back, test and save", async ({ page }) => {
  // Viele Schritte, jeder einzeln geprüft.
  test.slow();
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page);
  const saved: Array<{ alerts?: Array<{ id: number; placed?: boolean; on?: unknown }> }> = [];
  await page.route("**/api/c/4567/overlays/main/content", async (route) => {
    saved.push(route.request().postDataJSON() as (typeof saved)[number]);
    await route.fulfill({ status: 200, json: { not_shown: [] } });
  });

  // Kopf, Liste, Bühne, Einstellungen, in dieser Reihenfolge.
  await page.locator('[data-panel="scene"] .scene-back').focus();
  await press(page, "Shift+Tab");
  const regions: Region[] = [];
  for (let step = 0; step < 80; step += 1) {
    await page.keyboard.press("Tab");
    const { region, isRinged, name } = await focused(page);
    // Hinter der letzten Spalte endet die Seite.
    if (region === "body" || region === "anderswo") break;
    expect(isRinged, `${region}: ${name}`).toBe(true);
    if (regions.at(-1) !== region) regions.push(region as Region);
  }
  expect(regions).toEqual(["Kopf", "Liste", "Bühne", "Einstellungen"]);

  // Hinzufügen.
  await page.locator('[data-panel="scene"] .scene-back').focus();
  await tabTo(page, addButton(page));
  await press(page, "Enter");
  await expect(search(page)).toBeFocused();
  await page.keyboard.type("Geschenk");
  await press(page, "Enter");
  await expect(row(page, "9006")).toBeFocused();

  // Platzieren.
  const framed = page.locator('[data-scene-stage] [data-scene-id="9006"]');
  await tabTo(page, framed);
  await press(page, "Enter");
  const left = () => framed.evaluate((element) => (element as HTMLElement).style.left);
  const before = await left();
  await press(page, "ArrowRight");
  await expect.poll(left).not.toBe(before);
  await expect(framed).toBeFocused();

  // Zurück in die Liste: Sie hält auf der gewählten Zeile.
  await tabTo(page, row(page, "9006"), "Shift+Tab");
  for (let step = 0; step < 12 && !await row(page, "9001").evaluate((element) => element === document.activeElement); step += 1) {
    await press(page, "ArrowUp");
  }
  await expect(row(page, "9001")).toBeFocused();

  // Ausschalten, entfernen, zurückholen.
  await press(page, "Space");
  await expect(row(page, "9001")).toHaveAccessibleName(/wird ausgeschaltet/u);
  await press(page, "Delete");
  await expect(page.getByRole("button", { name: "Zurückholen: Raid-Banner", exact: true }).first()).toBeFocused();
  await press(page, "Enter");
  await expect(row(page, "9001")).toBeFocused();
  await expect(row(page, "9001")).not.toHaveAccessibleName(/wird entfernt/u);

  // Testen.
  const testButton = page.getByRole("button", { name: "Testen" });
  await tabTo(page, testButton, "Shift+Tab");
  await press(page, "Enter");
  await expect(page.getByRole("listbox", { name: "Alerts in dieser Szene" })).toBeFocused();
  await press(page, "Enter");
  await expect(page.locator("[data-scene-player]")).toBeVisible();
  await press(page, "Escape");
  await expect(page.locator("[data-scene-player]")).toHaveCount(0);
  await press(page, "Escape");
  await expect(testButton).toBeFocused();

  // Speichern.
  await tabTo(page, page.locator("[data-page-save]"), "Shift+Tab");
  await page.keyboard.press("Enter");
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]!.alerts).toEqual(expect.arrayContaining([expect.objectContaining({ id: 9006, placed: true }),
    expect.objectContaining({ id: 9001, on: false })]));
  await expect(page.locator("[data-page-save]")).toBeHidden();
  await expect.poll(async () => (await focused(page)).region).not.toBe("body");
});

for (const [width, height] of [[1519, 739], [390, 844]] as const) {
  test(`everything at once at ${String(width)} x ${String(height)}: full list, several chosen, one removed, both windows`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const isWide = width >= 900;
    await openFilled(page, { missing: many, crowd: 31 });
    const overflow = async () => (await layoutOf(page)).sideways;
    const pageScrolls = () => page.evaluate(() => document.documentElement.scrollHeight > innerHeight);
    await row(page, "9001").locator(".scene-list-title").click();
    if (!isWide) await page.locator("[data-scene-several]").click();
    await row(page, "9002").locator(".scene-list-title").click({ modifiers: isWide ? ["Shift"] : [] });
    await row(page, "9003").getByRole("button", { name: /^Entfernen/u }).click();
    await expect(row(page, "9003")).toHaveAccessibleName(/wird entfernt/u);
    expect(await overflow()).toEqual([]);
    if (isWide) expect(await pageScrolls()).toBe(false);
    await shot(page, `gesamt-${String(width)}-mehrere-und-entfernt`);

    await addButton(page).click();
    await expectInView(page);
    expect(await overflow()).toEqual([]);
    await shot(page, `gesamt-${String(width)}-hinzufuegen`);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Testen" }).click();
    const window_ = page.getByRole("dialog", { name: "Alert testen" });
    await expect(window_).toBeVisible();
    const [box, image] = [await boxOf(window_), await boxOf(page.locator("[data-scene-stage]"))];
    expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
    expect(box.x >= image.x + image.width || box.y >= image.y + image.height).toBe(true);
    expect(await overflow()).toEqual([]);
    await shot(page, `gesamt-${String(width)}-testen`);
    await page.keyboard.press("Escape");
    await expect(window_).toHaveCount(0);

    if (!isWide) return;
    for (const column of ["Liste", "Einstellungen"]) await page.getByRole("button", { name: `${column} ein- und ausklappen` }).click();
    await expect(page.locator("[data-scene-list]")).toBeHidden();
    expect(await overflow()).toEqual([]);
    expect(await pageScrolls()).toBe(false);
    await expect(page.locator("[data-scene-stage]")).toBeInViewport({ ratio: 1 });
    await shot(page, `gesamt-${String(width)}-eingeklappt`);
    await addButton(page).click();
    await expectInView(page);
    await shot(page, `gesamt-${String(width)}-eingeklappt-hinzufuegen`);
    await page.keyboard.press("Escape");
    // „Testen“ klappt die Einstellungen wieder auf.
    await page.getByRole("button", { name: "Testen" }).click();
    await expect(page.getByRole("dialog", { name: "Alert testen" })).toBeVisible();
    await expect(page.locator("[data-scene-settings]")).toBeVisible();
    expect(await pageScrolls()).toBe(false);
    await shot(page, `gesamt-${String(width)}-eingeklappt-testen`);
  });
}

/* „Neu anlegen“ mit dem echten Server. */

const api = <T>(page: Page, method: string, path: string, body: unknown = {}): Promise<T> => page.evaluate(async ([method, path, body]) => {
  const response = await fetch(`/api/c/4567${path}`, { method,
    ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body }) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}, [method, path, JSON.stringify(body)] as const) as Promise<T>;
const widgetsOf = async (page: Page) => (await api<{ widgets: WidgetView[] }>(page, "GET", "/widgets")).widgets;

async function openReal(page: Page): Promise<void> {
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
}

/** Löscht, was seit `before` dazukam. */
async function removeNew(page: Page, before: readonly WidgetView[]): Promise<void> {
  for (const widget of await widgetsOf(page)) {
    if (before.some(({ record_id }) => record_id === widget.record_id)) continue;
    await api(page, "DELETE", `/widgets/${String(widget.id)}`, { expected_revision: widget.revision, expected_record_id: widget.record_id });
  }
}

for (const [width, height] of [[1519, 739], [390, 844]] as const) {
  test(`a new widget of each kind at ${String(width)} x ${String(height)}: created, saved with the scene, switched on`, async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width, height });
    await openReal(page);
    const before = await widgetsOf(page);
    try {
      const size = `${String(width)}x${String(height)}`;
      const create = async (kind: WidgetKind) => {
        await addButton(page).click();
        if (width < 900) await dialog(page).getByRole("button", { name: "Neu anlegen" }).click();
        await kindEntry(page, kind).dblclick();
        await expect(dialog(page)).toHaveCount(0);
      };
      const content = page.locator("[data-scene-content]");
      await create("text_image");
      const name = content.locator("[data-widget-name]");
      await expect(name).toBeFocused();
      await expect(name).toBeInViewport({ ratio: 1 });
      await expect(page.locator("[data-toast]")).toContainText("angelegt. In der Szene gilt es erst mit „Speichern“.");
      const created = (await widgetsOf(page)).filter(({ record_id }) => before.every((old) => old.record_id !== record_id));
      expect(created.map(({ kind, places }) => [kind, places])).toEqual([["text_image", []]]);
      expect((await layoutOf(page)).sideways).toEqual([]);
      if (width >= 900) expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
      await shot(page, `neu-${size}-text-und-bild`);

      // Erst der Eintrag, dann mit der Szene gespeichert: Es liegt dort und ist an.
      await content.getByRole("button", { name: "Neuer Eintrag" }).click();
      await content.getByRole("textbox", { name: "Text", exact: true }).fill("Frisch angelegt");
      await saveScene(page);
      const saved = (await widgetsOf(page)).find(({ record_id }) => record_id === created[0]!.record_id)!;
      expect(saved.places.map(({ overlay }) => overlay)).toEqual(["main"]);
      expect(saved.shown_in).toEqual(["main"]);

      for (const kind of ["web_page", "hot_words"] as const) {
        // Hot Words gibt es nur einmal: Hat eine andere Spec eines angelegt, steht hier nichts zum Anlegen.
        if (kind === "hot_words" && before.some((widget) => widget.kind === kind)) continue;
        await create(kind);
        await expect(content.locator("[data-widget-name]")).toBeFocused();
        await expect(content.locator("[data-widget-name]")).toBeInViewport({ ratio: 1 });
        expect((await layoutOf(page)).sideways).toEqual([]);
        await shot(page, `neu-${size}-${kind}`);
      }

      // „Verwerfen“: Beide bleiben unter „Widgets“, und die Meldung führt dorthin.
      await page.locator("[data-page-discard]").click();
      const toast = page.locator("[data-toast]");
      await expect(toast).toContainText("unter „Widgets“.");
      await shot(page, `neu-${size}-verworfen`);
      await toast.getByRole("button", { name: "Zu „Widgets“" }).click();
      await expect(page.locator('[data-panel="widgets"] .wg-widget h2')).toHaveText("Fremde Seite");
    } finally { await removeNew(page, before); }
  });

  test(`blocked kinds and an unclear outcome at ${String(width)} x ${String(height)}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openFilled(page, { missing: many });
    await page.route("**/api/c/4567/widgets", (route) => route.request().method() === "POST"
      ? route.fulfill({ status: 500, json: { error: "internal" } }) : route.fallback());
    await addButton(page).click();
    const size = `${String(width)}x${String(height)}`;
    if (width < 900) await dialog(page).getByRole("button", { name: "Neu anlegen" }).click();
    await expect(kindEntry(page, "hot_words")).toContainText("Nur einmal, liegt schon hier");
    await expect(kindEntry(page, "text_image")).toContainText("Mehr als 10 Widgets „Text und Bild“ gehen nicht.");
    await expectInView(page);
    await shot(page, `neu-${size}-voll-und-gesperrt`);
    const full = await boxOf(dialog(page));
    await kindEntry(page, "web_page").click();
    await expect(dialog(page).getByRole("alert")).toHaveText(
      "Ob das Widget angelegt wurde, ist unklar. Steht es unter „Vorhandenes“, hole es von dort dazu.");
    await expect(kindEntry(page, "web_page")).toBeInViewport({ ratio: 1 });
    expect(await boxOf(dialog(page))).toEqual(full);
    expect((await layoutOf(page)).sideways).toEqual([]);
    await shot(page, `neu-${size}-unklar`);
  });
}

test("with keys alone: a new widget gets its entry, its place and is saved", async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 1519, height: 739 });
  await openReal(page);
  const before = await widgetsOf(page);
  const isNew = ({ record_id }: WidgetView) => before.every((old) => old.record_id !== record_id);
  try {
    await page.locator('[data-panel="scene"] .scene-back').focus();
    await tabTo(page, addButton(page));
    await press(page, "Enter");
    await expect(search(page)).toBeFocused();
    await tabTo(page, kindEntry(page, "text_image"));
    await press(page, "Enter");
    const content = page.locator("[data-scene-content]");
    await expect(content.locator("[data-widget-name]")).toBeFocused();
    const created = (await widgetsOf(page)).find(isNew)!;

    // Eintrag und Text.
    await tabTo(page, content.getByRole("button", { name: "Neuer Eintrag" }), "Shift+Tab");
    await press(page, "Enter");
    const text = content.getByRole("textbox", { name: "Text", exact: true });
    if (!await text.evaluate((element) => element === document.activeElement)) await tabTo(page, text);
    await page.keyboard.type("Nur mit Tasten");

    // Platzieren.
    const framed = page.locator(`[data-scene-stage] [data-scene-id="widget:${String(created.id)}"]`);
    await tabTo(page, framed, "Shift+Tab");
    await press(page, "Enter");
    const left = () => framed.evaluate((element) => (element as HTMLElement).style.left);
    const from = await left();
    await press(page, "Shift+ArrowRight");
    await expect.poll(left).not.toBe(from);
    await expect(framed).toBeFocused();

    await tabTo(page, page.locator("[data-page-save]"), "Shift+Tab");
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-page-save]")).toBeHidden();
    await expect.poll(async () => (await focused(page)).region).not.toBe("body");
    const saved = (await widgetsOf(page)).find(isNew)!;
    expect(saved.places.map(({ overlay }) => overlay)).toEqual(["main"]);
    expect(saved.shown_in).toEqual(["main"]);
    expect(saved.settings).toMatchObject({ items: [{ text: "Nur mit Tasten" }] });
  } finally { await removeNew(page, before); }
});

test("at 1100 x 739 the window shows every kind", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 739 });
  await openFilled(page);
  await addButton(page).click();
  for (const kind of ["text_image", "hot_words", "web_page"] as const) await expect(kindEntry(page, kind)).toBeInViewport({ ratio: 1 });
  await shot(page, "neu-1100x739-fenster");
});
