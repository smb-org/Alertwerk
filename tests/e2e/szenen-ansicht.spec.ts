import type { BrowserContext, Page, WebSocket } from "@playwright/test";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { OVERLAY_NAME_MAX, type OverlayInfo } from "../../src/shared/overlays";
import { widgetKindInfo, type WidgetView } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { edgesOf, expectFocusVisible, layoutOf } from "./layout";
import { openScene, openView } from "./navigation";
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

async function api<T = unknown>(page: Page, method: string, path: string, body: unknown = {}): Promise<T> {
  const result = await page.evaluate(async ([method, path, body]) => {
    const response = await fetch(`/api/c/4567${path}`, { method,
      ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body }) });
    return { status: response.status, text: await response.text() };
  }, [method, path, JSON.stringify(body)] as const);
  expect(result.status, `${method} ${path}: ${result.text}`).toBeLessThan(300);
  return (result.text ? JSON.parse(result.text) : null) as T;
}

interface Stored { id: number; name: string; revision: number; record_id: string }

const scenesOf = async (page: Page): Promise<OverlayInfo[]> => (await api<{ overlays: OverlayInfo[] }>(page, "GET", "/overlays")).overlays;
const alertsOf = async (page: Page) => (await api<{ alerts: Array<Stored & { doc: { frame?: { x: number; y: number } } }> }>(
  page, "GET", "/alerts")).alerts;
const widgetsOf = async (page: Page): Promise<WidgetView[]> => (await api<{ widgets: WidgetView[] }>(page, "GET", "/widgets")).widgets;

/** Räumt Widgets, eigene Szenen und eigene Alerts weg, auch die eines abgebrochenen Laufs. */
async function removeOwn(page: Page): Promise<void> {
  const expected = ({ revision, record_id }: { revision: number | null; record_id: string | null }) =>
    ({ expected_revision: revision, expected_record_id: record_id });
  for (const widget of await widgetsOf(page)) await api(page, "DELETE", `/widgets/${String(widget.id)}`, expected(widget));
  for (const scene of await scenesOf(page)) {
    if (scene.name.startsWith(MARK)) await api(page, "DELETE", `/overlays/${scene.key}`, expected(scene));
  }
  for (const alert of await alertsOf(page)) {
    if (alert.name.startsWith(MARK)) await api(page, "DELETE", `/alerts/${String(alert.id)}`, expected(alert));
  }
}

/** Ein Alert ohne Sprache, der `text` zeigt, mit eigenem Rahmen. */
async function addAlert(page: Page, name: string, text: string, x = 10): Promise<number> {
  const doc = createStandardAlertDocument();
  const layers = doc.layers.map((layer) => layer.type === "text" && layer.role === "main" ? { ...layer, text } : layer);
  const { id } = await api<{ id: number }>(page, "POST", "/alerts", { name, expected_revision: 0,
    doc: { ...doc, layers, frame: { w: 1920, h: 1080, x, y: 20, sw: 30 }, tts: { ...doc.tts, enabled: false } } });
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
  const copy = (await scenesOf(page)).find(({ name }) => name === `${MARK} Kopie`)!;
  await expect.poll(async () => (await api<{ places: Array<{ overlay: string; on: boolean }> }>(page, "GET", `/alerts/${String(id)}`))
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
  const create = (kind: string, name: string) => api<WidgetView>(page, "POST", "/widgets",
    { kind, name, settings: widgetKindInfo(kind)!.defaults() });
  const widget = await create("hot_words", `${MARK} Wörter`);
  const empty = await create("text_image", `${MARK} Leer`);
  // Bis die Abos abgeglichen sind, ließe sich Hot Words nicht einblenden.
  await expect.poll(async () => (await widgetsOf(page)).find(({ id }) => id === widget.id)!.chat).toBe("local");
  const scene = await addScene(page, `${MARK} Ecke`);
  await page.reload();
  await openScene(page, scene.key);
  await waitForPlacements(page);
  await page.getByRole("button", { name: `Hinzufügen: ${widget.name}` }).click();
  await page.getByRole("button", { name: `Hinzufügen: ${empty.name}` }).click();

  const locked = eye(page, `${empty.name} in ${scene.name} einblenden`);
  await expect(locked).toHaveAttribute("aria-disabled", "true");
  await expect(locked).toHaveAccessibleDescription("Noch kein Eintrag.");
  await expect(rowOf(page, `widget:${String(empty.id)}`)).toContainText("Noch kein Eintrag.");

  const main = await openOverlay(context, await mainUrl(page));
  const further = await openOverlay(context, scene.url!);
  const shownOn = (overlay: Page) => overlay.locator(`#widgets [data-widget-id="${String(widget.id)}"]`);
  await eye(page, `${widget.name} in ${scene.name} einblenden`).click();
  await expect(shownOn(further.overlay)).toBeVisible();
  await expect(rowOf(page, `widget:${String(widget.id)}`)).toContainText("eingeblendet");
  await expect(shownOn(main.overlay)).toHaveCount(0);

  // „Nur diesen zeigen“ betrifft allein die Bühne im Editor. Dafür muss dort mehr als ein Ziel an sein.
  const switched = page.waitForResponse((response) => response.url().endsWith("/alerts/places"));
  await eye(page, `${MARK} Alert in ${scene.name} einschalten`).click();
  await switched;
  await waitForPlacements(page);
  const before = [main.received.length, further.received.length];
  const writes: string[] = [];
  page.on("request", (request) => { if (request.method() !== "GET") writes.push(request.url()); });
  await rowOf(page, `widget:${String(widget.id)}`).click();
  const stage = page.locator("[data-scene-stage] [data-scene-id]");
  const all = await stage.count();
  expect(all).toBeGreaterThan(1);
  await page.getByRole("button", { name: "Im Editor nur diesen zeigen" }).click();
  await expect(stage).toHaveCount(1);
  await page.getByRole("button", { name: "Im Editor alle zeigen" }).click();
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
  const saved = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().endsWith("/alerts/places"));
  await rowOf(page, second).focus();
  for (const key of ["ArrowRight", "ArrowRight", "Shift+ArrowDown"]) await page.keyboard.press(key);
  expect((await saved).status()).toBe(200);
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
  expect(writes).toEqual(["/api/c/4567/alerts/places"]);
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
  test(`list and editor scroll in one place, with flush cards, at ${String(width)} x ${String(height)}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signIn(page);
    await addAlert(page, `${MARK} Alert mit einem ziemlich langen Namen, der nicht in die Zeile passt`, "Text");
    const scene = await addScene(page, `${MARK} mit langem Namen, hochkant`.padEnd(OVERLAY_NAME_MAX, "x"));
    await page.reload();
    const panel = page.locator('[data-panel="scene"]');
    const flush = { left: 0, right: 0 };
    const check = async (name: string, cards: string[]) => {
      await page.evaluate(async () => { await document.fonts.ready; });
      if (process.env.SHOT_DIR) {
        await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${String(width)}x${String(height)}.png` });
        await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${String(width)}x${String(height)}-ganz.png`, fullPage: true });
      }
      const { sideways, scrollers, sticking } = await layoutOf(page);
      expect({ sideways, sticking }).toEqual({ sideways: [], sticking: [] });
      // Passt alles ins Fenster, rollt nichts; sonst nur die Seite.
      expect(scrollers.filter((item) => item !== "Seite")).toEqual([]);
      expect(await edgesOf(page, cards)).toEqual(Object.fromEntries(cards.map((card) => [card, flush])));
      await expectFocusVisible(page, panel);
    };

    await openView(page, "scene");
    await expect(page.locator(`[data-scene-row="${scene.key}"]`)).toBeVisible();
    await check("liste", [".sc-head", ".sc-list"]);
    await openScene(page, scene.key);
    await waitForPlacements(page);
    await check("editor", ["[data-scene-head]", "[data-scene-toolbar]", "[data-scene-view]"]);
  });
}
