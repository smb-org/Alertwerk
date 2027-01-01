import type { Locator, Page } from "@playwright/test";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { widgetKindInfo } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { openScene } from "./navigation";
import { settingsPath, type E2ESession } from "./session";

/*
 * Das Fenster „Alert testen“, gemessen und mit echter Uhr abgespielt. Was in der Szene liegt, steht nur in den Antworten,
 * und kein Test erreicht den Testkanal: Er gehört auch den anderen Specs.
 */

const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;
const five = ["Raid-Banner", "Follow-Leiste", "Sub-Karte", "Kanalpunkte-Karte", "Bits-Ticker"];
const thirtyOne = Array.from({ length: 31 }, (_, index) => index === 3 ? "Ein Alert mit einem Namen von 40 Zeichen" : `Alert ${String(index + 1)}`);
const events = ["channel.raid", "channel.follow", "alertwerk.sub", "channel.channel_points_custom_reward_redemption.add", "channel.cheer"];

/** Der letzte Alert ist aus. Liefert, was an `/test` ging. */
async function openFilled(page: Page, names: readonly string[] = five,
  { soundId = null as number | null, durationMs = 4_000 } = {}): Promise<unknown[]> {
  const sent: unknown[] = [];
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  const answer = (path: string | RegExp, change: (data: never) => unknown) => page.route(path, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const real = await route.fetch();
    await route.fulfill({ response: real, json: change(await real.json() as never) });
  });
  await answer("**/api/c/4567/alerts", (data: { alerts: Array<{ doc: { tts: object } }> }) => ({ ...data, alerts: names.map((name, index) => {
    const base = data.alerts[0]!;
    return { ...base, id: 9001 + index, record_id: `test-alert-${String(index)}`, name, doc: { ...base.doc, sound_media_id: soundId,
      tts: { ...base.doc.tts, enabled: false }, duration: { mode: "fixed", min_ms: durationMs, max_ms: durationMs },
      frame: { w: 800, h: index === 0 ? 150 : 300, x: [22, 0, 3, 3, 0][index % 5], y: [12, 0, 14, 52, 40][index % 5], sw: [50, 100, 16, 16, 100][index % 5] } },
      places: [{ overlay: "main", on: index !== names.length - 1, place: null }] };
  }) }));
  await answer(/\/api\/c\/4567\/rules(\?.*)?$/u, (data: { rules: object[] }) => ({ ...data, rules: names.map((name, index) => ({ ...data.rules[0],
    id: 7001 + index, record_id: `test-regel-${String(index)}`, event_type: events[index % 5], is_fallback: false, name, choices: [],
    always_actions: [{ type: "alert", alert_id: 9001 + index }] })) }));
  await answer("**/api/c/4567/widgets", (data: object) => {
    const place = { x: 76, y: 6, sw: 20 };
    return { ...data, widgets: [{ id: 801, record_id: "test-widget", revision: 1, kind: "hot_words", name: "Hot Words",
      settings: widgetKindInfo("hot_words")!.defaults(), place, places: [{ overlay: "main", place }], shown_in: ["main"], live: null, chat: "ok",
      overlay_outdated: false, overlay_denied: false, content_print: "abdruck", address_host: null, address_revision: null }] };
  });
  await answer("**/api/c/4567/overlays", (data: { overlays: Array<{ key: string }> }) => ({ ...data, overlays: [
    { ...data.overlays.find((scene) => scene.key === "main")!, name: "Gaming", w: 1920, h: 1080, topfi: true }] }));
  await page.route("**/api/c/4567/test", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
  await expect(page.getByRole("button", { name: "Testen" })).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });
  return sent;
}

const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
};
const open = (page: Page) => page.getByRole("button", { name: "Testen" }).click();
const dialog = (page: Page) => page.getByRole("dialog", { name: "Alert testen" });
const stage = (page: Page) => page.locator("[data-scene-stage]");
const row = (page: Page, id: number) => page.locator(`.scene-list-row[data-target-id="${String(id)}"]`);
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

/** Ganz im Bild, über der unteren Leiste, und frei vom Szenenbild. */
async function expectClear(page: Page): Promise<void> {
  const [box, image] = [await boxOf(dialog(page)), await boxOf(stage(page))];
  const { width, height } = page.viewportSize()!;
  // Am Handy schweben die untere Leiste und, mit Ungespeichertem, der Speicherblock über dem Inhalt.
  const floating = width < 900 ? await page.locator(".rail,.savebar").filter({ visible: true }).all() : [];
  const bottom = Math.min(height, ...(await Promise.all(floating.map(boxOf))).map(({ y }) => y));
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(bottom);
  expect(box.x >= image.x + image.width || box.y >= image.y + image.height).toBe(true);
}
const overflow = (page: Page) => page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]);

for (const [width, height] of [[1519, 739], [1100, 739], [1000, 739]] as const) {
  test(`the test window lies beside the stage at ${String(width)} x ${String(height)} and plays there`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const sent = await openFilled(page);
    await row(page, 9001).locator(".scene-list-title").click();
    await open(page);
    await expectClear(page);
    const [box, column] = [await boxOf(dialog(page)), await boxOf(page.locator("[data-scene-settings]"))];
    expect([box.x, box.y, box.width]).toEqual([column.x, column.y, column.width]);
    const name = String(width);
    await shot(page, `${name}-ohne-haken`);
    const text = dialog(page).locator("[data-scene-test-text]");
    await expect(text).toHaveText("Spielt nur hier, nicht in OBS.");
    const before = await boxOf(stage(page));

    await dialog(page).getByRole("button", { name: "Abspielen" }).click();
    const player = page.locator("[data-scene-player]");
    await expect(player).toBeVisible();
    await expect(page.locator("[data-scene-playing]")).toHaveText("Raid-Banner spielt nur hier, nicht in OBS.");
    await expect.poll(async () => Number(await dialog(page).getByRole("progressbar").getAttribute("aria-valuenow"))).toBeGreaterThan(20);
    await shot(page, `${name}-spielt`);
    // Nichts verschiebt sich, und der Alert steht an seinem Platz.
    expect(await boxOf(stage(page))).toEqual(before);
    expect((await boxOf(dialog(page))).height).toBe(box.height);
    const at = await boxOf(player);
    expect(at.x).toBeCloseTo(before.x + before.width * 0.22, 0);
    expect(at.width).toBeCloseTo(before.width * 0.5, 0);
    await expect(page.locator("[data-scene-stage] .scene-frame")).toHaveCount(0);
    await expect(player).toHaveCount(0, { timeout: 8_000 });
    await expect(page.locator('[data-scene-stage] .scene-frame[data-scene-id="9001"]')).toBeVisible();
    expect(sent).toEqual([]);

    await dialog(page).getByLabel("Auch in OBS abspielen").check();
    await expect(text).toContainText("Zurzeit: Gaming.");
    await shot(page, `${name}-mit-haken`);
    expect((await boxOf(dialog(page))).height).toBe(box.height);
    // Darunter ist neben den Einstellungen kein Platz für die Liste.
    if (width >= 1100) {
      await row(page, 9005).locator("button[aria-pressed]").click();
      await expect(text).toContainText("ohne deine ungespeicherten Änderungen.");
      await shot(page, `${name}-mit-haken-ungespeichert`);
      expect((await boxOf(dialog(page))).height).toBe(box.height);
    }
    await dialog(page).getByRole("option", { name: "Bits-Ticker" }).click();
    await expect(text).toHaveText("In OBS spielt er nicht: Er ist in keiner gespeicherten Szene an.");
    await shot(page, `${name}-in-obs-nirgends`);
    await dialog(page).getByRole("option", { name: "Raid-Banner" }).click();
    await dialog(page).getByRole("button", { name: "Abspielen" }).click();
    await expect(page.locator("[data-scene-playing]")).toHaveText("Raid-Banner spielt hier und in OBS.");
    expect(sent).toHaveLength(1);
    await page.keyboard.press("Escape");
    await expect(player).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Testen" })).toBeFocused();
    expect(await overflow(page)).toEqual([0, 0]);
  });
}

test("31 alerts scroll in the window, not the page", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page, thirtyOne);
  await open(page);
  await expectClear(page);
  const list = dialog(page).getByRole("listbox");
  expect(await list.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await expect(list).toBeFocused();
  await shot(page, "1519-31-alerts");
  await page.keyboard.press("End");
  await expect(dialog(page).getByRole("option", { name: "Alert 31" })).toBeInViewport({ ratio: 1 });
  expect(await overflow(page)).toEqual([0, 0]);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

/** Jedes Tab-Ziel der Einstellungen: ob es ganz unter dem Fenster liegt und ob es die Tabulatortaste erreicht. */
const settingsStops = (page: Page) => page.evaluate(() => {
  const over = document.querySelector("[data-scene-test-window]")!.getBoundingClientRect();
  return [...document.querySelectorAll<HTMLElement>("[data-scene-settings] :is(button,input,select,textarea,summary,a[href])")]
    .filter((item) => item.checkVisibility()).map((item) => {
      const box = item.getBoundingClientRect();
      return { isField: item.matches("[data-scene-field]"), isCovered: box.top >= over.top && box.bottom <= over.bottom && box.left < over.right && box.right > over.left,
        isReachable: item.closest("[inert]") === null };
    });
});

test("the tab key skips what the test window covers, and nothing it reaches is hidden behind it", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page);
  await row(page, 9001).locator(".scene-list-title").click();
  await open(page);
  const stops = await settingsStops(page);
  expect(stops.filter(({ isField, isCovered }) => isField && isCovered).length).toBeGreaterThan(0);
  expect(stops.filter(({ isCovered, isReachable }) => isCovered && isReachable)).toEqual([]);

  // Rückwärts aus dem Fenster in die Einstellungen, soweit sie zu erreichen sind: Jedes Ziel ist zu sehen.
  const reached: boolean[] = [];
  for (let count = 0; count < 40; count += 1) {
    await page.keyboard.press("Shift+Tab");
    const clear = await page.evaluate(() => {
      const at = document.activeElement!;
      if (!at.closest("[data-scene-settings]")) return null;
      const box = at.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return hit !== null && hit.closest("[data-scene-test-window]") === null;
    });
    if (clear !== null) reached.push(clear);
  }
  expect(reached.length).toBe(stops.filter(({ isReachable }) => isReachable).length);
  expect(reached).not.toContain(false);

  await dialog(page).getByRole("button", { name: "Schließen" }).click();
  await expect(page.locator("[data-scene-settings] [inert]")).toHaveCount(0);
});

test("with the test window open, an image can be chosen although its window opens upwards, over what is covered", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page, five.slice(0, 1));
  const place = { x: 10, y: 10, sw: 30 };
  await page.route("**/api/c/4567/widgets", (route) => route.fulfill({ json: { widgets: [{ id: 802, record_id: "test-banner", revision: 1,
    kind: "text_image", name: "Banner", settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] }, place,
    places: [{ overlay: "main", place }], shown_in: ["main"], live: null, chat: "not_needed", overlay_outdated: false, overlay_denied: false,
    content_print: "abdruck", address_host: null, address_revision: null }] } }));
  await page.route("**/api/c/4567/media", (route) => route.fulfill({ json: { media: Array.from({ length: 24 }, (_, index) => ({ id: 8001 + index,
    name: `Bild ${String(index + 1).padStart(2, "0")}`, kind: "image", mime: "image/gif", bytes: 43, used_by: [],
    url: "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" })) } }));
  await page.reload();
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
  await page.locator('.scene-list-row[data-target-id="widget:802"] .scene-list-title').click();
  await open(page);
  const pick = page.locator("[data-scene-content] .image-pick");
  await pick.getByRole("button", { name: "Bild wählen" }).click();
  const images = page.getByRole("dialog", { name: "Bild wählen" });
  const [box, at, over] = [await boxOf(images), await boxOf(pick), await boxOf(dialog(page))];
  expect(box.y).toBeLessThan(at.y);
  expect(box.y).toBeLessThan(over.y + over.height);
  await shot(page, "1519-bildauswahl-ueber-testen");
  const search = images.getByRole("searchbox", { name: "Bilder suchen" });
  await expect(search).toBeFocused();
  await page.keyboard.type("Bild 0");
  await expect(images.getByRole("option")).toHaveCount(9);
  expect(await images.locator("[inert]").count()).toBe(0);
  await images.getByRole("option", { name: "Bild 01" }).click();
  await expect(images).toHaveCount(0);
  await expect(pick.locator(".image-pick-name")).toHaveText("Bild 01");
  await expect(pick.getByRole("button", { name: "Ändern" })).toBeFocused();
  await expect(dialog(page)).toBeVisible();
  // Was wirklich verdeckt ist, bleibt ausgenommen.
  await expect(page.locator("[data-scene-settings] [data-scene-field][inert]").first()).toBeAttached();
});

test("number fields that stay visible work with the test window open", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page, []);
  await page.locator('.scene-list-row[data-target-id="widget:801"] .scene-list-title').click();
  await open(page);
  const field = page.locator("[data-scene-settings] [data-scene-field]").first();
  await field.fill("70");
  await field.press("Enter");
  await expect(page.locator("[data-page-save]")).toBeVisible();
  await expect(dialog(page)).toBeVisible();
});

test("in one column the settings below the test window stay within reach", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFilled(page);
  await row(page, 9001).locator(".scene-list-title").click();
  await open(page);
  expect((await settingsStops(page)).filter(({ isReachable }) => !isReachable)).toEqual([]);
  await dialog(page).getByRole("button", { name: "Abspielen" }).click();
  await expect(page.locator("[data-scene-player]")).toBeVisible();
  const field = page.locator("[data-scene-settings] [data-scene-field]").first();
  await field.fill("30");
  await field.press("Enter");
  // Verschoben spielt er nicht weiter.
  await expect(page.locator("[data-scene-player]")).toHaveCount(0);
});

test("an empty scene has nothing to test", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openFilled(page, []);
  await open(page);
  await expect(dialog(page)).toContainText("In dieser Szene liegt kein Alert.");
  await shot(page, "1519-kein-alert");
});

for (const isDirty of [false, true]) test(`the test window fits between the stage and the bottom bar at 390 x 844${isDirty ? ", unsaved" : ""}`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFilled(page);
  if (isDirty) {
    await row(page, 9005).locator("button[aria-pressed]").click();
    await expect(page.locator(".savebar")).toBeVisible();
    await page.evaluate(() => scrollTo(0, 0));
  }
  const name = isDirty ? "390-ungespeichert" : "390";
  const listBelow = async () => (await boxOf(page.locator("[data-scene-list]"))).y - (await boxOf(stage(page))).y;
  const before = await listBelow();
  await open(page);
  await expectClear(page);
  const box = await boxOf(dialog(page));
  const shell = await boxOf(page.locator(".scene-view"));
  expect([box.x, box.width]).toEqual([shell.x, shell.width]);
  // Es liegt über der Liste und schiebt sie nicht.
  expect(await listBelow()).toBe(before);
  const small = await dialog(page).evaluate((element) => [...element.querySelectorAll<HTMLElement>("button,[role=option],label")]
    .map((item) => ({ text: item.textContent, height: item.getBoundingClientRect().height })).filter(({ height }) => height < 44));
  expect(small).toEqual([]);
  await shot(page, `${name}-offen`);
  await dialog(page).getByRole("button", { name: "Abspielen" }).click();
  await expect(page.locator("[data-scene-player]")).toBeVisible();
  await expect(stage(page)).toBeInViewport({ ratio: 0.99 });
  await expectClear(page);
  await page.waitForTimeout(600);
  await shot(page, `${name}-spielt`);
  expect((await overflow(page))[0]).toBe(0);
});

/* „Testen“ trifft den Dialog beim Verlassen. */

/** Eine Sekunde Rechteck bei 440 Hz, leise genug für jeden Rechner, auf dem es läuft. */
function wav(seconds: number): Buffer {
  const rate = 8_000;
  const data = Buffer.alloc(rate * seconds, 128);
  for (let index = 0; index < data.length; index += 1) data[index] = index % 18 < 9 ? 131 : 125;
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate, 28);
  head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34); head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

interface Leaving {
  sent: unknown[];
  /** Was an `…/content` ging. */
  saved: unknown[];
  /** Beantwortet das wartende Speichern. */
  answerSave: () => void;
}

/** Die Szene mit Ton, mit Ungespeichertem und einem Alert, der spielt. */
async function openPlaying(page: Page, { isLive = false } = {}): Promise<Leaving> {
  await page.addInitScript(() => {
    const media = new Set<HTMLMediaElement>();
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) { media.add(this); return play.call(this); };
    Object.assign(window, { playedMedia: media });
  });
  await page.setViewportSize({ width: 1519, height: 739 });
  const saved: unknown[] = [];
  let answerSave = (): void => undefined;
  await page.route("**/test-ton.wav", (route) => route.fulfill({ contentType: "audio/wav", body: wav(20) }));
  await page.route("**/api/c/4567/media", async (route) => {
    const real = await route.fetch();
    const data = await real.json() as { media: object[] };
    await route.fulfill({ response: real, json: { ...data, media: [...data.media, { id: 99, kind: "audio", name: "Ton", mime: "audio/wav",
      bytes: 160_044, duration_ms: 20_000, url: "/test-ton.wav" }] } });
  });
  if (isLive) await page.route("**/api/c/4567/status", (route) => route.fulfill({ json: {
    queue_size: 0, overlay_socket: { connected: true, count: 1, ready: true }, live_since: Date.now() - 60_000 } }));
  await page.route("**/api/c/4567/overlays/main/content", async (route) => {
    saved.push(route.request().postDataJSON());
    await new Promise<void>((resolve) => { answerSave = resolve; });
    await route.fulfill({ status: 204 });
  });
  const sent = await openFilled(page, five, { soundId: 99, durationMs: 20_000 });
  await row(page, 9005).locator("button[aria-pressed]").click();
  await expect(page.locator("[data-page-save]")).toBeVisible();
  await row(page, 9001).locator(".scene-list-title").click();
  await open(page);
  await dialog(page).getByRole("button", { name: "Abspielen" }).click();
  await expect.poll(() => sounding(page)).toBe(1);
  return { sent, saved, answerSave: () => answerSave() };
}

const sounding = (page: Page) => page.evaluate(() =>
  [...(window as unknown as { playedMedia: Set<HTMLMediaElement> }).playedMedia].filter((item) => !item.paused).length);

const leaveDialog = (page: Page) => page.locator("dialog[data-leave-ask]");
const liveDialog = (page: Page) => page.locator("dialog[data-live-ask]");
const backLink = (page: Page) => page.locator('[data-panel="scene"] .scene-back');

/** Nichts läuft mehr nach, und beim nächsten Öffnen ist der Haken aus. */
async function expectGone(page: Page): Promise<void> {
  await expect(page.locator("[data-scene-player]")).toHaveCount(0);
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(() => sounding(page)).toBe(0);
  await openScene(page);
  await open(page);
  await expect(dialog(page).getByLabel("Auch in OBS abspielen")).not.toBeChecked();
  await expect(dialog(page).getByRole("button", { name: "Abspielen" })).toBeVisible();
  expect(await sounding(page)).toBe(0);
}

test("leaving while an alert plays: cancel keeps playing and gives the focus back, discard leaves nothing behind", async ({ page }) => {
  await openPlaying(page);
  await dialog(page).getByLabel("Auch in OBS abspielen").check();
  const address = page.url();

  await backLink(page).focus();
  await page.keyboard.press("Enter");
  await expect(leaveDialog(page).getByRole("button", { name: "Abbrechen" })).toBeFocused();
  // Noch ist nichts verlassen: Das Bild spielt weiter.
  await expect(page.locator("[data-scene-player]")).toBeVisible();
  expect(await sounding(page)).toBe(1);
  await page.keyboard.press("Escape");
  await expect(leaveDialog(page)).toBeHidden();
  await expect(backLink(page)).toBeFocused();
  await expect(page.locator("[data-scene-player]")).toBeVisible();
  await expect(dialog(page).getByLabel("Auch in OBS abspielen")).toBeChecked();

  await page.keyboard.press("Enter");
  await leaveDialog(page).getByRole("button", { name: "Abbrechen" }).click();
  await expect(backLink(page)).toBeFocused();
  expect(page.url()).toBe(address);

  await page.keyboard.press("Enter");
  await leaveDialog(page).getByRole("button", { name: "Verwerfen" }).click();
  await expect(page.locator('[data-scene-row="main"]')).toBeVisible();
  await expectGone(page);
});

test("„Speichern“ in the dialog leaves only once the scene is saved", async ({ page }) => {
  const { saved, answerSave } = await openPlaying(page);
  const address = page.url();
  await backLink(page).click();
  await leaveDialog(page).getByRole("button", { name: "Speichern" }).click();
  await expect.poll(() => saved.length).toBe(1);
  // Die Antwort steht noch aus.
  await page.waitForTimeout(300);
  expect(page.url()).toBe(address);
  await expect(page.locator("[data-scene-overview]")).toBeVisible();
  answerSave();
  await expect(page.locator('[data-scene-row="main"]')).toBeVisible();
  await expectGone(page);
});

test("browser back with the live question open stays, asks no second time and keeps the draft", async ({ page }) => {
  const { saved, sent, answerSave } = await openPlaying(page, { isLive: true });
  const address = page.url();

  await page.goBack();
  await expect(leaveDialog(page)).toBeVisible();
  await expect.poll(() => page.url()).toBe(address);
  await leaveDialog(page).getByRole("button", { name: "Speichern" }).click();
  await expect(liveDialog(page).getByRole("button", { name: "Trotzdem speichern" })).toBeVisible();
  await page.evaluate(() => { history.back(); });
  await expect(liveDialog(page)).toBeHidden();
  await page.waitForTimeout(300);
  await expect(leaveDialog(page)).toBeHidden();
  expect(page.url()).toBe(address);
  await expect(page.locator("[data-page-save]")).toBeVisible();
  await expect(page.locator("[data-scene-player]")).toBeVisible();

  // Verneint: man bleibt.
  await backLink(page).click();
  await leaveDialog(page).getByRole("button", { name: "Speichern" }).click();
  await liveDialog(page).getByRole("button", { name: "Abbrechen" }).click();
  await page.waitForTimeout(300);
  await expect(leaveDialog(page)).toBeHidden();
  expect(page.url()).toBe(address);
  expect([saved, sent]).toEqual([[], []]);

  // Bejaht: erst gespeichert, dann gewechselt.
  await page.goBack();
  await leaveDialog(page).getByRole("button", { name: "Speichern" }).click();
  await liveDialog(page).getByRole("button", { name: "Trotzdem speichern" }).click();
  await expect.poll(() => saved.length).toBe(1);
  expect(page.url()).toBe(address);
  answerSave();
  await expect(page.locator('[data-scene-row="main"]')).toBeVisible();
  await expectGone(page);
});
