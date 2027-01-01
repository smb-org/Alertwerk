import type { BrowserContext, Page, WebSocket } from "@playwright/test";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import type { WidgetView } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { openScene, openView } from "./navigation";
import { intoFirstScene, placeTopfi, placeWidget, showWidget, switchAlert } from "./scene-content";
import { saveScene } from "./scene-controls";
import { settingsPath, type E2ESession } from "./session";

const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;

async function openSettings(page: Page): Promise<void> {
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
}

const api = <T>(page: Page, method: string, path: string, body: unknown = {}): Promise<T> => page.evaluate(async ([method, path, body]) => {
  const response = await fetch(`/api/c/4567${path}`, { method,
    ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body }) });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}, [method, path, JSON.stringify(body)] as const) as Promise<T>;

/** Legt eine Szene an. Der Alert ist danach nur in ihr eingeschaltet, nicht in der ersten. */
async function addScene(page: Page, name: string, onlyAlertId?: number): Promise<{ key: string; url: string }> {
  const scene = await api<{ key: string; url: string }>(page, "POST", "/overlays", { name, w: 1280, h: 720 });
  if (onlyAlertId === undefined) return scene;
  await switchAlert(page, scene.key, onlyAlertId, true);
  await switchAlert(page, "main", onlyAlertId, false);
  return scene;
}

/** Öffnet eine Seite, wie OBS es tut, und wartet auf ihr `hello`. */
async function openOverlay(context: BrowserContext, url: string) {
  const overlay = await context.newPage();
  const sockets: WebSocket[] = [];
  const alerts: string[] = [];
  /** Alles, was die Seite bekommt, der Reihe nach. */
  const received: Array<{ t: string; [field: string]: unknown }> = [];
  let hellos = 0;
  overlay.on("websocket", (socket) => {
    sockets.push(socket);
    socket.on("framesent", ({ payload }) => { if (String(payload).includes('"t":"hello"')) hellos += 1; });
    socket.on("framereceived", ({ payload }) => {
      const text = String(payload);
      if (text.startsWith('{"t":"alert"')) alerts.push(text);
      if (!text.startsWith("{")) return;
      const message = JSON.parse(text) as { t: string };
      if (message.t !== "ping" && message.t !== "pong") received.push(message);
    });
  });
  const response = await overlay.goto(url);
  expect(response!.status()).toBe(200);
  await expect.poll(() => hellos).toBe(1);
  return { overlay, policy: response!.headers()["content-security-policy"]!, sockets, alerts, received,
    isConnected: () => sockets.length === 1 && !sockets[0]!.isClosed() };
}

test("eine weitere Szene öffnet und verbindet sich unter ihrem eigenen Link", async ({ page, context }) => {
  await openSettings(page);
  const { links } = await api<{ links: { overlay: string } }>(page, "GET", "/links");
  const scene = await addScene(page, "IRL");
  expect(new URL(scene.url).pathname).toMatch(/^\/s\//u);

  const main = await openOverlay(context, links.overlay);
  const further = await openOverlay(context, scene.url);
  await expect(further.overlay.locator("#root")).toBeAttached();
  expect(further.policy).toContain("frame-src https:;");
  expect(new URL(further.sockets[0]!.url()).search).toBe("?r=overlay");
  const connections = async () =>
    (await api<{ overlay_socket: { count: number } }>(page, "GET", "/status")).overlay_socket.count;
  await expect.poll(connections).toBe(2);
  expect([main.isConnected(), further.isConnected()]).toEqual([true, true]);

  // Ein neuer Link der ersten Szene trennt nur deren Seite: Die andere ist als ihre eigene Szene verbunden.
  await api(page, "POST", "/links/overlay/rotate");
  await expect.poll(() => main.sockets[0]!.isClosed()).toBe(true);
  await expect.poll(connections).toBe(1);
  expect(further.isConnected()).toBe(true);
});

test("ein Alert, der nur in einer weiteren Szene an ist, spielt dort und nicht in der ersten", async ({ page, context }) => {
  await openSettings(page);
  const { links } = await api<{ links: { overlay: string } }>(page, "GET", "/links");
  const doc = createStandardAlertDocument();
  const layers = doc.layers.map((layer) => layer.type === "text" && layer.role === "main" ? { ...layer, text: "Nur hier" } : layer);
  const { id } = await api<{ id: number }>(page, "POST", "/alerts", { name: "Nur in Gaming", expected_revision: 0,
    doc: { ...doc, layers, tts: { ...doc.tts, enabled: false } } });
  const scene = await addScene(page, "Gaming", id);
  // Die erste Szene ist die jüngere Seite: Käme es nur auf das letzte hello an, spielte sie.
  const further = await openOverlay(context, scene.url);
  const main = await openOverlay(context, links.overlay);

  await api(page, "POST", "/test", { type: "alertwerk.test", force_alert_id: id, run_fx: false });
  await expect(further.overlay.locator("#canvas")).toContainText("Nur hier");
  const token = (url: string): string => new URL(url).pathname.split("/").at(-1)!;
  expect(further.alerts).toHaveLength(1);
  expect(further.alerts[0]).not.toContain(token(links.overlay));
  expect((JSON.parse(further.alerts[0]!) as { scene: { place: unknown } }).scene.place)
    .toEqual({ scene: { w: 1280, h: 720 }, x: 0, y: 0, sw: 100 });
  // Bis zum Ende: Auch danach hat die erste Szene nichts bekommen.
  await expect(further.overlay.locator("#canvas [data-layer-id]")).toHaveCount(0, { timeout: 20_000 });
  expect(main.alerts).toEqual([]);
  await expect(main.overlay.locator("#canvas [data-layer-id]")).toHaveCount(0);
  expect([main.isConnected(), further.isConnected()]).toEqual([true, true]);
});

test("der OBS-Szenenwechsel geht an die Seite, deren Adresse #obs= trägt, auch in einer weiteren Szene", async ({ page, context }) => {
  await openSettings(page);
  const { links } = await api<{ links: { overlay: string } }>(page, "GET", "/links");
  const scene = await addScene(page, "Mit OBS");
  const frames = { sent: [] as string[][], received: [] as string[][] };
  // An diesem Port antwortet niemand: Es zählt nur, wer gefragt wird und antwortet.
  for (const url of [`${scene.url}#obs=127.0.0.1:9&pw=geheim`, links.overlay, `${scene.url}#obs=nicht/lesbar`]) {
    const [sent, received]: [string[], string[]] = [[], []];
    frames.sent.push(sent);
    frames.received.push(received);
    const overlay = await context.newPage();
    overlay.on("websocket", (socket) => {
      if (!new URL(socket.url()).pathname.endsWith("/ws")) return;
      socket.on("framesent", ({ payload }) => { sent.push(String(payload)); });
      socket.on("framereceived", ({ payload }) => { received.push(String(payload)); });
    });
    await overlay.goto(url);
    await expect.poll(() => sent.some((text) => text.includes('"t":"hello"'))).toBe(true);
  }
  const caps = frames.sent.map((sent) => (JSON.parse(sent.find((text) => text.includes('"t":"hello"'))!) as { caps: string[] }).caps);
  expect(caps.map((names) => names.includes("obs"))).toEqual([true, false, false]);
  expect(JSON.stringify(frames.sent)).not.toContain("geheim");

  const { id } = await api<{ id: number }>(page, "POST", "/rules", { event_type: "channel.raid", name: "OBS", enabled: true, priority: 0,
    conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    always_actions: [{ type: "obs_scene", scene: "Pause" }], choices: [], expected_revision: 0 });
  await api(page, "POST", "/test", { type: "channel.raid", force_rule_id: id, run_fx: true });
  await expect.poll(() => frames.sent[0]!.filter((text) => text.includes('"t":"fx_result"')).length, { timeout: 15_000 }).toBe(1);
  const asked = frames.received.map((received) => received.filter((text) => text.startsWith('{"t":"obs"')).length);
  expect(asked).toEqual([1, 0, 0]);
});

test("beim Verlegen von Topfi wandert das iframe von allen Seiten der alten Szene in die neue", async ({ page, context }) => {
  // Das Widget kommt aus dem Test, nichts geht an einen echten Dienst.
  await context.route(/^https:\/\/topfi\.example\//u, (route) => route.fulfill({ contentType: "text/html", body: "<p>Widget</p>" }));
  await openSettings(page);
  const { links } = await api<{ links: { overlay: string } }>(page, "GET", "/links");
  const scene = await addScene(page, "Topfi-Ecke");
  await api(page, "PUT", "/topfi/secrets", { overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
    api_url: "https://topfi.example", api_key: "fixture-api-key" });
  try {
    await api(page, "PUT", "/topfi", { enabled: true });
    const first = await openOverlay(context, links.overlay);
    const second = await openOverlay(context, links.overlay);
    const further = await openOverlay(context, scene.url);
    const widgets = () => Promise.all([first, second, further].map(({ overlay }) => overlay.locator("iframe#topfi").count()));
    await expect.poll(widgets).toEqual([1, 1, 0]);
    expect(further.policy).toContain("frame-src https:;");

    // Die neue Seite lädt einmal neu, weil sie ohne die Herkunft des Widgets ausgeliefert wurde.
    await api(page, "PUT", "/topfi/overlay", { overlay: scene.key });
    await expect.poll(widgets, { timeout: 15_000 }).toEqual([0, 0, 1]);
    await expect(further.overlay.frameLocator("iframe#topfi").getByText("Widget")).toBeVisible();

    // Zurück in die erste Szene bekommt wie bisher nur ihre aktuelle Seite das Widget.
    await api(page, "PUT", "/topfi/overlay", { overlay: "main" });
    await expect.poll(widgets, { timeout: 15_000 }).toEqual([0, 1, 0]);
    await expect(second.overlay.frameLocator("iframe#topfi").getByText("Widget")).toBeVisible();
  } finally {
    await api(page, "PUT", "/topfi/overlay", { overlay: "main" });
    await api(page, "DELETE", "/topfi/secrets");
  }
});

/** Der Kanal gehört allen Specs: Diese Fälle räumen ihre Widgets und Szenen selbst wieder weg. */
async function removeSceneContent(page: Page): Promise<void> {
  const { widgets } = await api<{ widgets: WidgetView[] }>(page, "GET", "/widgets");
  for (const { id, revision, record_id } of widgets.filter(({ name }) => name.startsWith("Umbau"))) {
    await api(page, "DELETE", `/widgets/${String(id)}`, { expected_revision: revision, expected_record_id: record_id });
  }
  const { overlays } = await api<{ overlays: Array<{ key: string; name: string; revision: number; record_id: string }> }>(page, "GET", "/overlays");
  for (const { key, revision, record_id } of overlays.filter(({ name }) => name.startsWith("Umbau"))) {
    await api(page, "DELETE", `/overlays/${key}`, { expected_revision: revision, expected_record_id: record_id });
  }
}

const addTextWidget = (page: Page, name: string): Promise<WidgetView> => api<WidgetView>(page, "POST", "/widgets",
  { kind: "text_image", name, settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: name }] } });

const widgetOn = (overlay: Page, id: number) => overlay.locator(`#widgets [data-widget-id="${String(id)}"]`);
const eye = (page: Page, label: string) => page.getByRole("button", { name: label, exact: true });
const rowOf = (page: Page, target: string) => page.locator(`.scene-list-row[data-target-id="${target}"]`);
const fieldX = (page: Page, target: string) => page.locator(`[data-scene-field="x"][data-scene-id="${target}"]`);
const mainScene = async (page: Page) =>
  (await api<{ overlays: Array<{ key: string; name: string }> }>(page, "GET", "/overlays")).overlays[0]!;
const placeX = async (page: Page, id: number, overlay: string) =>
  (await api<{ widgets: WidgetView[] }>(page, "GET", "/widgets")).widgets.find((widget) => widget.id === id)!
    .places.find((item) => item.overlay === overlay)?.place.x;

async function setNumber(page: Page, row: string, target: string, value: string): Promise<void> {
  await rowOf(page, row).click();
  await fieldX(page, target).fill(value);
  await fieldX(page, target).press("Tab");
}

test("Umbau in einem Schritt: im Overlay passiert nichts, bis „Speichern“ alles auf einmal schickt", async ({ page, context }) => {
  await context.route(/^https:\/\/topfi\.example\//u, (route) => route.fulfill({ contentType: "text/html", body: "<p>Widget</p>" }));
  // Der Stream läuft: Jedes Schreiben, das Zuschauer sehen, fragt nach.
  await page.route("**/api/c/4567/status", (route) => route.fulfill({ json: { configured: {}, unconfigured: [],
    queue_size: 0, overlay_socket: { connected: true, count: 1, ready: true }, live_since: Date.now() - 60_000 } }));
  await openSettings(page);
  await removeSceneContent(page);
  const { links } = await api<{ links: { overlay: string } }>(page, "GET", "/links");
  const { id: alertId } = (await api<{ alerts: Array<{ id: number; name: string }> }>(page, "GET", "/alerts")).alerts[0]!;
  const { scene_place: before } = await api<{ scene_place: { x: number; y: number; sw: number } }>(page, "GET", "/topfi");
  await api(page, "PUT", "/topfi/secrets", { overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
    api_url: "https://topfi.example", api_key: "fixture-api-key" });
  try {
    await api(page, "PUT", "/topfi", { enabled: true });
    const added = await intoFirstScene(page, await addTextWidget(page, "Umbau Neu"));
    const moved = await addTextWidget(page, "Umbau Schiebt");
    await placeWidget(page, "main", moved.id, { x: 5, y: 40, sw: 30 });
    await showWidget(page, "main", moved.id, true);
    const overlay = await openOverlay(context, links.overlay);
    await expect(widgetOn(overlay.overlay, moved.id)).toBeVisible();
    const frame = overlay.overlay.locator("iframe#topfi");
    await expect(frame).toHaveCount(1);
    const oldSource = await frame.getAttribute("src");

    await page.reload();
    await openScene(page);
    await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
    let writes = 0;
    page.on("request", (request) => { if (request.method() === "PUT") writes += 1; });
    const main = await mainScene(page);
    const start = overlay.received.length;
    // Vier Änderungen: ein Widget einblenden, eines verschieben, Topfi verschieben, einen Alert ausschalten.
    await eye(page, `Umbau Neu in ${main.name} einblenden`).click();
    await setNumber(page, `widget:${String(moved.id)}`, `widget:${String(moved.id)}`, "50");
    await setNumber(page, "topfi", "topfi", "10");
    await rowOf(page, String(alertId)).locator("button[aria-pressed]").click();
    await expect(page.locator("[data-live-ask]")).toBeHidden();
    expect(writes).toBe(0);
    await expect(widgetOn(overlay.overlay, added.id)).toHaveCount(0);
    expect(overlay.received.slice(start)).toEqual([]);

    await page.locator("[data-page-save]").click();
    await expect(page.locator("[data-live-ask]")).toBeVisible();
    await page.locator("[data-live-ask]").getByRole("button", { name: "Trotzdem speichern" }).click();
    await expect(page.locator("[data-page-save]")).toBeHidden();
    await expect(page.locator("[data-live-ask]")).toBeHidden();
    expect(writes).toBe(1);
    await expect(widgetOn(overlay.overlay, added.id)).toBeVisible();
    await expect(widgetOn(overlay.overlay, moved.id)).toBeVisible();
    await expect.poll(() => overlay.received.slice(start).map(({ t }) => t)).toEqual(["widgets", "topfi_config"]);
    const [widgets] = overlay.received.slice(start) as unknown as [{ items: Array<{ id: number; place: { x: number } }> }];
    expect(widgets.items.map(({ id }) => id).sort()).toEqual([added.id, moved.id].sort());
    expect(widgets.items.find(({ id }) => id === moved.id)!.place.x).toBe(50);
    // Topfis Rahmen trägt den neuen Platz: 10 Prozent von 1920.
    await expect.poll(() => frame.getAttribute("src")).not.toBe(oldSource);
    expect(new URL((await frame.getAttribute("src"))!).hash).toContain("topfiX=192");
  } finally {
    await api(page, "PUT", "/topfi", { enabled: false });
    await api(page, "DELETE", "/topfi/secrets");
    await placeTopfi(page, "main", { x: before.x });
    await switchAlert(page, "main", alertId, true);
    await removeSceneContent(page);
  }
});

test("Pult dazwischen: ein dort ausgeblendetes Widget, hier nur verschoben, bleibt aus", async ({ page, context }) => {
  await openSettings(page);
  await removeSceneContent(page);
  try {
    const { links } = await api<{ links: { overlay: string } }>(page, "GET", "/links");
    const widget = await addTextWidget(page, "Umbau Pult");
    await placeWidget(page, "main", widget.id, { x: 5, y: 40, sw: 30 });
    await showWidget(page, "main", widget.id, true);
    const overlay = await openOverlay(context, links.overlay);
    await expect(widgetOn(overlay.overlay, widget.id)).toBeVisible();
    await page.reload();
    await openScene(page);
    await setNumber(page, `widget:${String(widget.id)}`, `widget:${String(widget.id)}`, "50");

    // Jemand anderes am Pult, in einem zweiten Fenster.
    const desk = await context.newPage();
    await desk.goto(page.url());
    await openView(desk, "desk");
    await desk.getByRole("button", { name: `Ausblenden: ${widget.name}` }).click();
    await expect(widgetOn(overlay.overlay, widget.id)).toHaveCount(0);

    const request = page.waitForRequest((sent) => sent.method() === "PUT" && sent.url().endsWith("/overlays/main/content"));
    await saveScene(page);
    expect((await request).postDataJSON()).toEqual({ widgets: [{ id: widget.id, record_id: widget.record_id,
      x: { from: 5, to: 50 } }] });
    expect(await placeX(page, widget.id, "main")).toBe(50);
    await expect(widgetOn(overlay.overlay, widget.id)).toHaveCount(0);
  } finally {
    await removeSceneContent(page);
  }
});

test("in einer zweiten Szene kommt ein Widget dazu und eines geht, mit einem Speichern", async ({ page, context }) => {
  await openSettings(page);
  await removeSceneContent(page);
  try {
    const { links } = await api<{ links: { overlay: string } }>(page, "GET", "/links");
    const scene = await api<{ key: string; url: string }>(page, "POST", "/overlays", { name: "Umbau Zweite", w: 1280, h: 720 });
    const added = await addTextWidget(page, "Umbau Kommt");
    const leaving = await intoFirstScene(page, await addTextWidget(page, "Umbau Geht"));
    await placeWidget(page, scene.key, leaving.id, { x: 5, y: 40, sw: 30 });
    await showWidget(page, scene.key, leaving.id, true);
    await showWidget(page, "main", leaving.id, true);
    const main = await openOverlay(context, links.overlay);
    const further = await openOverlay(context, scene.url);
    await expect(widgetOn(further.overlay, leaving.id)).toBeVisible();
    await expect(widgetOn(main.overlay, leaving.id)).toBeVisible();

    await page.reload();
    await openScene(page, scene.key);
    await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
    let writes = 0;
    page.on("request", (request) => { if (request.method() === "PUT") writes += 1; });
    const start = further.received.length;
    await page.getByRole("button", { name: `Hinzufügen: ${added.name}` }).click();
    await expect(eye(page, `${added.name} in Umbau Zweite ausblenden`)).toHaveAttribute("aria-pressed", "true");
    await rowOf(page, `widget:${String(leaving.id)}`).click();
    await page.getByRole("button", { name: `Herausnehmen: ${leaving.name}` }).click();
    await expect(page.locator(`[data-away-id="widget:${String(leaving.id)}"]`)).toContainText("wird entfernt");
    expect(writes).toBe(0);
    expect(further.received.slice(start)).toEqual([]);

    await saveScene(page);
    expect(writes).toBe(1);
    await expect(widgetOn(further.overlay, added.id)).toBeVisible();
    await expect(widgetOn(further.overlay, leaving.id)).toHaveCount(0);
    expect(further.received.slice(start).map(({ t }) => t)).toEqual(["widgets"]);
    // Die erste Szene behält ihr Widget.
    await expect(widgetOn(main.overlay, leaving.id)).toBeVisible();
    await expect(widgetOn(main.overlay, added.id)).toHaveCount(0);
    expect(await placeX(page, leaving.id, scene.key)).toBeUndefined();
    expect(await placeX(page, added.id, scene.key)).not.toBeUndefined();
    await expect(page.locator(`[data-away-id="widget:${String(leaving.id)}"]`)).toContainText("Widget");
  } finally {
    await removeSceneContent(page);
  }
});
