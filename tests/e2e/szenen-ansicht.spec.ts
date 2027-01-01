import type { BrowserContext, Locator, Page, WebSocket } from "@playwright/test";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { OVERLAY_NAME_MAX, type OverlayInfo } from "../../src/shared/overlays";
import { widgetKindInfo, type WidgetView } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { edgesOf, expectFocusVisible, focusFaults, layoutOf } from "./layout";
import { openLine, openScene, openView } from "./navigation";
import { intoFirstScene, placeWidget, showWidget, switchAlert } from "./scene-content";
import { addToScene, removeFromScene, saveScene } from "./scene-controls";
import { settingsPath, type E2ESession } from "./session";

/* Der Ort „Szenen“ im Dashboard neben echten Overlay-Seiten. */

const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;
/** Der Kanal gehört allen Specs: Was hier entsteht, trägt diesen Anfang und geht am Ende wieder. */
const MARK = "Ansicht";

async function signIn(page: Page): Promise<void> {
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
  await removeOwn(page);
}

const send = (page: Page, method: string, path: string, body: unknown) => page.evaluate(async ([method, path, body]) => {
  const response = await fetch(`/api/c/4567${path}`, { method,
    ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body }) });
  return { status: response.status, text: await response.text() };
}, [method, path, JSON.stringify(body)] as const);

const statusOf = async (page: Page, method: string, path: string, body: unknown): Promise<number> =>
  (await send(page, method, path, body)).status;

async function api<T = unknown>(page: Page, method: string, path: string, body: unknown = {}): Promise<T> {
  const result = await send(page, method, path, body);
  expect(result.status, `${method} ${path}: ${result.text}`).toBeLessThan(300);
  return (result.text ? JSON.parse(result.text) : null) as T;
}

interface Stored { id: number; name: string; revision: number; record_id: string }

const scenesOf = async (page: Page): Promise<OverlayInfo[]> => (await api<{ overlays: OverlayInfo[] }>(page, "GET", "/overlays")).overlays;
const alertsOf = async (page: Page) => (await api<{ alerts: Array<Stored & { doc: { frame?: { x: number; y: number } } }> }>(
  page, "GET", "/alerts")).alerts;
const widgetsOf = async (page: Page): Promise<WidgetView[]> => (await api<{ widgets: WidgetView[] }>(page, "GET", "/widgets")).widgets;

/** Räumt Widgets, eigene Regeln, Szenen und Alerts weg, auch die eines abgebrochenen Laufs. */
async function removeOwn(page: Page): Promise<void> {
  const expected = ({ revision, record_id }: { revision: number | null; record_id: string | null }) =>
    ({ expected_revision: revision, expected_record_id: record_id });
  for (const widget of await widgetsOf(page)) await api(page, "DELETE", `/widgets/${String(widget.id)}`, expected(widget));
  // Eine Regel hält ihren Alert fest und geht deshalb vor ihm.
  for (const rule of (await api<{ rules: Stored[] }>(page, "GET", "/rules")).rules) {
    if (rule.name?.startsWith(MARK)) await api(page, "DELETE", `/rules/${String(rule.id)}`, expected(rule));
  }
  // Eine Szene, in der Topfi liegt, lässt sich nicht löschen.
  const scenes = await scenesOf(page);
  if (scenes.some(({ name, topfi }) => topfi && name.startsWith(MARK))) {
    await api(page, "PUT", "/topfi/overlay", { overlay: "main" });
  }
  for (const scene of scenes) {
    if (scene.name.startsWith(MARK)) await api(page, "DELETE", `/overlays/${scene.key}`, expected(scene));
  }
  for (const alert of await alertsOf(page)) {
    if (!alert.name.startsWith(MARK)) continue;
    // Ein abgebrochener Test hält seinen Alert noch bis zur Frist.
    await expect.poll(() => statusOf(page, "DELETE", `/alerts/${String(alert.id)}`, expected(alert)), { timeout: 30_000 }).toBeLessThan(300);
  }
}

/** Ein Alert ohne Sprache, der `text` zeigt, mit eigenem Rahmen, in der ersten Szene. */
async function addAlert(page: Page, name: string, text: string, x = 10): Promise<number> {
  const doc = createStandardAlertDocument();
  const layers = doc.layers.map((layer) => layer.type === "text" && layer.role === "main" ? { ...layer, text } : layer);
  const { id } = await api<{ id: number }>(page, "POST", "/alerts", { name, expected_revision: 0,
    doc: { ...doc, layers, frame: { w: 1920, h: 1080, x, y: 20, sw: 30 }, tts: { ...doc.tts, enabled: false } } });
  await switchAlert(page, "main", id, true);
  return id;
}

const addScene = (page: Page, name: string): Promise<OverlayInfo> => api<OverlayInfo>(page, "POST", "/overlays", { name, w: 1280, h: 720 });

/** Öffnet eine Seite, wie OBS es tut, und sammelt, was bei ihr ankommt. */
async function openOverlay(context: BrowserContext, url: string) {
  const overlay = await context.newPage();
  const sockets: WebSocket[] = [];
  const received: Array<{ t: string; items?: unknown[] }> = [];
  overlay.on("websocket", (socket) => {
    sockets.push(socket);
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string" || !payload.startsWith("{")) return;
      const message = JSON.parse(payload) as { t: string; items?: unknown[] };
      if (message.t !== "ping" && message.t !== "pong") received.push(message);
    });
  });
  const response = await overlay.goto(url);
  expect(response!.status()).toBe(200);
  // Jede geladene Seite bekommt den Stand ihrer Widgets; erst dann sagt „nichts“ etwas aus.
  await expect.poll(() => received.some(({ t }) => t === "widgets")).toBe(true);
  return { overlay, received, sockets, alerts: () => received.filter(({ t }) => t === "alert") };
}

const mainUrl = async (page: Page): Promise<string> => (await scenesOf(page))[0]!.url!;

const rowOf = (page: Page, target: number | string) => page.locator(`.scene-list-row[data-target-id="${String(target)}"]`);
const eye = (page: Page, label: string) => page.getByRole("button", { name: label, exact: true });

async function waitForPlacements(page: Page): Promise<void> {
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
}

test.afterEach(async ({ page }) => { await removeOwn(page); });

test("a copy without one alert: the test plays in the first scene only, and the list says which pages are open", async ({ page, context }) => {
  await signIn(page);
  const id = await addAlert(page, `${MARK} Alert`, "Nur in der ersten");
  await openView(page, "scene");
  await page.getByRole("button", { name: "Szene hinzufügen" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(`${MARK} Kopie`);
  await dialog.getByLabel("Inhalt").selectOption("main");
  await dialog.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `${MARK} Kopie`, exact: true })).toBeVisible();
  await waitForPlacements(page);
  await eye(page, `${MARK} Alert in ${MARK} Kopie ausschalten`).click();
  await expect(eye(page, `${MARK} Alert in ${MARK} Kopie einschalten`)).toHaveAttribute("aria-pressed", "false");
  await saveScene(page);
  const copy = (await scenesOf(page)).find(({ name }) => name === `${MARK} Kopie`)!;
  expect((await api<{ places: Array<{ overlay: string; on: boolean }> }>(page, "GET", `/alerts/${String(id)}`))
    .places.find(({ overlay }) => overlay === copy.key)?.on).toBe(false);

  await page.getByRole("link", { name: "Szenen", exact: true }).and(page.locator(".scene-back")).click();
  const state = (key: string) => page.locator(`[data-scene-row="${key}"] .sc-state`);
  await expect(state(copy.key)).toHaveText("nicht geöffnet", { timeout: 30_000 });
  const main = await openOverlay(context, await mainUrl(page));
  const further = await openOverlay(context, copy.url!);
  // Die Liste fragt den Status in Abständen ab.
  await expect(state("main")).toHaveText("verbunden", { timeout: 30_000 });
  await expect(state(copy.key)).toHaveText("verbunden", { timeout: 30_000 });

  await api(page, "POST", "/test", { type: "alertwerk.test", force_alert_id: id, run_fx: false });
  await expect(main.overlay.locator("#canvas")).toContainText("Nur in der ersten");
  // Bis zum Ende: Auch danach hat die Kopie nichts bekommen.
  await expect(main.overlay.locator("#canvas [data-layer-id]")).toHaveCount(0, { timeout: 20_000 });
  expect(main.alerts()).toHaveLength(1);
  expect(further.alerts()).toEqual([]);
  await expect(further.overlay.locator("#canvas [data-layer-id]")).toHaveCount(0);
});

test("the eye shows a widget on the page of its scene only, a locked eye says why, and solo sends nothing", async ({ page, context }) => {
  await signIn(page);
  await addAlert(page, `${MARK} Alert`, "Steht nur im Editor");
  const create = async (kind: string, name: string) => intoFirstScene(page, await api<WidgetView>(page, "POST", "/widgets",
    { kind, name, settings: widgetKindInfo(kind)!.defaults() }));
  const widget = await create("hot_words", `${MARK} Wörter`);
  const empty = await create("text_image", `${MARK} Leer`);
  // Bis die Abos abgeglichen sind, ließe sich Hot Words nicht einblenden.
  await expect.poll(async () => (await widgetsOf(page)).find(({ id }) => id === widget.id)!.chat).toBe("local");
  const scene = await addScene(page, `${MARK} Ecke`);
  await page.reload();
  await openScene(page, scene.key);
  await waitForPlacements(page);
  await addToScene(page, widget.name);
  await addToScene(page, empty.name);

  const locked = eye(page, `${empty.name} in ${scene.name} einschalten`);
  await expect(locked).toHaveAttribute("aria-disabled", "true");
  await expect(locked).toHaveAccessibleDescription("Noch kein Eintrag.");
  await expect(rowOf(page, `widget:${String(empty.id)}`)).toContainText("Noch kein Eintrag.");

  const main = await openOverlay(context, await mainUrl(page));
  const further = await openOverlay(context, scene.url!);
  const shownOn = (overlay: Page) => overlay.locator(`#widgets [data-widget-id="${String(widget.id)}"]`);
  // Im Stream passiert erst mit „Speichern“ etwas: Widget und Alert hinzufügen in einer Anfrage. Beide sind von selbst an.
  await expect(eye(page, `${widget.name} in ${scene.name} ausschalten`)).toHaveAttribute("aria-pressed", "true");
  // „Nur Gewähltes“ betrifft allein die Bühne im Editor. Dafür muss dort mehr als ein Ziel an sein.
  await addToScene(page, `${MARK} Alert`);
  await expect(eye(page, `${MARK} Alert in ${scene.name} ausschalten`)).toHaveAttribute("aria-pressed", "true");
  await expect(shownOn(further.overlay)).toHaveCount(0);
  await saveScene(page);
  await expect(page.locator("[data-toast]")).toHaveText(`Szene gespeichert. „${empty.name}“ ist aus geblieben: Noch kein Eintrag.`);
  await expect(shownOn(further.overlay)).toBeVisible();
  await expect(rowOf(page, `widget:${String(widget.id)}`)).toContainText("an");
  await expect(shownOn(main.overlay)).toHaveCount(0);
  await waitForPlacements(page);
  const before = [main.received.length, further.received.length];
  const writes: string[] = [];
  page.on("request", (request) => { if (request.method() !== "GET") writes.push(request.url()); });
  await rowOf(page, `widget:${String(widget.id)}`).click();
  const stage = page.locator("[data-scene-stage] [data-scene-id]");
  const all = await stage.count();
  expect(all).toBeGreaterThan(1);
  await page.getByRole("button", { name: "Nur Gewähltes" }).click();
  await expect(stage).toHaveCount(1);
  await page.getByRole("button", { name: "Nur Gewähltes" }).click();
  await expect(stage).toHaveCount(all);
  expect(writes).toEqual([]);
  // Die Nachrichten kommen der Reihe nach: Die nächste gewollte ist die erste seit den Klicks.
  await api(page, "POST", `/widgets/${String(widget.id)}/hide`);
  await expect(shownOn(further.overlay)).toHaveCount(0);
  expect(further.received.slice(before[1]).map(({ t }) => t)).toEqual(["widgets"]);
  expect(main.received.slice(before[0]).map(({ t }) => t)).not.toContain("alert");
  await expect(shownOn(main.overlay)).toHaveCount(0);
});

test("two chosen alerts move together with one write and keep their places after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await signIn(page);
  const first = await addAlert(page, `${MARK} Links`, "Links", 10);
  const second = await addAlert(page, `${MARK} Rechts`, "Rechts", 40);
  await page.reload();
  await openScene(page);
  await waitForPlacements(page);
  await rowOf(page, first).click();
  await rowOf(page, second).click({ modifiers: ["Shift"] });
  await expect(page.locator("[data-selection-count]")).toHaveText("2 Alerts gewählt");
  await expect(page.locator('[data-scene-values="group"]')).toBeVisible();

  const writes: string[] = [];
  page.on("request", (request) => { if (request.method() === "PUT") writes.push(new URL(request.url()).pathname); });
  await page.locator(`[data-scene-stage] [data-scene-id="${String(second)}"]`).focus();
  for (const key of ["ArrowRight", "ArrowRight", "Shift+ArrowDown"]) await page.keyboard.press(key);
  expect(writes).toEqual([]);
  await saveScene(page);
  const placeOf = async (id: number) => {
    const { x, y } = (await alertsOf(page)).find((alert) => alert.id === id)!.doc.frame!;
    return [x, y];
  };
  expect(await placeOf(first)).toEqual([11, 25]);
  expect(await placeOf(second)).toEqual([41, 25]);

  await page.reload();
  await waitForPlacements(page);
  for (const [id, x] of [[first, "11"], [second, "41"]] as const) {
    await rowOf(page, id).click();
    await expect(page.locator(`[data-scene-field="x"][data-scene-id="${String(id)}"]`)).toHaveValue(x);
    await expect(page.locator(`[data-scene-field="y"][data-scene-id="${String(id)}"]`)).toHaveValue("25");
  }
  expect(writes).toEqual(["/api/c/4567/overlays/main/content"]);
});

test("a new address: copying gives it, and the page under the old one is done", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page);
  const scene = await addScene(page, `${MARK} Adresse`);
  await page.reload();
  await openScene(page, scene.key);
  const copied = async () => {
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await page.locator("[data-copy-overlay-url]").click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe("");
    return page.evaluate(() => navigator.clipboard.readText());
  };
  const old = await copied();
  expect(old).toBe(scene.url);
  const stale = await openOverlay(context, old);

  page.once("dialog", (dialog) => { void dialog.accept(); });
  await page.getByRole("button", { name: "Neue Adresse" }).click();
  await expect(page.locator("[data-toast]")).toContainText("Neue Adresse erzeugt.");
  const next = await copied();
  expect(next).not.toBe(old);
  expect(next).toBe((await scenesOf(page)).find(({ key }) => key === scene.key)!.url);
  await expect.poll(() => stale.sockets[0]!.isClosed()).toBe(true);
  expect((await context.request.get(old)).status()).toBe(404);
  await openOverlay(context, next);
});

test("a deleted scene comes back with „Rückgängig“", async ({ page }) => {
  await signIn(page);
  const scene = await addScene(page, `${MARK} Weg`);
  await page.reload();
  await openScene(page, scene.key);
  await waitForPlacements(page);
  page.once("dialog", (dialog) => { void dialog.accept(); });
  await page.getByRole("button", { name: "Szene löschen" }).click();
  const row = page.locator(`[data-scene-row="${scene.key}"]`);
  await expect(page.locator('[data-scene-row="main"]')).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(row).toContainText(scene.name);
  await expect(page.locator("[data-toast]")).toContainText("Szene zurückgeholt. Sie hat eine neue Adresse");
  expect((await scenesOf(page)).find(({ key }) => key === scene.key)!.url).not.toBe(scene.url);
});

for (const [width, height] of [[1519, 739], [1280, 470], [899, 740], [360, 740]] as const) {
  test(`the list scrolls with the page, the editor by column, with flush cards, at ${String(width)} x ${String(height)}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signIn(page);
    await addAlert(page, `${MARK} Alert mit einem ziemlich langen Namen, der nicht in die Zeile passt`, "Text");
    const scene = await addScene(page, `${MARK} mit langem Namen, hochkant`.padEnd(OVERLAY_NAME_MAX, "x"));
    await page.reload();
    const panel = page.locator('[data-panel="scene"]');
    const flush = { left: 0, right: 0 };
    const check = async (name: string, cards: string[], columns: string[] = []) => {
      await page.evaluate(async () => { await document.fonts.ready; });
      if (process.env.SHOT_DIR) {
        await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${String(width)}x${String(height)}.png` });
        await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${String(width)}x${String(height)}-ganz.png`, fullPage: true });
      }
      const { sideways, scrollers, sticking } = await layoutOf(page);
      expect({ sideways, sticking }).toEqual({ sideways: [], sticking: [] });
      // Passt alles ins Fenster, rollt nichts; sonst die Seite oder, wo sie es gibt, die Spalten, nie beides.
      expect(scrollers.filter((item) => !(columns.length > 0 ? columns : ["Seite"]).includes(item))).toEqual([]);
      expect(await edgesOf(page, cards)).toEqual(Object.fromEntries(cards.map((card) => [card, flush])));
      await expectFocusVisible(page, panel);
    };

    await openView(page, "scene");
    await expect(page.locator(`[data-scene-row="${scene.key}"]`)).toBeVisible();
    await check("liste", [".sc-head", ".sc-list"]);
    await openScene(page, scene.key);
    await waitForPlacements(page);
    await check("editor", ["[data-scene-head]", "[data-scene-view]"],
      width >= 900 && height >= 560 ? ["div.scene-list-scroll", "section.scene-column scene-settings-column"] : []);
  });
}

/** Ein Hot Words, das in den genannten Szenen liegt. */
async function addWidget(page: Page, name: string, overlays: string[]): Promise<WidgetView> {
  const widget = await api<WidgetView>(page, "POST", "/widgets",
    { kind: "hot_words", name, settings: widgetKindInfo("hot_words")!.defaults() });
  for (const overlay of overlays) await placeWidget(page, overlay, widget.id, { x: 5, y: 5, sw: 30 });
  // Bis die Abos abgeglichen sind, ließe sich Hot Words nicht einblenden.
  await expect.poll(async () => (await widgetsOf(page)).find(({ id }) => id === widget.id)!.chat).toBe("local");
  return widget;
}

/** Die Szenen, die dieser Kanal außer den eigenen dieser Spec hat: Erst ohne sie sind Zählungen eindeutig. */
async function onlyFirstScene(page: Page): Promise<OverlayInfo> {
  const scenes = await scenesOf(page);
  expect(scenes.map(({ key }) => key)).toEqual(["main"]);
  return scenes[0]!;
}

/** Spielt den Alert als Test und nennt die Nummer des Ereignisses. */
async function playTest(page: Page, id: number): Promise<number> {
  await api(page, "POST", "/test", { type: "alertwerk.test", force_alert_id: id, run_fx: false });
  return (await api<{ events: Array<{ seq: number }> }>(page, "GET", "/events?limit=1")).events[0]!.seq;
}

/** Wartet, bis der Test überall zu Ende ist: Erst dann steht fest, was das Ereignis nennt. */
async function waitForEnd(page: Page, seq: number): Promise<void> {
  await expect.poll(async () => (await api<{ event: { status: string } }>(page, "GET", `/events/${String(seq)}`)).event.status,
    { timeout: 30_000 }).toBe("done");
}

const headerStatus = (page: Page) => page.locator("[data-shell-status]");
const stage = (page: Page) => page.locator(".lv-stage");
const sceneSelect = (page: Page) => page.getByRole("combobox", { name: "Szene auf der Bühne" });
const widgetRow = (page: Page, name: string) => page.locator(".lv-widgets li").filter({ hasText: name });

test("an alert that is on in no scene is warned about in the gallery and the rule, and the jump leads to its eye", async ({ page }) => {
  await signIn(page);
  const first = await onlyFirstScene(page);
  const name = `${MARK} Niemand`;
  const id = await addAlert(page, name, "Nirgends");
  // Ausgeschaltet, damit keine andere Spec über diese Regel stolpert.
  const rule = await api<{ id: number }>(page, "POST", "/rules", { event_type: "channel.raid", name: `${MARK} Regel`,
    enabled: false, priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: id }] }], expected_revision: 0 });
  await addScene(page, `${MARK} Zweite`);
  await page.reload();

  const places = page.locator(`[data-alert-id="${String(id)}"] [data-alert-scenes]`);
  const warning = "In keiner Szene eingeschaltet, ist nirgends zu sehen";
  await openView(page, "alerts");
  await expect(places).toHaveText(`in ${first.name}`);
  await openScene(page);
  await waitForPlacements(page);
  await eye(page, `${name} in ${first.name} ausschalten`).click();
  await expect(eye(page, `${name} in ${first.name} einschalten`)).toHaveAttribute("aria-pressed", "false");
  await saveScene(page);
  await openView(page, "alerts");
  await expect(places).toContainText(warning);

  await openView(page, "rules");
  await openLine(page, "channel.raid");
  await page.locator(`#rules [data-rule-id="${String(rule.id)}"] .rule-info`).click();
  await expect(page.locator("[data-scene-note]")).toHaveText(warning);

  await openView(page, "alerts");
  await page.getByRole("button", { name: `Zu den Szenen: ${name}` }).click();
  await waitForPlacements(page);
  // Die Zahlenfelder gehören dem Gewählten.
  await expect(page.locator(`[data-scene-field="x"][data-scene-id="${String(id)}"]`)).toBeVisible();
  await eye(page, `${name} in ${first.name} einschalten`).click();
  await expect(eye(page, `${name} in ${first.name} ausschalten`)).toHaveAttribute("aria-pressed", "true");
  await saveScene(page);
  await openView(page, "alerts");
  await expect(places).toHaveText(`in ${first.name}`);
  await openView(page, "rules");
  await expect(page.locator("[data-scene-note]")).toHaveCount(0);
});

test("a new alert lies nowhere: every place says so, „Hinzufügen“ and „Speichern“ let it play, taken out it is refused", async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1519, height: 739 });
  await signIn(page);
  await onlyFirstScene(page);
  const { overlay } = await openOverlay(context, await mainUrl(page));
  const name = `${MARK} Neuling`;
  const nowhere = "Liegt in keiner Szene, ist nirgends zu sehen";

  await openView(page, "alerts");
  await page.locator("[data-alert-create]").click();
  await page.locator("[data-alert-name]").fill(name);
  // Ein neuer Alert ist leer.
  await page.locator(".layer-add-menu summary").click();
  await page.locator('[data-add-layer="shape"]').click();
  const gallery = (alert: number) => page.locator(`[data-alert-id="${String(alert)}"] [data-alert-scenes]`);
  const editor = page.locator("[data-editor-nowhere]");
  const desk = page.locator("[data-desk-unseen]");
  await expect(editor).toHaveCount(0);
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");
  await expect(editor).toContainText(nowhere);
  const { id } = (await alertsOf(page)).find((alert) => alert.name === name)!;
  await api(page, "POST", "/rules", { event_type: "alertwerk.test", name: `${MARK} Neuling-Regel`,
    enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: id }] }], expected_revision: 0 });
  await page.reload();
  await openView(page, "alerts");
  await expect(gallery(id)).toContainText(nowhere);
  await openView(page, "desk");
  await expect(desk).toContainText(`„${name}“: ${nowhere}.`);

  // Der Sprung öffnet das Fenster „Hinzufügen“ auf seinem Eintrag.
  await page.getByRole("button", { name: `Zu den Szenen: ${name}`, exact: true }).click();
  const entry = page.getByRole("dialog").locator(`[data-add-target="${String(id)}"]`);
  await expect(entry).toBeFocused();
  await expect(entry).toContainText("spielt nirgends");
  await page.keyboard.press("Enter");
  // Das Fenster geht zu, der Fokus steht auf der neuen Zeile.
  await expect(rowOf(page, id)).toBeFocused();
  await expect(page.locator(`[data-scene-stage] [data-scene-id="${String(id)}"]`)).toBeVisible();
  const status = async () => statusOf(page, "POST", "/test", { type: "alertwerk.test", force_alert_id: id, run_fx: false });
  expect(await status()).toBe(409);
  await saveScene(page);
  await expect(rowOf(page, id)).toContainText("spielt hier");
  await playTest(page, id);
  await expect(overlay.locator("#canvas .aw-layer").first()).toBeVisible();
  await expect(overlay.locator("#canvas .aw-layer")).toHaveCount(0, { timeout: 30_000 });

  await removeFromScene(page, name);
  await expect(rowOf(page, id)).toContainText("spielt dann nirgends");
  expect(await scenesOfAlert(page, id)).toEqual(["main"]);
  await saveScene(page);
  expect(await scenesOfAlert(page, id)).toEqual([]);
  const refused = await send(page, "POST", "/test", { type: "alertwerk.test", force_alert_id: id, run_fx: false });
  expect({ status: refused.status, error: (JSON.parse(refused.text) as { error: string }).error })
    .toEqual({ status: 409, error: "alert_not_in_scene" });
  await openView(page, "alerts");
  await expect(gallery(id)).toContainText(nowhere);
});

const scenesOfAlert = async (page: Page, id: number): Promise<string[]> =>
  (await api<{ places: Array<{ overlay: string }> }>(page, "GET", `/alerts/${String(id)}`)).places.map(({ overlay }) => overlay);

for (const [way, button] of [["added again", "Wieder hinzufügen"], ["discarded", "Änderung verwerfen"]] as const) {
  test(`an alert moved here while another tab takes it out does not come back by itself and can be ${way}`, async ({ page, context }) => {
    await page.setViewportSize({ width: 1519, height: 739 });
    await signIn(page);
    const name = `${MARK} Umstritten`;
    const id = await addAlert(page, name, "Umstritten");
    await page.reload();
    await openScene(page);
    await waitForPlacements(page);
    await rowOf(page, id).click();
    const x = page.locator(`[data-scene-field="x"][data-scene-id="${String(id)}"]`);
    await x.fill("33");
    await x.press("Tab");

    const other = await context.newPage();
    await other.goto(page.url());
    await waitForPlacements(other);
    await removeFromScene(other, name);
    await saveScene(other);
    await other.close();

    // Der erste Tab weiß noch nichts davon: Der Server lehnt ab, und nichts kommt still zurück.
    await page.bringToFront();
    const answer = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().endsWith("/overlays/main/content"));
    await page.locator("[data-page-save]").click();
    expect((await answer).status()).toBe(409);
    const away = rowOf(page, id);
    await expect(away).toContainText("nebenan entfernt");
    await expect(away).toContainText("deine Änderung ist nicht gespeichert");
    await expect(page.locator("[data-page-save]")).toBeVisible();
    expect(await scenesOfAlert(page, id)).toEqual([]);
    // Die Spalte ist schmal: Beide Wege stehen bündig untereinander und ganz darin.
    const [again, drop, list] = [(await away.getByText("Wieder hinzufügen").boundingBox())!,
      (await away.getByText("Änderung verwerfen").boundingBox())!, (await page.locator("[data-scene-list]").boundingBox())!];
    expect(again.x).toBe(drop.x);
    expect(drop.y).toBeGreaterThanOrEqual(again.y + again.height);
    for (const way of [again, drop]) expect(way.x + way.width).toBeLessThan(list.x + list.width);

    await away.getByRole("button", { name: `${button}: ${name}`, exact: true }).click();
    if (way === "discarded") {
      // Die Zeile geht, der Fokus bleibt in der Liste.
      await expect(away).toHaveCount(0);
      await expect(page.locator(".scene-list-row:focus")).toHaveCount(1);
      await expect(page.locator("[data-page-save]")).toBeHidden();
      expect(await scenesOfAlert(page, id)).toEqual([]);
      return;
    }
    await expect(x).toHaveValue("33");
    await saveScene(page);
    expect(await scenesOfAlert(page, id)).toEqual(["main"]);
    expect((await alertsOf(page)).find((alert) => alert.id === id)!.doc.frame!.x).toBe(33);
  });
}

for (const [width, height] of [[1519, 739], [390, 740]] as const) {
  test(`changed here and next door: nothing is saved until one of the two ways is chosen, at ${String(width)} x ${String(height)}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signIn(page);
    const name = `${MARK} Banner`;
    const id = await addAlert(page, name, "Banner", 10);
    const widget = await addWidget(page, `${MARK} Wörter`, ["main"]);
    await page.reload();
    await openScene(page);
    await waitForPlacements(page);
    const change = async (target: string | number, field: string, value: string) => {
      await rowOf(page, target).click();
      const input = page.locator(`[data-scene-field="${field}"][data-scene-id="${String(target)}"]`);
      await input.fill(value);
      await input.press("Tab");
    };
    await change(id, "x", "33");
    await change(`widget:${String(widget.id)}`, "x", "50");

    // Nebenan speichert jemand beide an einen anderen Platz.
    const nextDoor = async (alertX: number) => {
      const [alert, item] = [(await alertsOf(page)).find((entry) => entry.id === id)!, (await widgetsOf(page)).find((entry) => entry.id === widget.id)!];
      const at = (from: number, to: number) => ({ x: { from, to } });
      await api(page, "PUT", "/overlays/main/content", {
        alerts: [{ id, record_id: alert.record_id, ...at(alert.doc.frame!.x, alertX) }],
        widgets: [{ id: item.id, record_id: item.record_id, ...at(item.places[0]!.place.x, 20) }] });
    };
    await nextDoor(40);
    const answer = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().endsWith("/overlays/main/content"));
    await page.locator("[data-page-save]").click();
    expect((await answer).status()).toBe(409);

    const notice = page.locator("[data-scene-conflicts]");
    await expect(notice.getByRole("listitem")).toHaveText([`${name} liegt nebenan bei X 40`, `${widget.name} liegt nebenan bei X 20`]);
    await expect(rowOf(page, id)).toContainText("nebenan geändert");
    await expect(page.locator("[data-page-save]")).toBeDisabled();
    const keep = notice.getByRole("button", { name: "Meine Werte behalten" });
    if (width >= 900) {
      const box = (await page.locator("[data-scene-stage]").boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    } else {
      expect((await keep.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await notice.scrollIntoViewIfNeeded();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/nebenan-geaendert-${String(width)}.png` });

    await keep.click();
    await expect(notice).toHaveCount(0);
    await saveScene(page);
    expect((await alertsOf(page)).find((alert) => alert.id === id)!.doc.frame!.x).toBe(33);

    // Und einmal andersherum: Der Stand von nebenan gilt, zu speichern ist nichts mehr.
    await change(id, "x", "12");
    await nextDoor(60);
    await page.locator("[data-page-save]").click();
    await notice.getByRole("button", { name: "Stand von nebenan übernehmen" }).click();
    await expect(page.locator("[data-page-save]")).toBeHidden();
    await expect(page.locator(`[data-scene-field="x"][data-scene-id="${String(id)}"]`)).toHaveValue("60");
  });
}

test("taken out and fetched back by keyboard; taken out again it leaves with „Speichern“, and losing its last place is announced", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await signIn(page);
  await onlyFirstScene(page);
  const name = `${MARK} Gehend`;
  const id = await addAlert(page, name, "Geht");
  await page.reload();
  await openScene(page);
  await waitForPlacements(page);
  const frame = page.locator(`[data-scene-stage] [data-scene-id="${String(id)}"]`);
  const warning = page.locator("[data-scene-status]").getByText("1 Alert spielt dann nirgends");

  // Ausgeschaltet verliert er seinen einzigen Platz, entfernt auch.
  await rowOf(page, id).focus();
  await page.keyboard.press("Space");
  await expect(eye(page, `${name} in ${(await scenesOf(page))[0]!.name} einschalten`)).toHaveAttribute("aria-pressed", "false");
  await expect(rowOf(page, id)).toContainText("spielt dann nirgends");
  await expect(warning).toBeVisible();
  await expect(frame).toHaveClass(/is-ghost/u);
  await page.keyboard.press("Space");
  await expect(warning).toHaveCount(0);

  await page.keyboard.press("Delete");
  const back = rowOf(page, id).getByRole("button", { name: `Zurückholen: ${name}`, exact: true });
  await expect(back).toBeFocused();
  await expect(frame).toHaveCount(0);
  await expect(warning).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(rowOf(page, id)).toBeFocused();
  await expect(frame).toBeVisible();
  await expect(page.locator("[data-page-save]")).toBeHidden();

  await page.keyboard.press("Delete");
  await expect(back).toBeFocused();
  expect(await scenesOfAlert(page, id)).toEqual(["main"]);
  await saveScene(page);
  await expect(rowOf(page, id)).toHaveCount(0);
  expect(await scenesOfAlert(page, id)).toEqual([]);
});

for (const [width, height] of [[1519, 739], [390, 740]] as const) {
  test(`a hundred alerts outside the scene stay out of its list and scroll in the window at ${String(width)} x ${String(height)}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signIn(page);
    await addAlert(page, `${MARK} Vorlage`, "Text");
    // Hundert Kopien nur für die Ansicht: Der Server bekommt sie nie.
    await page.route("**/api/c/4567/alerts", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const body = await response.json() as { alerts: Array<Stored & { places: unknown[] }> };
      const sample = body.alerts.find((alert) => alert.name === `${MARK} Vorlage`)!;
      const copies = Array.from({ length: 100 }, (_, index) => ({ ...sample, id: 90_000 + index, record_id: `kopie-${String(index)}`,
        name: `Kopie ${String(index)} mit einem Namen, der nicht in die Zeile passt`, places: [] }));
      await route.fulfill({ response, json: { ...body, alerts: [...body.alerts, ...copies] } });
    });
    await page.reload();
    await openScene(page);
    await waitForPlacements(page);
    await expect(page.locator("[data-scene-list]")).not.toContainText("Kopie");
    await page.locator("[data-scene-list] [data-scene-add]").click();
    const rows = page.getByRole("dialog").locator("[data-add-target]");
    await expect(rows.filter({ hasText: "Kopie" })).toHaveCount(100);
    const { sideways, scrollers, sticking } = await layoutOf(page);
    // Das Fenster selbst liegt fest über der Seite, sonst klebt nichts.
    expect({ sideways, sticking }).toEqual({ sideways: [], sticking: ["dialog.float scene-add-window"] });
    expect(scrollers).toContain("div.scene-add-list");
    if (width >= 900) expect(scrollers).not.toContain("Seite");
    if (width < 900) {
      const box = (await rows.filter({ hasText: /Kopie 7 /u }).first().boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    await page.getByRole("dialog").getByRole("searchbox").fill("Kopie 42");
    await expect(rows).toHaveCount(1);
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/hundert-${String(width)}.png`, fullPage: true });
  });
}

test("a widget in two scenes says where it is shown, and „Überall einblenden“ reaches both pages", async ({ page, context }) => {
  await signIn(page);
  const first = await onlyFirstScene(page);
  const scene = await addScene(page, `${MARK} Ecke`);
  const widget = await addWidget(page, `${MARK} Wörter`, ["main", scene.key]);
  const main = await openOverlay(context, await mainUrl(page));
  const further = await openOverlay(context, scene.url!);
  const shownOn = (overlay: Page) => overlay.locator(`#widgets [data-widget-id="${String(widget.id)}"]`);
  await showWidget(page, "main", widget.id, true);
  await page.reload();

  await expect(shownOn(main.overlay)).toBeVisible();
  await expect(shownOn(further.overlay)).toHaveCount(0);
  const partly = `in 1 von 2 Szenen (${first.name})`;
  await openView(page, "desk");
  await expect(widgetRow(page, widget.name)).toContainText(partly);
  await openView(page, "widgets");
  const panel = page.locator('[data-panel="widgets"]');
  await expect(panel).toContainText(partly);
  await expect(panel.getByRole("button", { name: `In ${scene.name} platzieren`, exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "In der Szene platzieren" })).toHaveCount(0);

  await openView(page, "desk");
  await page.getByRole("button", { name: `Überall einblenden: ${widget.name}` }).click();
  await expect(shownOn(further.overlay)).toBeVisible();
  await expect(shownOn(main.overlay)).toBeVisible();
  await expect(widgetRow(page, widget.name)).toContainText(`in ${first.name}, ${scene.name}`);
  await expect(page.getByRole("button", { name: `Überall einblenden: ${widget.name}` })).toHaveCount(0);
  // Der Link ist weg, der Fokus steht auf dem Schalter.
  await expect(page.getByRole("button", { name: `Ausblenden: ${widget.name}` })).toBeFocused();

  await page.getByRole("button", { name: `Ausblenden: ${widget.name}` }).click();
  await expect(shownOn(main.overlay)).toHaveCount(0);
  await expect(shownOn(further.overlay)).toHaveCount(0);
});

test("„Hinzufügen zu“ puts a widget into the draft of a second scene, its page gets it with „Speichern“", async ({ page, context }) => {
  await signIn(page);
  const scene = await addScene(page, `${MARK} Ecke`);
  const widget = await addWidget(page, `${MARK} Wörter`, ["main"]);
  const further = await openOverlay(context, scene.url!);
  const shown = further.overlay.locator(`#widgets [data-widget-id="${String(widget.id)}"]`);
  const liesIn = async () => (await widgetsOf(page)).find(({ id }) => id === widget.id)!.places.map(({ overlay }) => overlay);
  await page.reload();
  await openView(page, "widgets");

  await page.getByRole("button", { name: `Zu ${scene.name} hinzufügen`, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: scene.name, exact: true })).toBeVisible();
  const frame = page.locator(`[data-scene-stage] [data-scene-id="widget:${String(widget.id)}"]`);
  await expect(frame).toBeFocused();
  await expect(eye(page, `${widget.name} in ${scene.name} ausschalten`)).toHaveAttribute("aria-pressed", "true");
  // Alles liegt erst im Entwurf.
  expect(await liesIn()).toEqual(["main"]);
  await expect(shown).toHaveCount(0);

  await saveScene(page);
  await expect(shown).toBeVisible();
  expect(await liesIn()).toEqual(["main", scene.key]);

  // Aus der Szene zu seinen Einstellungen und zurück.
  const name = page.locator('[data-panel="widgets"] [data-widget-name]');
  await page.getByRole("button", { name: "Unter „Widgets“ einstellen", exact: true }).click();
  await expect(name).toHaveValue(widget.name);
  await page.goBack();
  await waitForPlacements(page);
  await frame.dblclick();
  await expect(name).toHaveValue(widget.name);
});

test("the desk stage shows the chosen scene, replay plays in every scene, and the event names them", async ({ page, context }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const first = await onlyFirstScene(page);
  const id = await addAlert(page, `${MARK} Bühne`, "Auf der Bühne");
  const scene = await api<OverlayInfo>(page, "POST", "/overlays", { name: `${MARK} Hochkant`, w: 720, h: 1280 });
  const unused = await addScene(page, `${MARK} Leer`);
  await switchAlert(page, scene.key, id, true, { x: 50, y: 50, sw: 40 });
  const main = await openOverlay(context, await mainUrl(page));
  const further = await openOverlay(context, scene.url!);
  const seq = await playTest(page, id);
  await waitForEnd(page, seq);
  await page.reload();
  await openView(page, "desk");

  const area = stage(page).locator(".lv-area");
  const layer = area.locator("[data-layer-id]").filter({ hasText: "Auf der Bühne" });
  const boxes = async () => {
    const [frame, shown, text] = [(await stage(page).locator(".lv-frame").boundingBox())!,
      (await area.boundingBox())!, (await layer.boundingBox())!];
    return { width: shown.width / frame.width, left: (text.x - shown.x) / shown.width };
  };
  await expect(sceneSelect(page)).toHaveValue("main");
  await expect(layer).toBeVisible();
  await expect(area).not.toHaveAttribute("data-outline", "true");
  const inFirst = await boxes();
  expect(inFirst.width).toBeCloseTo(1, 2);

  await sceneSelect(page).selectOption(scene.key);
  await expect(area).toHaveAttribute("data-outline", "true");
  await expect(layer).toBeVisible();
  // Hochkant in 16:9: die Fläche schmal, der Alert darin an seinem eigenen Platz weiter rechts.
  await expect.poll(async () => (await boxes()).width).toBeCloseTo(720 / 1280 / (16 / 9), 2);
  expect((await boxes()).left).toBeGreaterThan(inFirst.left + .2);

  await sceneSelect(page).selectOption(unused.key);
  await expect(stage(page)).toContainText("In dieser Szene lief zuletzt nichts.");
  await expect(stage(page)).toContainText("Diese Szene ist nicht geöffnet.", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Nochmal abspielen" })).toBeDisabled();

  // Die Wahl bleibt beim Neuladen.
  await sceneSelect(page).selectOption(scene.key);
  await page.reload();
  await expect(sceneSelect(page)).toHaveValue(scene.key);
  await expect(layer).toBeVisible();
  const replay = page.getByRole("button", { name: "Nochmal abspielen" });
  await expect(replay).toHaveAccessibleDescription("spielt in allen Szenen des Alerts");
  await replay.click();
  await expect.poll(() => [main.alerts().length, further.alerts().length]).toEqual([2, 2]);

  await openView(page, "event-log");
  await page.locator(`[data-event-log-list] .event-log-row[data-event-seq="${String(seq)}"]`).click();
  const detail = page.locator("[data-event-log-detail]");
  await expect(detail).toContainText(`${first.name} (beendet)`);
  await expect(detail).toContainText(`${scene.name} (beendet)`);
  await expect(detail).not.toContainText(unused.name);
  await expect(detail).toContainText("„Erneut abspielen“ spielt in allen Szenen des Alerts.");
});

test("one closed page is no warning in the header, all pages closed is one, and „Verbindung“ lists each scene", async ({ page, context }) => {
  // Kopf und Liste fragen den Status nur alle 15 Sekunden ab.
  test.setTimeout(120_000);
  await signIn(page);
  const first = await onlyFirstScene(page);
  const scene = await addScene(page, `${MARK} Zweite`);
  const main = await openOverlay(context, await mainUrl(page));
  const further = await openOverlay(context, scene.url!);
  await page.reload();
  const slow = { timeout: 40_000 };
  await expect(headerStatus(page)).toHaveText("2 von 2 Szenen verbunden", slow);
  await openView(page, "connection");
  const state = (name: string) => page.locator(".ch-scenes li").filter({ hasText: name }).locator(".sc-state");
  await expect(state(first.name)).toHaveText("verbunden", slow);
  await expect(state(scene.name)).toHaveText("verbunden", slow);

  await further.overlay.close();
  await expect(headerStatus(page)).toHaveText("1 von 2 Szenen verbunden", slow);
  await expect(state(scene.name)).toHaveText("nicht geöffnet", slow);
  await expect(state(first.name)).toHaveText("verbunden");
  await expect(page.locator("[data-overlay-warning]")).toHaveCount(0);

  await main.overlay.close();
  const chip = page.locator("[data-overlay-warning]");
  await expect(chip).toHaveText("Keine Szene verbunden", slow);
  await chip.click();
  const popover = page.locator("[data-overlay-popover]");
  await expect(popover).toContainText("Jede Szene hat ihre eigene Adresse.");
  await popover.getByRole("link", { name: "Zu den Szenen" }).click();
  await expect(page.locator(`[data-scene-row="${scene.key}"]`)).toBeVisible();
  await expect(popover).toHaveCount(0);
});

test("Topfi moves from the page of one scene to the page of another, only with „Speichern“", async ({ page, context }) => {
  // Das Widget kommt aus dem Test, nichts geht an einen echten Dienst.
  await context.route(/^https:\/\/topfi\.example\//u, (route) => route.fulfill({ contentType: "text/html", body: "<p>Widget</p>" }));
  await signIn(page);
  const first = await onlyFirstScene(page);
  const scene = await api<OverlayInfo>(page, "POST", "/overlays", { name: `${MARK} Topfi`, w: 720, h: 1280 });
  await api(page, "PUT", "/topfi/secrets", { overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
    api_url: "https://topfi.example", api_key: "fixture-api-key" });
  try {
    await api(page, "PUT", "/topfi", { enabled: true });
    const main = await openOverlay(context, await mainUrl(page));
    const further = await openOverlay(context, scene.url!);
    const widgetOn = (overlay: Page) => overlay.locator("iframe#topfi");
    await expect(widgetOn(main.overlay)).toHaveCount(1, { timeout: 20_000 });
    await expect(widgetOn(further.overlay)).toHaveCount(0);

    await page.reload();
    await openScene(page, scene.key);
    await waitForPlacements(page);
    await addToScene(page, "Topfi");
    await expect(rowOf(page, "topfi")).toContainText("zieht hierher");
    // Bis „Speichern“ liegt er nur im Entwurf hier.
    expect((await scenesOf(page)).map(({ topfi }) => topfi)).toEqual([true, false]);
    await expect(widgetOn(main.overlay)).toHaveCount(1);
    await expect(widgetOn(further.overlay)).toHaveCount(0);
    await saveScene(page);
    // Die Seite lädt dafür einmal neu, weil sie ohne die Herkunft des Widgets ausgeliefert wurde.
    await expect(widgetOn(further.overlay)).toHaveCount(1, { timeout: 20_000 });
    await expect(widgetOn(main.overlay)).toHaveCount(0, { timeout: 20_000 });

    await openView(page, "topfi");
    await expect(page.getByRole("heading", { name: `So erscheint Topfi in „${scene.name}“` })).toBeVisible();
    const preview = page.locator('[data-panel="topfi"] .scene-ratio-preview');
    await expect.poll(async () => {
      const box = await preview.boundingBox();
      return box ? box.width / box.height : 0;
    }).toBeCloseTo(720 / 1280, 1);
    await openView(page, "alerts");
    await expect(page.locator("[data-topfi-tile]")).toContainText(`liegt in „${scene.name}“`);
    expect((await scenesOf(page)).map(({ topfi }) => topfi)).toEqual([false, true]);
    expect(first.topfi).toBe(true);
  } finally {
    await api(page, "PUT", "/topfi/overlay", { overlay: "main" });
    await api(page, "PUT", "/topfi", { enabled: false });
    await api(page, "DELETE", "/topfi/secrets");
  }
});

test("with one scene desk, widgets, gallery, header and connection show nothing about scenes", async ({ page, context }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const first = await onlyFirstScene(page);
  const id = await addAlert(page, `${MARK} Allein`, "Nur eine");
  const widget = await addWidget(page, `${MARK} Wörter`, ["main"]);
  const main = await openOverlay(context, await mainUrl(page));
  const seq = await playTest(page, id);
  await waitForEnd(page, seq);
  await page.reload();
  // Erst mit der gelesenen Liste sagt „nicht da“ etwas aus.
  const listRead = () => page.waitForResponse((response) => response.url().endsWith("/api/c/4567/overlays"));
  await expect(headerStatus(page)).toHaveText("Overlay verbunden · 1", { timeout: 30_000 });

  let read = listRead();
  await page.reload();
  await openView(page, "desk");
  await read;
  await expect(stage(page).locator("[data-layer-id]").filter({ hasText: "Nur eine" })).toBeVisible();
  await expect(page.locator(".lv-scene")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Nochmal abspielen" })).toHaveAccessibleDescription("");
  await expect(widgetRow(page, widget.name)).toContainText("Ausgeblendet");
  await expect(widgetRow(page, widget.name)).not.toContainText("Szene");

  await openView(page, "widgets");
  const panel = page.locator('[data-panel="widgets"]');
  await expect(panel.getByRole("button", { name: "In der Szene platzieren" })).toBeVisible();
  await expect(panel.locator(".wg-scenes")).toHaveCount(0);
  await expect(panel.locator(".wg-state")).not.toContainText("Szene");

  await openView(page, "alerts");
  await expect(page.locator(`[data-alert-id="${String(id)}"]`)).toBeVisible();
  await expect(page.locator("[data-alert-scenes]")).toHaveCount(0);
  await expect(page.locator("[data-topfi-tile]")).toContainText("Feste Box · in der Szene platzierbar");

  await openView(page, "connection");
  await expect(page.locator(".ch-scenes li")).toHaveText([`${first.name}verbunden`]);

  read = listRead();
  await page.reload();
  await openView(page, "event-log");
  await page.locator(`[data-event-log-list] .event-log-row[data-event-seq="${String(seq)}"]`).click();
  await read;
  const detail = page.locator("[data-event-log-detail]");
  await expect(detail).toContainText("Abspiel-ID");
  await expect(detail.locator("dt").filter({ hasText: /^Szenen$/u })).toHaveCount(0);
  expect(main.alerts()).toHaveLength(1);
});

for (const [width, height] of [[1519, 739], [1280, 470], [899, 740], [360, 740]] as const) {
  test(`desk, widgets, gallery and connection hold two scenes at ${String(width)} x ${String(height)}`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await signIn(page);
    const long = (text: string) => `${MARK} ${text}`.padEnd(OVERLAY_NAME_MAX, "x");
    const scene = await api<OverlayInfo>(page, "POST", "/overlays", { name: long("hochkant mit langem Namen"), w: 720, h: 1280 });
    const id = await addAlert(page, `${MARK} Alert`, "Text");
    const widget = await addWidget(page, `${MARK} Wörter`, ["main", scene.key]);
    const nowhere = await addAlert(page, `${MARK} Nirgends`, "Text");
    await switchAlert(page, "main", nowhere, false);
    await switchAlert(page, scene.key, id, true);
    await showWidget(page, "main", widget.id, true);
    const main = await openOverlay(context, await mainUrl(page));
    await page.reload();

    const check = async (name: string, panel: string, controls: Locator[], scrollsItself = false) => {
      await page.evaluate(async () => { await document.fonts.ready; });
      if (process.env.SHOT_DIR) {
        await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${String(width)}x${String(height)}.png`, fullPage: true });
      }
      const { sideways, scrollers, sticking } = await layoutOf(page);
      // Die Ereignis-Chips der Galerie rollen am Handy quer, so ist die Zeile gebaut.
      expect(sideways.filter((item) => item !== "div.gallery-filter")).toEqual([]);
      // Im Pult rollt der Ereignisstrom für sich.
      if (!scrollsItself) expect({ sticking, scrollers: scrollers.filter((item) => item !== "Seite") })
        .toEqual({ sticking: [], scrollers: [] });
      await expect(page.locator(panel)).toBeVisible();
      for (const control of controls) expect(await focusFaults(page, control)).toEqual([]);
    };

    await expect(headerStatus(page)).toHaveText("1 von 2 Szenen verbunden", { timeout: 30_000 });
    await openView(page, "desk");
    await expect(widgetRow(page, widget.name)).toContainText("in 1 von 2 Szenen");
    await sceneSelect(page).selectOption(scene.key);
    await expect(stage(page)).toContainText("Diese Szene ist nicht geöffnet.");
    await check("pult", '[data-panel="desk"]',
      [sceneSelect(page), page.getByRole("button", { name: `Überall einblenden: ${widget.name}` })], true);

    await openView(page, "widgets");
    await check("widgets", '[data-panel="widgets"]',
      [page.getByRole("button", { name: `In ${scene.name} platzieren`, exact: true })]);

    await openView(page, "alerts");
    await expect(page.locator(`[data-alert-id="${String(nowhere)}"] [data-alert-scenes]`)).toContainText("In keiner Szene");
    await check("galerie", '[data-panel="alerts"]', [page.getByRole("button", { name: `Zu den Szenen: ${MARK} Nirgends` })]);

    await openView(page, "connection");
    await expect(page.locator(".ch-scenes li")).toHaveCount(2);
    await check("verbindung", '[data-panel="connection"]', [page.locator(".ch-scenes-link")]);
    await main.overlay.close();
  });
}
