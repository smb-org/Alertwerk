import type { BrowserContext, Page, WebSocket } from "@playwright/test";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { expect, test } from "./fixtures";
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
  return response.json();
}, [method, path, JSON.stringify(body)] as const) as Promise<T>;

/** Eine Szene, die es bisher nur über die Test-Route gibt; der Alert ist nur in ihr eingeschaltet. */
async function addScene(page: Page, name: string, onlyAlertId?: number): Promise<{ key: string; url: string }> {
  const response = await page.context().request.post("/__test/overlay", { data: { name, w: 1280, h: 720,
    ...(onlyAlertId === undefined ? {} : { alert_id: onlyAlertId, only_here: true }) } });
  expect(response.status(), await response.text()).toBe(201);
  return await response.json() as { key: string; url: string };
}

/** Öffnet eine Seite, wie OBS es tut, und wartet auf ihr `hello`. */
async function openOverlay(context: BrowserContext, url: string) {
  const overlay = await context.newPage();
  const sockets: WebSocket[] = [];
  const alerts: string[] = [];
  let hellos = 0;
  overlay.on("websocket", (socket) => {
    sockets.push(socket);
    socket.on("framesent", ({ payload }) => { if (String(payload).includes('"t":"hello"')) hellos += 1; });
    socket.on("framereceived", ({ payload }) => { if (String(payload).startsWith('{"t":"alert"')) alerts.push(String(payload)); });
  });
  const response = await overlay.goto(url);
  expect(response!.status()).toBe(200);
  await expect.poll(() => hellos).toBe(1);
  return { overlay, policy: response!.headers()["content-security-policy"]!, sockets, alerts,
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
  expect(further.policy).toContain("frame-src 'none'");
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
