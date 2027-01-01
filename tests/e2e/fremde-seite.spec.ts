import type { BrowserContext, Frame, Page, WebSocketRoute } from "@playwright/test";
import { createStandardAlertDocument } from "../../src/composition-presets";
import type { OverlayInfo } from "../../src/shared/overlays";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { defaultWebPageSettings } from "../../src/shared/web-page";
import { widgetKindInfo, type WidgetView } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { openScene, openView } from "./navigation";
import { intoFirstScene, placeWidget, showWidget, switchAlert } from "./scene-content";
import { addFromWidgets, saveScene } from "./scene-controls";
import { settingsPath, type E2ESession } from "./session";

/*
 * „Fremde Seite“ im Overlay: Sie kann ihm nichts anhaben, lädt nur, wenn sie soll, und nur dort, wo sie eingeblendet ist.
 * Alle fremden Hosts sind erfunden, und der Test beantwortet sie selbst.
 */

// Mit einer Kamera, die jeder bekommt, der fragen darf: Ohne sie scheiterte der Zugriff auch dort, wo er erlaubt ist.
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;
/** Der Kanal gehört allen Specs: Was hier entsteht, trägt diesen Anfang und geht am Ende wieder. */
const MARK = "Fremd";
const FOREIGN = "https://widget.example/";
const ALERT_TEXT = "Alert trotz fremder Seite";

const send = (page: Page, method: string, path: string, body: unknown) => page.evaluate(async ([method, path, body]) => {
  const response = await fetch(`/api/c/4567${path}`, { method,
    ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body }) });
  return { status: response.status, text: await response.text() };
}, [method, path, JSON.stringify(body)] as const);

async function api<T = unknown>(page: Page, method: string, path: string, body: unknown = {}): Promise<T> {
  const result = await send(page, method, path, body);
  expect(result.status, `${method} ${path}: ${result.text}`).toBeLessThan(300);
  return (result.text ? JSON.parse(result.text) : null) as T;
}

interface Stored { id: number; name: string; revision: number; record_id: string }

const expected = ({ revision, record_id }: { revision: number | null; record_id: string | null }) =>
  ({ expected_revision: revision, expected_record_id: record_id });
const widgetsOf = async (page: Page) => (await api<{ widgets: WidgetView[] }>(page, "GET", "/widgets")).widgets;
const scenesOf = async (page: Page) => (await api<{ overlays: OverlayInfo[] }>(page, "GET", "/overlays")).overlays;

/** Räumt Widgets, Szenen und Alerts weg, auch die eines abgebrochenen Laufs. */
async function removeOwn(page: Page): Promise<void> {
  for (const widget of await widgetsOf(page)) await api(page, "DELETE", `/widgets/${String(widget.id)}`, expected(widget));
  for (const scene of await scenesOf(page)) {
    if (scene.name.startsWith(MARK)) await api(page, "DELETE", `/overlays/${scene.key}`, expected(scene));
  }
  const { alerts } = await api<{ alerts: Stored[] }>(page, "GET", "/alerts");
  for (const alert of alerts.filter(({ name }) => name.startsWith(MARK))) {
    // Ein abgebrochener Test hält seinen Alert noch bis zur Frist.
    await expect.poll(async () => (await send(page, "DELETE", `/alerts/${String(alert.id)}`, expected(alert))).status,
      { timeout: 30_000 }).toBeLessThan(300);
  }
}

test.beforeEach(async ({ page, context }) => {
  // Nichts geht ins Netz. Spätere Regeln gelten vor früheren.
  await context.route(/^https:\/\//u, (route) => route.abort());
  await context.route(`${FOREIGN}**`, (route) => route.fulfill({ contentType: "text/html",
    body: "<!doctype html><title>Fremd</title><p>Fremde Seite</p><script>localStorage.setItem('lief', 'ja')</script>" }));
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await context.addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
  await removeOwn(page);
});

test.afterEach(async ({ page, context }) => {
  for (const other of context.pages()) if (other !== page) await other.close();
  await removeOwn(page);
});

/** Legt ein Widget an, das in der ersten Szene liegt. */
const addWidget = async (page: Page, body: { kind: string; name: string; settings: object; address?: string }): Promise<WidgetView> =>
  intoFirstScene(page, await api<WidgetView>(page, "POST", "/widgets", body));

const addPage = (page: Page, name: string, address: string): Promise<WidgetView> =>
  addWidget(page, { kind: "web_page", name: `${MARK} ${name}`, settings: defaultWebPageSettings(), address });

/** Ändert den gespeicherten Stand eines Widgets; was fehlt, bleibt. */
async function change(page: Page, id: number, body: { name?: string; settings?: unknown; address?: string }): Promise<void> {
  const widget = (await widgetsOf(page)).find((item) => item.id === id)!;
  await api(page, "PUT", `/widgets/${String(id)}`, { ...body, ...expected(widget) });
}

async function addAlert(page: Page): Promise<number> {
  const doc = createStandardAlertDocument();
  const layers = doc.layers.map((layer) => layer.type === "text" && layer.role === "main" ? { ...layer, text: ALERT_TEXT } : layer);
  const { id } = await api<{ id: number }>(page, "POST", "/alerts", { name: `${MARK} Alert`, expected_revision: 0,
    doc: { ...doc, layers, tts: { ...doc.tts, enabled: false } } });
  await switchAlert(page, "main", id, true);
  return id;
}

/** Spielt den Alert auf dieser Seite, vom Anfang bis zum Ende. */
async function expectAlertPlays(page: Page, overlay: Page, id: number): Promise<void> {
  await api(page, "POST", "/test", { type: "alertwerk.test", force_alert_id: id, run_fx: false });
  await expect(overlay.locator("#canvas")).toContainText(ALERT_TEXT);
  await expect(overlay.locator("#canvas [data-layer-id]")).toHaveCount(0, { timeout: 20_000 });
  const { events } = await api<{ events: Array<{ seq: number }> }>(page, "GET", "/events?limit=1");
  await expect.poll(async () => (await api<{ event: { status: string } }>(page, "GET", `/events/${String(events[0]!.seq)}`)).event.status,
    { timeout: 20_000 }).toBe("done");
}

interface Message { t: string; [field: string]: unknown }

/**
 * Öffnet eine Seite, wie OBS es tut. Ihre Verbindung läuft durch den Test, der sie trennen kann. `loads` sind die Adressen
 * aller Rahmen auf `widget.example`, gezählt an den Anfragen: Ein Rahmen, der neu lädt, bleibt dasselbe Element.
 */
async function openOverlay(context: BrowserContext, url: string) {
  const overlay = await context.newPage();
  const sent: Message[] = [];
  const received: string[] = [];
  const loads: string[] = [];
  let line: { page: WebSocketRoute; server: WebSocketRoute } | null = null;
  let isCut = false;
  let refused = 0;
  let openedAt = 0;
  let helloAt = 0;
  overlay.on("request", (request) => {
    if (request.isNavigationRequest() && request.url().startsWith(FOREIGN)) loads.push(request.url());
  });
  await overlay.routeWebSocket(/\/ws\?r=overlay/u, (route) => {
    if (isCut) {
      refused += 1;
      void route.close();
      return;
    }
    openedAt ||= Date.now();
    const server = route.connectToServer();
    line = { page: route, server };
    route.onMessage((message) => {
      if (String(message).startsWith("{")) {
        const value = JSON.parse(String(message)) as Message;
        if (value.t === "hello") helloAt ||= Date.now();
        sent.push(value);
      }
      server.send(message);
    });
    server.onMessage((message) => {
      received.push(String(message));
      route.send(message);
    });
  });
  const response = await overlay.goto(url);
  expect(response!.status()).toBe(200);
  // Jede geladene Seite bekommt den Stand ihrer Widgets, auch den leeren; erst dann sagt „nichts“ etwas aus.
  await expect.poll(() => received.some((text) => text.startsWith('{"t":"widgets"')), { timeout: 10_000 }).toBe(true);
  return {
    overlay, sent, received, loads,
    caps: () => sent.find(({ t }) => t === "hello")!.caps as string[],
    helloDelay: () => helloAt - openedAt,
    shown: (widget: { id: number }) => overlay.locator(`#widgets > [data-widget-id="${String(widget.id)}"]`),
    /** Der Rahmen der fremden Seite, sobald sie darin steht. */
    foreign: async (): Promise<Frame> => {
      await expect(overlay.frameLocator("#widgets iframe").getByText("Fremde Seite")).toBeVisible();
      return (await (await overlay.locator("#widgets iframe").elementHandle())!.contentFrame())!;
    },
    /** Trennt die Verbindung und wartet, bis die Seite einmal vergeblich wieder verbinden wollte. */
    cut: async (): Promise<void> => {
      isCut = true;
      refused = 0;
      void line!.server.close();
      void line!.page.close();
      await expect.poll(() => refused, { timeout: 5_000 }).toBeGreaterThan(0);
    },
    /** Lässt die Seite wieder verbinden und wartet, bis sie den Stand ihrer Widgets hat. */
    mend: async (): Promise<void> => {
      const before = received.length;
      isCut = false;
      await expect.poll(() => received.slice(before).some((text) => text.startsWith('{"t":"widgets"')), { timeout: 10_000 }).toBe(true);
    }
  };
}

const mainUrl = async (page: Page): Promise<string> => (await scenesOf(page))[0]!.url!;

test("eine bösartige Seite bleibt ohne Wirkung", async ({ page, context }) => {
  test.setTimeout(60_000);
  await context.route(/^https:\/\/topfi\.example\//u, (route) => route.fulfill({ contentType: "text/html", body: "<p>Topfi</p>" }));
  const alert = await addAlert(page);
  const widget = await addPage(page, "Böse", `${FOREIGN}boese`);
  await api(page, "PUT", "/topfi/secrets", { overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
    api_url: "https://topfi.example", api_key: "fixture-api-key" });
  try {
    await api(page, "PUT", "/topfi", { enabled: true });
    const target = await openOverlay(context, await mainUrl(page));
    const { overlay } = target;
    const url = overlay.url();
    await expect(overlay.frameLocator("iframe#topfi").getByText("Topfi")).toBeVisible();
    // Alles, was außerhalb des Rahmens ankäme.
    const effects: string[] = [];
    context.on("page", () => { effects.push("Fenster"); });
    overlay.on("download", () => { effects.push("Download"); });
    overlay.on("dialog", (dialog) => { effects.push("Dialog"); void dialog.dismiss(); });
    overlay.on("load", () => { effects.push("Overlay neu geladen"); });
    overlay.on("request", (request) => {
      if (request.isNavigationRequest() && request.url() !== `${FOREIGN}boese`) effects.push(`Umleitung auf ${request.url()}`);
    });
    const request = overlay.waitForRequest(`${FOREIGN}boese`);
    await api(page, "POST", `/widgets/${String(widget.id)}/show`);
    const frame = await target.foreign();
    expect(await (await request).headerValue("referer")).toBeNull();

    // `evaluate` gilt als Klick des Nutzers: Fenster und Umleitung scheitern also nicht daran, dass niemand geklickt hat.
    const result = await frame.evaluate(async () => {
      const attempt = async (act: () => unknown): Promise<unknown> => {
        try { return await act(); } catch (error) { return (error as DOMException).name; }
      };
      const others = Array.from({ length: parent.length }, (_, index) => parent[index]!).filter((other) => other !== window);
      const link = Object.assign(document.createElement("a"), { download: "beute.txt",
        href: URL.createObjectURL(new Blob(["Beute"])) });
      document.body.appendChild(link);
      return {
        // Gegenprobe: Die Seite läuft mit ihrer eigenen Herkunft.
        origin: self.origin,
        storage: await attempt(() => localStorage.getItem("lief")),
        referrer: document.referrer,
        neighbours: others.length,
        read: await attempt(() => parent.document.documentElement.outerHTML),
        readAddress: await attempt(() => parent.location.href),
        readNeighbour: await attempt(() => others[0]!.document.documentElement.outerHTML),
        top: await attempt(() => { top!.location.href = "https://widget.example/statt-overlay"; return "umgeleitet"; }),
        neighbour: await attempt(() => { others[0]!.location.href = "https://widget.example/statt-topfi"; return "umgeleitet"; }),
        popup: await attempt(() => window.open("https://widget.example/fenster") === null ? "kein Fenster" : "Fenster"),
        camera: await attempt(async () => (await navigator.mediaDevices.getUserMedia({ video: true })).id),
        dialog: await attempt(() => { window.alert("Fremder Dialog"); return "ohne Fehler"; }),
        download: await attempt(() => { link.click(); return "ohne Fehler"; }),
        message: await attempt(() => {
          parent.postMessage({ source: "topfi", version: 1, type: "ready", reason: "gefälscht" }, "*");
          return "ohne Fehler";
        })
      };
    });
    expect(result).toEqual({ origin: "https://widget.example", storage: "ja", referrer: "", neighbours: 1, read: "SecurityError",
      readAddress: "SecurityError", readNeighbour: "SecurityError", top: "SecurityError", neighbour: "SecurityError",
      popup: "kein Fenster", camera: "NotAllowedError", dialog: "ohne Fehler", download: "ohne Fehler", message: "ohne Fehler" });

    // Dieselbe Nachricht aus Topfis Rahmen kommt an, und zwar nur sie: Die gefälschte wäre vor ihr da gewesen.
    await overlay.frameLocator("iframe#topfi").locator("body").evaluate(() => {
      parent.postMessage({ source: "topfi", version: 1, type: "ready", reason: "echt" }, "*");
    });
    const relayed = () => target.sent.filter(({ t }) => t === "topfi_msg").map(({ type, reason }) => [type, reason]);
    await expect.poll(relayed).toEqual([["ready", "echt"]]);

    await expectAlertPlays(page, overlay, alert);
    // Zuletzt auf Alertwerk selbst: Der Rahmen bleibt leer, das Overlay läuft weiter.
    await frame.evaluate((address) => { setTimeout(() => { location.href = address; }); }, `${origin}/channels`);
    await expect.poll(() => frame.url()).toBe("chrome-error://chromewebdata/");
    await expectAlertPlays(page, overlay, alert);
    await expect(overlay.frameLocator("iframe#topfi").getByText("Topfi")).toBeVisible();
    expect(overlay.url()).toBe(url);
    expect(relayed()).toEqual([["ready", "echt"]]);
    expect(effects).toEqual([]);
  } finally {
    await api(page, "PUT", "/topfi", { enabled: false });
    await api(page, "DELETE", "/topfi/secrets");
  }
});

test("Alertwerk lässt sich nicht einbetten, auch nicht über eine Umleitung", async ({ page, context }) => {
  test.setTimeout(60_000);
  const { links } = await api<{ links: { overlay: string; goal: string } }>(page, "GET", "/links");
  const index = await context.request.get(`${origin}/index.html`, { maxRedirects: 0 });
  expect([Math.floor(index.status() / 100), index.headers().location]).toEqual([3, "/"]);
  /*
   * Unter `alertwerk.example` antwortet der laufende Server mit allen Kopfzeilen, hier aber über https: Auf `localhost` hielte
   * schon `frame-src https:` den Rahmen auf. `offen.example` ist dieselbe Antwort ohne `frame-ancestors`, als Gegenprobe.
   */
  await context.route(/^https:\/\/(alertwerk|offen)\.example\//u, async (route) => {
    const { host, pathname } = new URL(route.request().url());
    const response = await route.fetch({ url: `${origin}${pathname}` });
    const headers = response.headers();
    const policy = headers["content-security-policy"];
    if (host === "offen.example" && policy) headers["content-security-policy"] = policy.replace(/;? *frame-ancestors [^;]*/u, "");
    await route.fulfill({ response, headers });
  });
  await context.route(`${FOREIGN}umleitung?*`, (route) => route.fulfill({ contentType: "text/html",
    body: "<!doctype html><script>location.replace(new URLSearchParams(location.search).get('ziel'))</script>" }));

  const widget = await addPage(page, "Umleitung", FOREIGN);
  const { overlay, foreign } = await openOverlay(context, await mainUrl(page));
  await api(page, "POST", `/widgets/${String(widget.id)}/show`);
  await foreign();
  const paths = ["/", "/index.html", "/index", "/channels", new URL(links.overlay).pathname, new URL(links.goal).pathname];
  const seen: Record<string, string[]> = {};
  for (const host of ["alertwerk.example", "offen.example"]) {
    seen[host] = [];
    for (const path of paths) {
      const target = `https://${host}${path}`;
      const answered = overlay.waitForResponse(target);
      await change(page, widget.id, { address: `${FOREIGN}umleitung?ziel=${encodeURIComponent(target)}` });
      expect((await answered).status(), target).toBe(200);
      const frame = (await (await overlay.locator("#widgets iframe").elementHandle())!.contentFrame())!;
      await expect.poll(() => frame.url(), { message: target }).not.toContain(FOREIGN);
      await frame.waitForLoadState();
      seen[host].push(frame.url().startsWith("chrome-error:") ? "gesperrt" : await frame.title());
    }
  }
  expect(seen["alertwerk.example"]).toEqual(paths.map(() => "gesperrt"));
  expect(seen["offen.example"]!.every((title) => title.startsWith("Alertwerk")), JSON.stringify(seen)).toBe(true);
});

test("die Seite lädt nur neu, wenn sie soll", async ({ page, context }) => {
  test.setTimeout(60_000);
  const words = await addWidget(page, { kind: "hot_words", name: `${MARK} Wörter`,
    settings: widgetKindInfo("hot_words")!.defaults() });
  // Bis die Abos abgeglichen sind, ließe sich Hot Words nicht einblenden.
  await expect.poll(async () => (await widgetsOf(page)).find(({ id }) => id === words.id)!.chat).toBe("local");
  const widget = await addPage(page, "Zähler", `${FOREIGN}eins`);
  const { overlay, received, loads, shown, foreign, cut, mend } = await openOverlay(context, await mainUrl(page));
  await api(page, "POST", `/widgets/${String(widget.id)}/show`);
  await (await foreign()).evaluate(() => { Object.assign(window, { stand: "läuft" }); });
  /** Was die Seite nur im Speicher hält, ist noch da. */
  const expectStanding = async (count = 1) => {
    expect(await (await foreign()).evaluate(() => (window as unknown as { stand?: string }).stand)).toBe("läuft");
    expect(loads).toHaveLength(count);
  };
  const style = (property: "width" | "transform") =>
    shown(widget).evaluate((element, property) => (element as HTMLElement).style[property], property);

  await api(page, "POST", `/widgets/${String(words.id)}/show`);
  await expect(shown(words)).toBeVisible();
  await expectStanding();
  await api(page, "POST", `/widgets/${String(words.id)}/hide`);
  await expect(shown(words)).toHaveCount(0);
  await expectStanding();

  await change(page, widget.id, { name: `${MARK} Umbenannt` });
  await expect.poll(() => received.at(-1)).toContain(`${MARK} Umbenannt`);
  await expectStanding();
  await change(page, widget.id, { settings: { w: 640, h: 360 } });
  await expect.poll(() => style("width")).toBe("640px");
  await expectStanding();
  const transform = await style("transform");
  await placeWidget(page, "main", widget.id, { x: 40, y: 10, sw: 25 });
  await expect.poll(() => style("transform")).not.toBe(transform);
  await expectStanding();

  await cut();
  await expectStanding();
  await mend();
  await expectStanding();
  expect(loads).toEqual([`${FOREIGN}eins`]);

  // Neu lädt sie bei neuer Adresse und nach Aus- und Einblenden.
  await change(page, widget.id, { address: `${FOREIGN}zwei` });
  await expect.poll(() => loads).toEqual([`${FOREIGN}eins`, `${FOREIGN}zwei`]);
  await foreign();
  await api(page, "POST", `/widgets/${String(widget.id)}/hide`);
  await expect(shown(widget)).toHaveCount(0);
  await expect(overlay.locator("iframe")).toHaveCount(0);
  await api(page, "POST", `/widgets/${String(widget.id)}/show`);
  await expect.poll(() => loads).toEqual([`${FOREIGN}eins`, `${FOREIGN}zwei`, `${FOREIGN}zwei`]);

  // Ohne Verbindung bleibt sie stehen, bis die Seite wieder verbunden ist.
  await (await foreign()).evaluate(() => { Object.assign(window, { stand: "läuft" }); });
  await cut();
  await api(page, "POST", `/widgets/${String(widget.id)}/hide`);
  await expectStanding(3);
  await mend();
  await expect(shown(widget)).toHaveCount(0);
  expect(loads).toHaveLength(3);
});

test("jede Szene lädt ihr eigenes Exemplar, und nur solange es dort eingeblendet ist", async ({ page, context }) => {
  test.setTimeout(60_000);
  const scene = await api<OverlayInfo>(page, "POST", "/overlays", { name: `${MARK} Szene`, w: 1280, h: 720 });
  const widget = await addPage(page, "Je Szene", `${FOREIGN}je-szene`);
  const text = await addWidget(page, { kind: "text_image", name: `${MARK} Text`,
    settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] } });
  for (const { id } of [widget, text]) await placeWidget(page, scene.key, id, { x: 10, y: 10, sw: 30 });
  const a = await openOverlay(context, await mainUrl(page));
  const b = await openOverlay(context, scene.url!);

  await showWidget(page, "main", widget.id, true);
  await a.foreign();
  expect(a.loads).toHaveLength(1);
  // Die nächste Nachricht an B: Auch in ihr steht nichts von der fremden Seite.
  await showWidget(page, scene.key, text.id, true);
  await expect(b.shown(text)).toBeVisible();
  await expect(b.shown(widget)).toHaveCount(0);
  expect(b.received.join("\n")).not.toContain("widget.example");
  expect(b.loads).toEqual([]);

  await showWidget(page, scene.key, widget.id, true);
  await (await b.foreign()).evaluate(() => { Object.assign(window, { stand: "läuft" }); });
  const expectStandingInB = async () => {
    expect(await (await b.foreign()).evaluate(() => (window as unknown as { stand?: string }).stand)).toBe("läuft");
    expect(b.loads).toHaveLength(1);
  };
  await showWidget(page, "main", widget.id, false);
  await expect(a.shown(widget)).toHaveCount(0);
  await expectStandingInB();
  await showWidget(page, "main", widget.id, true);
  await a.foreign();
  expect(a.loads).toHaveLength(2);

  // A verpasst Aus- und Wiedereinblenden, während das Widget in B durchläuft.
  await a.cut();
  await showWidget(page, "main", widget.id, false);
  await showWidget(page, "main", widget.id, true);
  expect(a.loads).toHaveLength(2);
  await a.mend();
  await expect.poll(() => a.loads.length).toBe(3);
  await a.foreign();
  await expectStandingInB();
});

/** Stellt `window.obsstudio` nach; ohne Stufe antwortet es nie. */
async function pretendObs(context: BrowserContext, level: number | null): Promise<void> {
  await context.addInitScript((level) => {
    if (window !== window.top) return;
    Object.assign(window, { obsstudio: { getControlLevel: (answer: (level: number) => void) => {
      if (level !== null) setTimeout(() => { answer(level); });
    } } });
  }, level);
}

test("mit „Lesezugriff auf OBS-Statusinformation“ lädt die Seite", async ({ page, context }) => {
  await pretendObs(context, 1);
  const widget = await addPage(page, "Stufe 1", `${FOREIGN}stufe`);
  const { caps, foreign, loads } = await openOverlay(context, await mainUrl(page));
  await api(page, "POST", `/widgets/${String(widget.id)}/show`);
  await foreign();
  expect(loads).toEqual([`${FOREIGN}stufe`]);
  expect(caps().filter((name) => name.startsWith("web_page"))).toEqual(["web_page"]);
});

for (const [name, level] of [["mit zu hohen Seitenberechtigungen in OBS", 4], ["wenn OBS auf die Frage nicht antwortet", null]] as const) {
  test(`${name} bleibt die Seite draußen, das Pult sagt warum, und Alerts spielen`, async ({ page, context }) => {
    test.setTimeout(60_000);
    await pretendObs(context, level);
    const alert = await addAlert(page);
    const widget = await addPage(page, "Verweigert", `${FOREIGN}stufe`);
    const text = await addWidget(page, { kind: "text_image", name: `${MARK} Text`,
      settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] } });
    const { overlay, caps, helloDelay, loads, received, shown } = await openOverlay(context, await mainUrl(page));
    expect(caps().filter((cap) => cap.startsWith("web_page"))).toEqual(["web_page_denied"]);
    // Ohne Antwort wartet das erste `hello` zwei Sekunden, länger nicht.
    if (level === null) {
      expect(helloDelay()).toBeGreaterThan(1_500);
      expect(helloDelay()).toBeLessThan(4_000);
    }

    await api(page, "POST", `/widgets/${String(widget.id)}/show`);
    await api(page, "POST", `/widgets/${String(text.id)}/show`);
    await expect(shown(text)).toBeVisible();
    await expect(overlay.locator("iframe")).toHaveCount(0);
    await openView(page, "desk");
    await expect(page.locator(".lv-widgets li").filter({ hasText: widget.name }).locator(".wg-outdated"))
      .toContainText("Seitenberechtigungen der Browserquelle zu hoch.");
    await expect(page.locator(".lv-widgets li").filter({ hasText: text.name }).locator(".wg-outdated")).toHaveCount(0);
    await expectAlertPlays(page, overlay, alert);
    expect(received.join("\n")).not.toContain("widget.example");
    expect(loads).toEqual([]);
  });
}

test("über die Oberfläche: anlegen, im Pult sofort und in „Szenen“ erst mit „Speichern“ einschalten", async ({ page, context }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1519, height: 739 });
  const inDashboard: string[] = [];
  page.on("request", (request) => { if (!request.url().startsWith(origin)) inDashboard.push(request.url()); });
  const { shown, foreign, loads, received } = await openOverlay(context, await mainUrl(page));
  const name = `${MARK} Formular`;

  await openView(page, "widgets");
  const panel = page.locator('[data-panel="widgets"]');
  await panel.locator("summary", { hasText: "Widget hinzufügen" }).click();
  await panel.getByRole("button", { name: "Fremde Seite", exact: true }).click();
  // Neu liegt es in keiner Szene. Das steht vor der fehlenden Adresse, denn ohne Szene hilft auch sie nicht.
  await expect(panel.locator(".wg-state")).toContainText("Liegt in keiner Szene.");
  await panel.getByLabel("Name", { exact: true }).fill(name);
  await panel.getByLabel("Adresse", { exact: true }).fill(`${FOREIGN}geheimer-pfad?key=versteckt`);
  await panel.getByLabel("Breite in Pixeln", { exact: true }).fill("640");
  await panel.getByLabel("Höhe in Pixeln", { exact: true }).fill("360");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("Gespeichert. Blende das Widget");
  await expect(panel.getByLabel("Neue Adresse", { exact: true })).toHaveValue("");
  await expect(panel).toContainText("widget.example ist eingetragen.");
  await expect(panel).not.toContainText("geheimer-pfad");
  const widget = (await widgetsOf(page)).find((item) => item.name === name)!;
  expect(widget).toMatchObject({ kind: "web_page", settings: { w: 640, h: 360 }, address_host: "widget.example", live: null });
  await addFromWidgets(page, name);
  expect(loads).toEqual([]);
  // Hinzugefügt ist es nach „Speichern“ gleich eingeblendet.
  await saveScene(page);
  await foreign();
  expect(loads).toEqual([`${FOREIGN}geheimer-pfad?key=versteckt`]);

  await openView(page, "desk");
  await page.getByRole("button", { name: `Ausblenden: ${name}`, exact: true }).click();
  await expect(shown(widget)).toHaveCount(0);
  await page.getByRole("button", { name: `Einblenden: ${name}`, exact: true }).click();
  await foreign();
  expect(loads).toHaveLength(2);
  await page.getByRole("button", { name: `Ausblenden: ${name}`, exact: true }).click();
  await expect(shown(widget)).toHaveCount(0);

  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
  const main = (await scenesOf(page))[0]!;
  const before = received.length;
  await page.getByRole("button", { name: `${name} in ${main.name} einschalten`, exact: true }).click();
  await expect(page.locator(".scene-widget-page")).toHaveText(`${name}widget.example`);
  expect(received.slice(before).filter((message) => message.startsWith("{"))).toEqual([]);
  expect(loads).toHaveLength(2);
  await saveScene(page);
  await foreign();
  expect(loads).toHaveLength(3);
  await expect(page.locator(".scene-widget-page")).toHaveText(`${name}widget.example`);

  // Das Dashboard fragt die fremde Seite nie an und hat auch keinen Rahmen für sie.
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(inDashboard).toEqual([]);
});
