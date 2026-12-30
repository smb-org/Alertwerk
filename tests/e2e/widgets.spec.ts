import { Buffer } from "node:buffer";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { overlaySceneFit } from "../../src/stage";
import { widgetKindInfo, type WidgetView } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { openView, openScene } from "./navigation";
import { call, registerZuschnittHooks, uploadMedia } from "./zuschnitt-helpers";

/* Widgets im Dashboard: anlegen, in der Szene platzieren, im Pult ein- und ausblenden. */

// Klassische Bildlaufleisten wie unter Windows: Playwright blendet sie sonst aus.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

/** 1 × 1 Pixel, ein GIF. */
const dot = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const twitchImages = "https://static-cdn.jtvnw.net";

// Vor den Hooks von unten: Ein Bild, das ein Widget noch zeigt, ließe sich nicht löschen.
test.afterEach(async ({ page }) => { await removeWidgets(page); });
registerZuschnittHooks();
test.beforeEach(async ({ page }) => {
  // Kein Bild kommt von Twitch.
  await page.route(`${twitchImages}/**`, (route) => route.fulfill({ contentType: "image/gif", body: dot }));
  // Der Kanal gehört allen Specs, und von Hot Words gibt es höchstens eines.
  await removeWidgets(page);
});

async function widgetsOf(page: Page): Promise<WidgetView[]> {
  const { status, body } = await call<{ widgets: WidgetView[] }>(page, "GET", "/widgets");
  expect(status, JSON.stringify(body)).toBe(200);
  return body.widgets;
}

async function removeWidgets(page: Page): Promise<void> {
  for (const { id, revision, record_id } of await widgetsOf(page)) {
    const { status, body } = await call(page, "DELETE", `/widgets/${String(id)}`,
      { expected_revision: revision, expected_record_id: record_id });
    expect(status, JSON.stringify(body)).toBe(204);
  }
}

/** Ein Widget über die API, sobald es sich einblenden lässt: Bis dahin gleicht der Kanal seine Abos ab. */
async function newWidget(page: Page, name: string, settings: Record<string, unknown> = {}): Promise<WidgetView> {
  const { status, body } = await call<WidgetView>(page, "POST", "/widgets", { kind: "hot_words", name,
    settings: { ...widgetKindInfo("hot_words")!.defaults(), ...settings } });
  expect(status, JSON.stringify(body)).toBe(201);
  await expect.poll(async () => (await widgetsOf(page))[0]!.chat).toBe("local");
  return body;
}

const frameOf = (page: Page, { id }: WidgetView): Locator =>
  page.locator(`[data-scene-stage] [data-scene-id="widget:${String(id)}"]`);

const rowOf = (page: Page, { id }: WidgetView): Locator => page.locator(`.scene-list-row[data-target-id="widget:${String(id)}"]`);

/** Bildschirmfoto nur mit `SHOT_DIR`. */
async function shot(page: Page, name: string): Promise<void> {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
}

/**
 * Eine Overlay-Seite. Jede geladene bekommt den Stand der Widgets, auch den leeren; erst dann sagt „kein Widget“ etwas aus.
 */
async function openOverlay(page: Page, context: BrowserContext) {
  const { body } = await call<{ links: { overlay: string } }>(page, "GET", "/links");
  const overlay = await context.newPage();
  const scenes: Array<{ w: number; h: number }> = [];
  /** Die Widgets der letzten Nachricht. */
  let items: unknown[] | undefined;
  overlay.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    if (typeof payload !== "string" || !payload.startsWith("{")) return;
    const message = JSON.parse(payload) as { t: string; items: unknown[]; scene: { w: number; h: number } };
    if (message.t !== "widgets") return;
    scenes.push(message.scene);
    items = message.items;
  }));
  const load = async (go: () => Promise<unknown>): Promise<void> => {
    const before = scenes.length;
    await go();
    await expect.poll(() => scenes.length).toBeGreaterThan(before);
  };
  await load(() => overlay.goto(body.links.overlay));
  return { overlay, scenes, load, shownItems: () => items };
}

test("a widget is created, placed in the scene and shown from the desk", async ({ page, context }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openView(page, "widgets");
  const panel = page.locator('[data-panel="widgets"]');
  await expect(panel).toContainText("Noch kein Widget.");
  await panel.locator("summary", { hasText: "Widget hinzufügen" }).click();
  await panel.getByRole("button", { name: "Hot Words" }).click();
  await expect(panel.locator(".wg-state")).toContainText("Ausgeblendet · Ohne Twitch-Abo (lokal)");
  await panel.getByLabel("Name, auch im Overlay").fill("Wörter im Test");
  await page.locator("[data-page-save]").click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Wörter im Test");
  const [created] = await widgetsOf(page);
  expect(created).toMatchObject({ kind: "hot_words", name: "Wörter im Test", live: null });

  // Mit der Maus ziehen. Alt schaltet das Einrasten aus, sonst zöge ein Alert des Testkanals den Rahmen zu sich.
  await panel.getByRole("button", { name: "In der Szene platzieren" }).click();
  const frame = frameOf(page, created!);
  await expect(frame).toHaveClass(/is-selected/);
  await expect(frame).toHaveAttribute("aria-disabled", "false");
  await expect(frame).toContainText("vielleicht");
  const [stage, box] = [(await page.locator("[data-scene-stage]").boundingBox())!, (await frame.boundingBox())!];
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const to = { x: from.x + (from.x < stage.x + stage.width / 2 ? 90 : -90), y: from.y + (from.y < stage.y + stage.height / 2 ? 60 : -60) };
  await page.keyboard.down("Alt");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  const dragged = { x: created!.place.x + (to.x - from.x) / stage.width * 100, y: created!.place.y + (to.y - from.y) / stage.height * 100 };
  await expect.poll(async () => {
    const { place } = (await widgetsOf(page))[0]!;
    return Math.abs(place.x - dragged.x) < 0.1 && Math.abs(place.y - dragged.y) < 0.1 ? "gezogen" : JSON.stringify({ place, dragged });
  }).toBe("gezogen");
  // Und mit Zahlen, sobald der Zug gespeichert ist.
  const width = page.getByLabel("Wörter im Test Breite %");
  await expect(width).toBeEnabled();
  await width.fill("40");
  await width.press("Tab");
  await expect.poll(async () => (await widgetsOf(page))[0]!.place.sw).toBe(40);
  const { place } = (await widgetsOf(page))[0]!;
  await shot(page, "t6-1519-szene-gezogen");

  const { overlay, scenes, load, shownItems } = await openOverlay(page, context);
  const shown = overlay.locator(`#widgets [data-widget-id="${String(created!.id)}"]`);
  expect(shownItems()).toEqual([]);
  await expect(shown).toHaveCount(0);

  await openView(page, "desk");
  const row = page.getByRole("region", { name: "Widgets" });
  await expect(row).toContainText("Ausgeblendet · Ohne Twitch-Abo (lokal)");
  await row.getByRole("button", { name: "Einblenden: Wörter im Test" }).click();
  await expect(row).toContainText("Eingeblendet seit");
  await expect(shown).toContainText("Wörter im Test");
  await expect(shown).toContainText("Schreib ein Wort in den Chat");
  await shot(page, "t6-1519-pult-eingeblendet");
  await shot(overlay, "t6-overlay");

  const size = widgetKindInfo("hot_words")!.size({});
  const expectInPlace = async (): Promise<void> => {
    const scene = scenes.at(-1)!;
    const fit = overlaySceneFit(overlay.viewportSize()!, scene);
    const wide = place.sw / 100 * scene.w * fit.scale;
    const expected = { x: fit.left + place.x / 100 * scene.w * fit.scale, y: fit.top + place.y / 100 * scene.h * fit.scale,
      width: wide, height: wide * size.h / size.w };
    await expect.poll(async () => {
      const found = await shown.boundingBox();
      if (!found) return null;
      return (["x", "y", "width", "height"] as const).every((key) => Math.abs(found[key] - expected[key]) < 1)
        ? "am Platz" : JSON.stringify({ found, expected });
    }).toBe("am Platz");
  };
  await expectInPlace();
  await load(() => overlay.reload());
  await expect(shown).toContainText("Wörter im Test");
  await expectInPlace();

  await row.getByRole("button", { name: "Ausblenden: Wörter im Test" }).click();
  await expect(row).toContainText("Ausgeblendet");
  await expect(shown).toHaveCount(0);
  await load(() => overlay.reload());
  expect(shownItems()).toEqual([]);
  await expect(shown).toHaveCount(0);
});

test("text and image: created with a picture, placed, shown from the desk and hidden", async ({ page, context }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const image = await uploadMedia(page, "Testbild", "image/gif", dot);
  await page.reload();
  await openView(page, "widgets");
  const panel = page.locator('[data-panel="widgets"]');
  await panel.locator("summary", { hasText: "Widget hinzufügen" }).click();
  await panel.getByRole("button", { name: "Text und Bild" }).click();
  await panel.getByRole("button", { name: "Eintrag hinzufügen" }).click();
  await panel.getByLabel("Bild", { exact: true }).selectOption({ label: "Testbild" });
  await panel.getByLabel("Text", { exact: true }).fill("Folgt uns");
  await panel.getByRole("button", { name: "Eintrag hinzufügen" }).click();
  await panel.getByLabel("Text", { exact: true }).fill("Bis bald");
  await panel.getByLabel("Wechsel in Sekunden").fill("3");
  await page.locator("[data-page-save]").click();
  await expect.poll(async () => (await widgetsOf(page))[0]!.settings).toMatchObject({ rotate_s: 3,
    items: [{ media_id: image.id, text: "Folgt uns" }, { media_id: null, text: "Bis bald" }] });
  const [created] = await widgetsOf(page);

  await panel.getByRole("button", { name: "In der Szene platzieren" }).click();
  await expect(frameOf(page, created!)).toContainText("Folgt uns");
  const width = page.getByLabel("Text und Bild Breite %");
  await expect(width).toBeEnabled();
  await width.fill("40");
  await width.press("Tab");
  await expect.poll(async () => (await widgetsOf(page))[0]!.place.sw).toBe(40);

  const { overlay, scenes, load, shownItems } = await openOverlay(page, context);
  const shown = overlay.locator(`#widgets [data-widget-id="${String(created!.id)}"]`);
  const [first, second] = [shown.locator("[data-widget-entry]").nth(0), shown.locator("[data-widget-entry]").nth(1)];
  await openView(page, "desk");
  const row = page.getByRole("region", { name: "Widgets" });
  await row.getByRole("button", { name: "Einblenden: Text und Bild" }).click();
  await expect(row).toContainText("Eingeblendet seit");
  await expect(first).toBeVisible();
  await expect.poll(() => first.locator("img").evaluate((picture: HTMLImageElement) => picture.complete && picture.naturalWidth)).toBe(1);
  await expect.poll(async () => {
    const box = await shown.boundingBox();
    const fit = overlaySceneFit(overlay.viewportSize()!, scenes.at(-1)!);
    return box && Math.abs(box.width - 0.4 * scenes.at(-1)!.w * fit.scale) < 1;
  }).toBe(true);
  await shot(overlay, "t6-overlay-text-bild");
  // Beide Einträge kommen dran, reihum.
  await expect(second).toBeVisible();
  await expect(second).toContainText("Bis bald");
  await expect(first).toBeHidden();
  await expect(first).toBeVisible();

  await row.getByRole("button", { name: "Ausblenden: Text und Bild" }).click();
  await expect(shown).toHaveCount(0);
  await load(() => overlay.reload());
  expect(shownItems()).toEqual([]);
});

for (const loads of [true, false]) {
  test(`the scene shows the emote ${loads ? "as an image" : "by its name if the image fails"}`, async ({ page }) => {
    const widget = await newWidget(page, "Hot Words");
    let requests = 0;
    await page.route(`${twitchImages}/emoticons/**`, async (route) => {
      requests += 1;
      await (loads ? route.fallback() : route.fulfill({ status: 404, body: "" }));
    });
    await page.addInitScript(() => {
      const blocked: string[] = [];
      Object.assign(window, { blockedByPolicy: blocked });
      document.addEventListener("securitypolicyviolation", ({ violatedDirective, blockedURI }) => {
        blocked.push(`${violatedDirective} ${blockedURI}`);
      });
    });
    await page.reload();
    await openScene(page);
    const frame = frameOf(page, widget);
    // Ausgeblendet steht es erst auf der Bühne, wenn es gewählt ist.
    await rowOf(page, widget).click();
    await expect(frame).toContainText("vielleicht");
    const emote = frame.locator("img");
    if (loads) {
      await expect(emote).toHaveAttribute("alt", "Kappa");
      await expect.poll(() => emote.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBe(1);
      await expect(frame).not.toContainText("Kappa");
    } else {
      await expect(frame).toContainText("Kappa");
      await expect(emote).toHaveCount(0);
    }
    // Eine von der CSP gesperrte Adresse käme gar nicht bis zum Test.
    expect(requests).toBeGreaterThan(0);
    expect(await page.evaluate(() => (window as unknown as { blockedByPolicy: string[] }).blockedByPolicy)).toEqual([]);
  });
}

/** Was quer oder senkrecht rollt und was im Inhalt beim Rollen stehen bliebe. */
function layoutOf(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const name = (node: Element): string => node === root ? "Seite" : `${node.tagName.toLowerCase()}.${node.className}`;
    const scrolls = (value: string): boolean => value === "auto" || value === "scroll";
    const shown = [...document.querySelectorAll<HTMLElement>("body *")].filter((node) => node.clientWidth > 0 && node.clientHeight > 0);
    return {
      sideways: [...(root.scrollWidth > root.clientWidth ? [root] : []), ...shown.filter((node) =>
        scrolls(getComputedStyle(node).overflowX) && node.scrollWidth > node.clientWidth + 1)].map(name),
      scrollers: [...(root.scrollHeight > root.clientHeight ? [root] : []), ...shown.filter((node) =>
        scrolls(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1)].map(name),
      sticking: shown.filter((node) => node.closest(".workspace-main") &&
        ["sticky", "fixed"].includes(getComputedStyle(node).position)).map(name)
    };
  });
}

/** Abstand jedes Elements zur linken und rechten Kante des Inhalts, in ganzen Pixeln. */
function edgesOf(page: Page, selectors: string[]) {
  return page.evaluate((selectors) => {
    const main = document.querySelector(".workspace-main")!;
    const [outer, style] = [main.getBoundingClientRect(), getComputedStyle(main)];
    const [left, right] = [outer.left + Number.parseFloat(style.paddingLeft), outer.right - Number.parseFloat(style.paddingRight)];
    return Object.fromEntries(selectors.map((selector) => {
      const box = document.querySelector(selector)!.getBoundingClientRect();
      return [selector, { left: Math.round(box.left - left) + 0, right: Math.round(right - box.right) + 0 }];
    }));
  }, selectors);
}

/** Fokussiert per Tastatur, damit der Rahmen wie beim Bedienen erscheint, und nennt, was ihn abschneidet oder verdeckt. */
async function focusFaults(page: Page, control: Locator): Promise<string[]> {
  await control.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(control).toBeFocused();
  return control.evaluate((element) => {
    const style = getComputedStyle(element);
    if (style.outlineStyle === "none") return ["kein Fokusrahmen"];
    const ring = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
    const box = element.getBoundingClientRect();
    const outer = { left: box.left - ring, top: box.top - ring, right: box.right + ring, bottom: box.bottom + ring };
    const faults: string[] = [];
    const within = (label: string, left: number, top: number, right: number, bottom: number): void => {
      if (outer.left < left - 0.5 || outer.top < top - 0.5 || outer.right > right + 0.5 || outer.bottom > bottom + 0.5) faults.push(label);
    };
    within("Fenster", 0, 0, document.documentElement.clientWidth, document.documentElement.clientHeight);
    for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
      if (getComputedStyle(node).overflow === "visible") continue;
      const clip = node.getBoundingClientRect();
      const [left, top] = [clip.left + node.clientLeft, clip.top + node.clientTop];
      within(`${node.tagName.toLowerCase()}.${node.className}`, left, top, left + node.clientWidth, top + node.clientHeight);
    }
    for (const selector of [".channel-header", ".rail", ".savebar"]) {
      const cover = document.querySelector(selector)?.getBoundingClientRect();
      if (cover && cover.width > 0 && outer.left < cover.right && outer.right > cover.left && outer.top < cover.bottom && outer.bottom > cover.top) {
        faults.push(selector);
      }
    }
    return faults.map((fault) => `${element.getAttribute("aria-label") ?? (element.id || element.textContent)}: ${fault}`);
  });
}

/** Jedes Bedienelement darin; von einer langen Reihe Chips genügen der erste und der letzte. */
async function expectFocusVisible(page: Page, scope: Locator): Promise<void> {
  const controls = scope.locator(":is(a[href],button,input,select,summary,[tabindex='0'])" +
    ":not(.term-chip:nth-child(n+2):nth-last-child(n+2) *):visible:enabled");
  const count = await controls.count();
  expect(count).toBeGreaterThan(0);
  const faults: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const control = controls.nth(index);
    // In einer Gruppe von Optionen hält Tab nur bei der gewählten.
    if (await control.evaluate((element) => element instanceof HTMLInputElement && element.type === "radio" && !element.checked)) continue;
    faults.push(...await focusFaults(page, control));
  }
  expect(faults).toEqual([]);
}

/** Genug, dass die Seite „Widgets“ auch im breiten Fenster rollt. */
const manyFillers = Array.from({ length: 80 }, (_, index) =>
  `wort${"abcdefghij"[Math.floor(index / 10)]!}${"abcdefghij"[index % 10]!}`);

for (const [width, height] of [[1519, 739], [390, 844]] as const) {
  const isWide = width === 1519;
  const at = `at ${String(width)} x ${String(height)}`;
  const flush = { left: 0, right: 0 };

  test(`the page of the widgets scrolls in one place ${at}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await newWidget(page, "Hot Words", { extra_fillers: manyFillers });
    await openView(page, "widgets");
    const panel = page.locator('[data-panel="widgets"]');
    // Mit einer Änderung, damit am Handy auch die Speicherleiste über dem Inhalt schwebt.
    await panel.getByLabel("Name, auch im Overlay").fill("Wörter im Chat");
    await expect(page.locator("[data-page-save]")).toBeEnabled();
    await shot(page, `t6-${String(width)}-widgets`);
    expect(await layoutOf(page)).toEqual({ sideways: [], scrollers: ["Seite"], sticking: [] });
    expect(await edgesOf(page, [".wg-head", ".wg-widget", ".wg-form"]))
      .toEqual({ ".wg-head": flush, ".wg-widget": flush, ".wg-form": flush });
    await expectFocusVisible(page, panel);
    await shot(page, `t6-${String(width)}-widgets-unten`);
  });

  test(`the scene with a widget scrolls in one place ${at}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const widget = await newWidget(page, "Hot Words");
    const { status } = await call(page, "POST", `/widgets/${String(widget.id)}/show`, { expected_record_id: widget.record_id, overlay: "main" });
    expect(status).toBe(204);
    // So viele Platzierungen, dass die Liste länger ist als das Fenster; nur in der Antwort, im Testkanal bleibt nichts zurück.
    await page.route("**/api/c/4567/alerts", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const data = await response.json() as { alerts: object[] };
      const copies = Array.from({ length: 12 }, (_, index) => ({ ...data.alerts[0], id: 9001 + index,
        record_id: `copy-${String(index)}`, name: `Kopie ${String(index + 1)}` }));
      await route.fulfill({ response, json: { ...data, alerts: [...data.alerts, ...copies] } });
    });
    await page.reload();
    await openScene(page);
    const frame = frameOf(page, widget);
    await expect(frame).toContainText("vielleicht");
    // Noch nicht gewählt: Sonst ist der gelbe Rahmen der Auswahl zugleich der des Fokus, wie bei den Alerts.
    await expect(frame).toHaveAttribute("aria-disabled", "false");
    expect(await focusFaults(page, frame)).toEqual([]);
    await shot(page, `t6-${String(width)}-szene-fokus`);
    const row = rowOf(page, widget);
    await row.click();
    await expect(frame).toHaveClass(/is-selected/);
    expect(await layoutOf(page)).toEqual({ sideways: [], scrollers: ["Seite"], sticking: [] });
    expect(await edgesOf(page, [".scene-toolbar", ".scene-stage-wrap", ".scene-list"])).toMatchObject({ ".scene-toolbar": flush,
      ".scene-stage-wrap": isWide ? { left: 0 } : flush, ".scene-list": isWide ? { right: 0 } : flush });
    expect(await focusFaults(page, row)).toEqual([]);
    await expectFocusVisible(page, page.locator(`[data-scene-values="widget:${String(widget.id)}"]`));
    await expectFocusVisible(page, frame);
    await page.evaluate(() => { window.scrollTo(0, 0); });
    await shot(page, `t6-${String(width)}-szene`);
  });

  test(`the desk keeps its columns with a widget ${at}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await newWidget(page, "Hot Words");
    // Mehr Ereignisse, als der Strom auf einmal zeigt. „Ignoriert“, damit die Bühne keine Szene dazu sucht.
    const events = Array.from({ length: 30 }, (_, index) => ({ seq: 30 - index, type: "channel.raid", status: "ignored", phase: null,
      user_name: "Beispiel", rule_name: null, received_at: 30 - index, is_test: 1 }));
    await page.route("**/events?*", (route) => route.fulfill({ json: { events } }));
    await page.reload();
    await openView(page, "desk");
    await expect(page.locator(".lv-widgets")).toContainText("Ausgeblendet");
    await expect(page.locator("[data-stream-seq]")).toHaveCount(30);
    await shot(page, `t6-${String(width)}-pult`);
    // Im Pult rollt der Ereignisstrom in sich, am Handy zusätzlich zur Seite. Das Widget bringt nichts dazu.
    expect(await layoutOf(page)).toEqual({ sideways: [], scrollers: [...(isWide ? [] : ["Seite"]), "div.lv-list"], sticking: [] });
    const edges = await edgesOf(page, [".lv-main", ".lv-counters", ".lv-stream", ".lv-widgets"]);
    expect(edges[".lv-widgets"]).toEqual(edges[".lv-stream"]);
    expect(edges[".lv-widgets"]).toEqual(edges[".lv-counters"]);
    expect(edges[".lv-widgets"]!.right).toBe(0);
    expect(edges[".lv-main"]!.left).toBe(0);
    if (isWide) {
      const bottom = (selector: string) => page.locator(selector).evaluate((element) => element.getBoundingClientRect().bottom);
      expect(await bottom(".lv-widgets"), "unten bündig mit dem Testpult").toBeCloseTo(await bottom(".lv-desk"), 0);
    } else expect(edges[".lv-widgets"]).toEqual(flush);
    await expectFocusVisible(page, page.locator(".lv-widgets"));
    await shot(page, `t6-${String(width)}-pult-fokus`);
  });
}

for (const [width, height] of [[1280, 470], [1280, 610], [1280, 620], [1519, 739], [899, 740], [360, 740]] as const) {
  test(`the rail holds eight places and the search at ${String(width)} x ${String(height)}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const isWide = width >= 900;
    const rail = page.locator(".rail");
    await expect(rail.locator("[data-place]")).toHaveText(["Live", "Regeln", "Alerts", "Widgets", "Szenen", "Material", "Kanal", "Änderungen"]);
    // Schmal liegen „Änderungen“ und „Suchen“ im Kopf.
    const places = rail.locator("[data-place]:visible");
    await expect(places).toHaveCount(isWide ? 8 : 7);
    const header = page.locator(".channel-header");
    const others = isWide ? [rail.getByRole("button", { name: "Schnellsuche öffnen" })]
      : [header.getByRole("button", { name: "Änderungen", exact: true }), header.getByRole("button", { name: "Schnellsuche öffnen" })];
    for (const other of others) {
      await expect(other).toBeInViewport({ ratio: 1 });
      await other.click({ trial: true });
    }
    await page.evaluate(async () => { await document.fonts.ready; });
    // Gewählt ist das Wort fetter und damit breiter.
    for (const place of await places.all()) {
      await place.click();
      await expect(place).toHaveAttribute("aria-current", "page");
      const items = await places.evaluateAll((links) => links.map((link) => {
        const box = link.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(link.querySelector("span")!);
        const word = text.getBoundingClientRect();
        const icon = link.querySelector("svg")!.getBoundingClientRect();
        return { name: link.textContent, left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height,
          fits: word.left >= box.left && word.right <= box.right && icon.top >= box.top && word.top >= icon.bottom && word.bottom <= box.bottom };
      }));
      for (const [index, item] of items.entries()) {
        expect(item.fits, `${item.name}: Zeichen und Wort ganz im Feld`).toBe(true);
        expect(Math.min(item.width, item.height), item.name).toBeGreaterThanOrEqual(isWide ? 36 : 44);
        expect(item.bottom, item.name).toBeLessThanOrEqual(height);
        expect(item.right, item.name).toBeLessThanOrEqual(width);
        const before = items[index - 1];
        if (before) expect(isWide ? item.top >= before.bottom : item.left >= before.right, `${item.name} überdeckt nichts`).toBe(true);
      }
      if (isWide) {
        const search = (await others[0]!.boundingBox())!;
        expect(search.height).toBeGreaterThanOrEqual(36);
        expect(search.y, "„Suchen“ liegt unter dem letzten Ort").toBeGreaterThanOrEqual(items.at(-1)!.bottom);
      }
      expect(await rail.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
    }
    if (process.env.SHOT_DIR) {
      console.log(width, height, JSON.stringify(await rail.evaluate((element) => {
        const boxes = [...element.querySelectorAll("[data-place],.rail-search")].map((item) => item.getBoundingClientRect())
          .filter((box) => box.height > 0);
        return { places: [boxes[0]!.width, boxes[0]!.height], last: [boxes.at(-1)!.width, boxes.at(-1)!.height],
          bottom: boxes.at(-1)!.bottom, gap: boxes.at(-1)!.top - boxes.at(-2)!.bottom };
      })));
    }
    await openScene(page);
    await shot(page, `leiste-${String(width)}x${String(height)}`);
  });
}
