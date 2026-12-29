import type { BrowserContext, Locator, Page } from "@playwright/test";
import { overlaySceneFit } from "../../src/stage";
import { HOT_WORDS_LIMITS } from "../../src/shared/hot-words";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { widgetKindInfo, type WidgetItem, type WidgetView } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { settingsPath, type E2ESession } from "./session";

const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;

/** Das Konto des Streamers im Kanal der E2E-Tests. */
const STREAMER = "4567";

interface Shown { scene: { w: number; h: number }; items: WidgetItem[] }

/** Meldet die Seite an; danach ruft `api` die Routen des Kanals auf wie das Dashboard. */
async function signIn(page: Page): Promise<void> {
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
}

async function api(page: Page, method: string, path: string, body?: unknown): Promise<unknown> {
  const result = await page.evaluate(async ({ method, path, body }) => {
    const response = await fetch(`/api/c/4567${path}`, { method,
      ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }) });
    return { status: response.status, text: await response.text() };
  }, { method, path, body });
  expect(result.status, `${method} ${path}: ${result.text}`).toBeLessThan(300);
  return result.text ? JSON.parse(result.text) : null;
}

/** Der Kanal gehört allen Specs, und von Hot Words gibt es höchstens eines. */
async function removeWidgets(page: Page): Promise<void> {
  const { widgets } = await api(page, "GET", "/widgets") as { widgets: WidgetView[] };
  for (const widget of widgets) {
    await api(page, "DELETE", `/widgets/${String(widget.id)}`,
      { expected_revision: widget.revision, expected_record_id: widget.record_id });
  }
}

/** Auch die Szenen gehören allen Specs; die erste lässt sich nicht löschen. */
async function removeScenes(page: Page): Promise<void> {
  const { overlays } = await api(page, "GET", "/overlays") as
    { overlays: Array<{ key: string; name: string; revision: number; record_id: string }> };
  for (const { key, name, revision, record_id } of overlays) {
    if (name !== "Zweite im Test") continue;
    await api(page, "DELETE", `/overlays/${key}`, { expected_revision: revision, expected_record_id: record_id });
  }
}

/** Ein neues Widget, sobald es sich einblenden lässt: Bis dahin gleicht der Kanal seine Abos ab. */
async function newWidget(page: Page, name: string, settings: Record<string, unknown> = {}): Promise<WidgetView> {
  await signIn(page);
  await removeWidgets(page);
  const widget = await api(page, "POST", "/widgets", { kind: "hot_words", name,
    settings: { ...widgetKindInfo("hot_words")!.defaults(), ...settings } }) as WidgetView;
  await expect.poll(async () => (await api(page, "GET", "/widgets") as { widgets: WidgetView[] }).widgets[0]!.chat).toBe("local");
  return widget;
}

/** Eine Overlay-Seite. Jede geladene bekommt den Stand, auch den leeren; erst dann sagt „kein Widget“ etwas aus. */
async function openOverlay(page: Page, context: BrowserContext, widget: WidgetView, url?: string) {
  const address = url ?? (await api(page, "GET", "/links") as { links: { overlay: string } }).links.overlay;
  const overlay = await context.newPage();
  const messages: Shown[] = [];
  overlay.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    if (typeof payload !== "string" || !payload.startsWith("{")) return;
    const message = JSON.parse(payload) as Shown & { t: string };
    if (message.t === "widgets") messages.push(message);
  }));
  const load = async (go: () => Promise<unknown>) => {
    const before = messages.length;
    await go();
    await expect.poll(() => messages.length).toBeGreaterThan(before);
  };
  await load(() => overlay.goto(address));
  return { overlay, messages, load, shown: overlay.locator(`#widgets [data-widget-id="${String(widget.id)}"]`) };
}

/**
 * Chat, wie Twitch ihn zustellt, aber ohne Twitch: der Reihe nach je eine Person und ihr Text. `seventv` sind die Emotes, die
 * der Kanal ab dann bei 7TV hat.
 */
async function write(page: Page, lines: Array<[person: string, text: string]>, seventv?: unknown[]): Promise<void> {
  const messages = lines.map(([person, text]) => ({ message_id: crypto.randomUUID(), broadcaster_user_id: STREAMER,
    chatter_user_id: person, chatter_user_login: `person_${person}`, chatter_user_name: `Person ${person}`, badges: [],
    message: { text, fragments: [{ type: "text", text }] } }));
  const response = await page.context().request.post("/__test/chat", { data: { messages, seventv } });
  expect(response.status(), await response.text()).toBe(204);
}

/** Rang, Wort und Anzahl je Zeile, wie sie zu sehen sind: nach Rang, denn im Dokument wechselt keine Zeile ihren Platz. */
const ranking = (shown: Locator): Promise<Array<[rank: string, word: string, count: string]>> =>
  shown.locator("[data-widget-row]").evaluateAll((rows) =>
    rows.map((row): [string, string, string] =>
      [row.firstElementChild!.textContent!, row.children[1]!.textContent!, row.lastElementChild!.textContent!])
      .sort(([a], [b]) => Number(a) - Number(b)));

/** Ob alles in der Fläche liegt und zu lesen ist. */
const measure = (shown: Locator) => shown.evaluate(async (element) => {
  await document.fonts.ready;
  const area = element.firstElementChild!;
  const inside = (inner: DOMRect, outer: DOMRect) => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 &&
    inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
  const textOf = (node: Element) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  };
  const rows = [...area.querySelectorAll("[data-widget-row]")];
  return {
    area: inside(area.getBoundingClientRect(), element.getBoundingClientRect()),
    clipped: area.scrollHeight - area.clientHeight,
    persons: inside(textOf(area.firstElementChild!.lastElementChild!), area.getBoundingClientRect()),
    rows: rows.filter((row) => inside(row.getBoundingClientRect(), area.getBoundingClientRect())).length,
    // Rang und Anzahl stehen ganz in ihrer Spalte, und die Anzahl in der Zeile.
    ranks: rows.filter((row) => inside(textOf(row.firstElementChild!), row.firstElementChild!.getBoundingClientRect())).length,
    counts: rows.filter((row) => inside(textOf(row.lastElementChild!), row.lastElementChild!.getBoundingClientRect()) &&
      inside(row.lastElementChild!.getBoundingClientRect(), row.getBoundingClientRect())).length
  };
});

test.afterEach(async ({ page }) => { await removeWidgets(page); });

test("an overlay page shows a widget until it is hidden", async ({ page, context }) => {
  const widget = await newWidget(page, "Wörter im Test");
  const { overlay, messages, load, shown } = await openOverlay(page, context, widget);
  await expect(shown).toHaveCount(0);

  await api(page, "POST", `/widgets/${String(widget.id)}/show`);
  await expect(shown).toBeVisible();
  await expect(shown).toContainText("Wörter im Test");
  await expect(shown).toContainText("Schreib ein Wort in den Chat");

  // Der Platz in der Szene, die mittig und ganz in das Fenster passt.
  const size = widgetKindInfo("hot_words")!.size({});
  const expectInPlace = async () => {
    const { scene } = messages.at(-1)!;
    const viewport = overlay.viewportSize()!;
    const fit = overlaySceneFit(viewport, scene);
    const width = widget.place.sw / 100 * scene.w * fit.scale;
    const expected = [fit.left + widget.place.x / 100 * scene.w * fit.scale,
      fit.top + widget.place.y / 100 * scene.h * fit.scale, width, width * size.h / size.w];
    await expect.poll(async () => {
      const box = await shown.boundingBox();
      if (!box) return null;
      return [box.x, box.y, box.width, box.height].every((value, index) => Math.abs(value - expected[index]!) < 1)
        ? "in place" : JSON.stringify({ box, expected });
    }).toBe("in place");
  };
  await expectInPlace();
  // Höher als die Szene und breiter als sie: beide Male bleibt ein Rand, einmal oben, einmal links.
  for (const viewport of [{ width: 800, height: 900 }, { width: 1500, height: 500 }]) {
    await overlay.setViewportSize(viewport);
    await expectInPlace();
  }

  await load(() => overlay.reload());
  await expect(shown).toContainText("Wörter im Test");
  await expectInPlace();

  await api(page, "POST", `/widgets/${String(widget.id)}/hide`);
  await expect(shown).toHaveCount(0);
  await load(() => overlay.reload());
  await expect(shown).toHaveCount(0);
});

/** „Text und Bild“ mit zwei Einträgen nur aus Text. */
async function newTextImage(page: Page, settings: { rotate_s: number; schedule: { every_min: number; for_s: number } | null }) {
  await signIn(page);
  await removeWidgets(page);
  const items = ["Erster", "Zweiter"].map((text) => ({ ...defaultTextImageItem(), text }));
  return await api(page, "POST", "/widgets", { kind: "text_image", name: "Wechsel im Test",
    settings: { ...defaultTextImageSettings(), ...settings, items } }) as WidgetView;
}

const entriesOf = (shown: Locator): [Locator, Locator] =>
  [shown.locator("[data-widget-entry]").nth(0), shown.locator("[data-widget-entry]").nth(1)];

test("text and image: a page that loads later is in the same phase", async ({ page, context }) => {
  // So lang, dass das Neuladen auch auf langsamen Rechnern in denselben Eintrag fällt.
  const widget = await newTextImage(page, { rotate_s: 10, schedule: null });
  const { overlay, messages, load, shown } = await openOverlay(page, context, widget);
  const [first, second] = entriesOf(shown);
  await api(page, "POST", `/widgets/${String(widget.id)}/show`);
  await expect(first).toBeVisible();
  const { shown_at } = messages.at(-1)!.items[0]!;
  await expect(second).toBeVisible({ timeout: 20_000 });
  await load(() => overlay.reload());
  // Begänne die Seite von vorn, stünde hier zehn Sekunden lang der erste.
  await expect(second).toBeVisible();
  await expect(first).toBeHidden();
  expect(messages.at(-1)!.items[0]!.shown_at).toBe(shown_at);
});

test("text and image: a schedule shows and pauses, and the entries go on where they were", async ({ page, context }) => {
  const widget = await newTextImage(page, { rotate_s: 20, schedule: { every_min: 1, for_s: 30 } });
  const { links } = await api(page, "GET", "/links") as { links: { overlay: string } };
  const overlay = await context.newPage();
  // Die Uhr der Seite läuft mit und lässt sich vorstellen, statt eine Minute zu warten.
  await overlay.clock.install();
  await overlay.goto(links.overlay);
  const shown = overlay.locator(`#widgets [data-widget-id="${String(widget.id)}"]`);
  const [first, second] = entriesOf(shown);
  await api(page, "POST", `/widgets/${String(widget.id)}/show`);
  await expect(first).toBeVisible();
  await overlay.clock.fastForward(22_000);
  await expect(second).toBeVisible();
  await expect(first).toBeHidden();
  await overlay.clock.fastForward(14_000);
  await expect(second).toBeHidden();
  await expect(first).toBeHidden();
  await expect(shown).toHaveCount(1);
  // Der zweite Auftritt: Vom zweiten Eintrag waren erst zehn Sekunden zu sehen.
  await overlay.clock.fastForward(25_000);
  await expect(second).toBeVisible();
  await expect(first).toBeHidden();

  await api(page, "POST", `/widgets/${String(widget.id)}/hide`);
  await expect(shown).toHaveCount(0);
});

test("a widget in two scenes is hidden in one and stays in the other", async ({ page, context }) => {
  await signIn(page);
  await removeWidgets(page);
  await removeScenes(page);
  const widget = await api(page, "POST", "/widgets", { kind: "text_image", name: "In zwei Szenen",
    settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] } }) as WidgetView;
  const scene = await api(page, "POST", "/overlays", { name: "Zweite im Test", w: 1080, h: 1920 }) as { key: string; url: string };
  await api(page, "PUT", `/widgets/${String(widget.id)}`, { overlay: scene.key, place: { x: 10, y: 10, sw: 40 },
    expected_revision: widget.revision, expected_record_id: widget.record_id });
  const first = await openOverlay(page, context, widget);
  const second = await openOverlay(page, context, widget, scene.url);

  await api(page, "POST", `/widgets/${String(widget.id)}/show`);
  await expect(first.shown).toBeVisible();
  await expect(second.shown).toBeVisible();

  await api(page, "POST", `/widgets/${String(widget.id)}/hide`, { overlay: "main" });
  await expect(first.shown).toHaveCount(0);
  await expect(second.shown).toBeVisible();
  // Also a page that loads now finds it only there.
  await first.load(() => first.overlay.reload());
  await second.load(() => second.overlay.reload());
  await expect(second.shown).toBeVisible();
  await expect(first.shown).toHaveCount(0);

  await removeScenes(page);
});

test("Hot Words counts the chat until the streamer stops it", async ({ page, context }) => {
  const widget = await newWidget(page, "Hot Words");
  const { shown } = await openOverlay(page, context, widget);
  await api(page, "POST", `/widgets/${String(widget.id)}/show`);
  await expect(shown).toContainText("Schreib ein Wort in den Chat");

  // Der Streamer schreibt zuerst: Zählte er mit, stünde jeder spätere Stand bei einem „nein“ mehr.
  await write(page, [[STREAMER, "nein"], ["5001", "nein"], ["5002", "ja"], ["5003", "Ja!"], ["5004", "nein, danke"],
    ["5005", "ich sage ja"], ["5005", "ja"], ["5006", "vielleicht"]]);
  await expect.poll(() => ranking(shown)).toEqual([["1", "ja", "3"], ["2", "nein", "2"]]);
  await expect(shown).toContainText("6 dabei");

  await write(page, [["5001", "!hotwords stop"]]);
  await write(page, [["5007", "nein"]]);
  // „nein“ kam früher als „ja“ und steht bei gleicher Anzahl deshalb wieder oben.
  await expect.poll(() => ranking(shown)).toEqual([["1", "nein", "3"], ["2", "ja", "3"]]);
  await write(page, [[STREAMER, "!hotwords stop"]]);
  await expect(shown).toHaveCount(0);
  expect(await api(page, "GET", "/widgets")).toMatchObject({ widgets: [{ live: null }] });
});

test("the longest ranking of Hot Words fits into its area", async ({ page, context }) => {
  // Gut 10 000 Nachrichten.
  test.setTimeout(90_000);
  const widget = await newWidget(page, "W".repeat(40), { entries: 10 });
  const { overlay, shown } = await openOverlay(page, context, widget);
  await api(page, "POST", `/widgets/${String(widget.id)}/show`);

  // Zehn Wörter mit der größten Länge. Das erste schreiben 1009 Personen, jedes weitere eine weniger, zuletzt also 1000.
  const words = [..."ABCDEFGHIJ"].map((letter) => letter.padStart(HOT_WORDS_LIMITS.wordLength, "W"));
  for (const [index, word] of words.entries()) {
    await write(page, Array.from({ length: 1009 - index }, (_, person) => [String(5000 + person), word]));
  }
  await expect.poll(() => ranking(shown)).toEqual(words.map((word, index) => [String(index + 1), word, String(1009 - index)]));

  // Die Zeilen brauchen 300 ms bis an ihren Platz.
  await expect.poll(() => measure(shown)).toEqual({ area: true, clipped: 0, persons: true, rows: 10, ranks: 10, counts: 10 });
  expect(await overlay.evaluate(() => document.fonts.check('600 28px "Schibsted Grotesk"'))).toBe(true);
});

test("Hot Words shows given answers from the beginning and counts nothing else", async ({ page, context }) => {
  // Die kleinste Liste und eine Grenze, die niemand erreicht: Beides gilt für Antworten nicht.
  const widget = await newWidget(page, "Abstimmung", { entries: 3, min_persons: 10 });
  const { load, overlay, shown } = await openOverlay(page, context, widget);
  await write(page, [[STREAMER, "!hotwords 1 2 3 4 5 6 7 8 9 und"]]);
  const answers = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "und"];
  await expect.poll(() => ranking(shown)).toEqual(answers.map((answer, index) => [String(index + 1), answer, "0"]));
  await expect.poll(() => measure(shown)).toEqual({ area: true, clipped: 0, persons: true, rows: 10, ranks: 10, counts: 10 });
  const bars = () => shown.locator("[data-widget-row]").evaluateAll((rows) =>
    rows.map((row) => Math.round(row.children[2]!.firstElementChild!.getBoundingClientRect().width)));
  expect(await bars()).toEqual(answers.map(() => 0));

  await write(page, [["5001", "ich nehme 3"], ["5002", "3!"], ["5003", "und 7"], ["5004", "keine davon"]]);
  await expect.poll(async () => (await ranking(shown)).slice(0, 4)).toEqual([["1", "3", "2"], ["2", "und", "1"], ["3", "1", "0"], ["4", "2", "0"]]);
  await expect(shown).toContainText("3 dabei");

  await write(page, [["5001", "!hotwords weg 3"], [STREAMER, "!hotwords weg und"]]);
  const left = answers.slice(0, -1).filter((answer) => answer !== "3");
  await expect.poll(async () => (await ranking(shown)).map(([, answer]) => answer)).toEqual(["3", ...left]);
  await load(() => overlay.reload());
  await expect.poll(async () => (await ranking(shown)).slice(0, 2)).toEqual([["1", "3", "2"], ["2", "1", "0"]]);
});

test("Hot Words shows emotes of 7TV as still images, and by their name if one does not load", async ({ page, context }) => {
  const image = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  const requests: string[] = [];
  await context.route("https://cdn.7tv.app/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    requests.push(pathname);
    await route.fulfill(pathname.includes("fehlt") ? { status: 404, body: "" } : { contentType: "image/gif", body: image });
  });
  await context.addInitScript(() => {
    const blocked: string[] = [];
    Object.assign(window, { blockedByPolicy: blocked });
    document.addEventListener("securitypolicyviolation", ({ violatedDirective, blockedURI }) => {
      blocked.push(`${violatedDirective} ${blockedURI}`);
    });
  });
  const widget = await newWidget(page, "Hot Words", { min_persons: 1 });
  const { overlay, shown } = await openOverlay(page, context, widget);
  await api(page, "POST", `/widgets/${String(widget.id)}/show`);
  const emote = (name: string, id: string, animated: boolean) => ({ id, name, data: { id, name, animated } });
  await write(page, [["5001", "catJAM"], ["5002", "catJAM"], ["5003", "catJAM"], ["5004", "oh"], ["5005", "D:"], ["5006", "Weg"], ["5004", "ja"]],
    [emote("catJAM", "bewegt", true), emote("D:", "still", false), emote("oh", "kurz", false), emote("Weg", "fehlt", true)]);

  await expect.poll(() => ranking(shown)).toEqual([["1", "", "3"], ["2", "", "1"], ["3", "", "1"], ["4", "Weg", "1"], ["5", "ja", "1"]]);
  const images = shown.locator("img");
  await expect.poll(() => images.evaluateAll((found) =>
    (found as HTMLImageElement[]).map(({ alt, complete, naturalWidth }) => [alt, complete && naturalWidth]))).toEqual([["catJAM", 1], ["oh", 1], ["D:", 1]]);
  expect(requests.sort()).toEqual(["/emote/bewegt/2x_static.webp", "/emote/fehlt/2x_static.webp", "/emote/kurz/2x.webp", "/emote/still/2x.webp"]);
  expect(await overlay.evaluate(() => (window as unknown as { blockedByPolicy: string[] }).blockedByPolicy)).toEqual([]);
});
