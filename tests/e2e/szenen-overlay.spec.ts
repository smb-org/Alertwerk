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
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}, [method, path, JSON.stringify(body)] as const) as Promise<T>;

/** Legt eine Szene an. Der Alert ist danach nur in ihr eingeschaltet, nicht in der ersten. */
async function addScene(page: Page, name: string, onlyAlertId?: number): Promise<{ key: string; url: string }> {
  const scene = await api<{ key: string; url: string }>(page, "POST", "/overlays", { name, w: 1280, h: 720 });
  if (onlyAlertId === undefined) return scene;
  for (const [overlay, on] of [[scene.key, true], ["main", false]] as const) {
    const { id, revision, record_id } = await api<{ id: number; revision: number; record_id: string }>(page, "GET", `/alerts/${onlyAlertId}`);
    const { alerts } = await api<{ alerts: unknown[] }>(page, "PUT", "/alerts/places", { overlay,
      alerts: [{ id, expected_revision: revision, expected_record_id: record_id, on }] });
    expect(alerts).toHaveLength(1);
  }
  return scene;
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
    expect(further.policy).toContain("frame-src 'none'");

    // Die neue Seite lädt einmal neu, weil ihre CSP die Herkunft des Widgets noch nicht kennt.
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
