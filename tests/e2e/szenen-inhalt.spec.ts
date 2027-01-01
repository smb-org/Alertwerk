import type { BrowserContext, Locator, Page } from "@playwright/test";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import type { OverlayInfo } from "../../src/shared/overlays";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { defaultWebPageSettings } from "../../src/shared/web-page";
import type { WidgetView } from "../../src/shared/widgets";
import { expect, test } from "./fixtures";
import { expectFocusVisible, layoutOf } from "./layout";
import { openScene, openView } from "./navigation";
import { placeWidget, showWidget } from "./scene-content";
import { saveScene } from "./scene-controls";
import { settingsPath, type E2ESession } from "./session";

/*
 * Inhalt eines Widgets rechts in der Szene: bis zur Seite einer zweiten Szene, und der Aufbau der Spalte, gemessen.
 * Alle fremden Hosts sind erfunden, und der Test beantwortet sie selbst.
 */

const origin = `http://localhost:${process.env.E2E_PORT ?? 22175}`;
/** Der Kanal gehört allen Specs: Was hier entsteht, trägt diesen Anfang und geht am Ende wieder. */
const MARK = "Inhalt";

const api = <T>(page: Page, method: string, path: string, body: unknown = {}): Promise<T> => page.evaluate(async ([method, path, body]) => {
  const response = await fetch(`/api/c/4567${path}`, { method,
    ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body }) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}, [method, path, JSON.stringify(body)] as const) as Promise<T>;

const widgetsOf = async (page: Page) => (await api<{ widgets: WidgetView[] }>(page, "GET", "/widgets")).widgets;
const expected = ({ revision, record_id }: { revision: number | null; record_id: string | null }) =>
  ({ expected_revision: revision, expected_record_id: record_id });

async function removeOwn(page: Page): Promise<void> {
  for (const widget of (await widgetsOf(page)).filter(({ name }) => name.startsWith(MARK))) await api(page, "DELETE", `/widgets/${String(widget.id)}`, expected(widget));
  const { overlays } = await api<{ overlays: OverlayInfo[] }>(page, "GET", "/overlays");
  for (const scene of overlays.filter(({ name }) => name.startsWith(MARK))) await api(page, "DELETE", `/overlays/${scene.key}`, expected(scene));
}

test.beforeEach(async ({ page, context }) => {
  // Nichts geht ins Netz. Spätere Regeln gelten vor früheren.
  await context.route(/^https:\/\//u, (route) => route.abort());
  await context.route(/^https:\/\/(?:alt|neu)\.example\//u, (route) => route.fulfill({ contentType: "text/html",
    body: `<!doctype html><p>${new URL(route.request().url()).hostname}</p>` }));
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  expect(response.ok()).toBeTruthy();
  const cookie = response.headers()["set-cookie"]!.split(";", 1)[0]!;
  await context.addCookies([{ name: "__Host-aw_session", value: cookie.slice(cookie.indexOf("=") + 1),
    url: origin.replace("http:", "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
  // Die Alerts anderer Specs lägen auf der Bühne über den Widgets.
  await page.route("**/api/c/4567/alerts", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const real = await route.fetch();
    const data = await real.json() as { alerts: object[] };
    await route.fulfill({ response: real, json: { ...data, alerts: data.alerts.map((alert) => ({ ...alert, places: [] })) } });
  });
  await page.goto(settingsPath(JSON.parse(await response.text()) as E2ESession));
  await removeOwn(page);
});

test.afterEach(async ({ page, context }) => {
  for (const other of context.pages()) if (other !== page) await other.close();
  await removeOwn(page);
});

const entry = (text: string) => ({ ...defaultTextImageItem(), text });
const textImage = (items: object[], patch = {}) => ({ ...defaultTextImageSettings(), items, ...patch });
const add = (page: Page, kind: string, name: string, settings: object, rest = {}): Promise<WidgetView> =>
  api(page, "POST", "/widgets", { kind, name: `${MARK} ${name}`, settings, ...rest });

/** Legt es in beide Szenen und blendet es in beiden ein. */
async function intoBoth(page: Page, scene: OverlayInfo, widget: WidgetView, y: number): Promise<void> {
  for (const key of ["main", scene.key]) {
    await placeWidget(page, key, widget.id, { x: 5, y, sw: 25 });
    await showWidget(page, key, widget.id, true);
  }
}

async function openOverlay(context: BrowserContext, scene: OverlayInfo): Promise<Page> {
  const overlay = await context.newPage();
  await overlay.goto(scene.url!);
  return overlay;
}

const rowOf = (page: Page, { id }: WidgetView) => page.locator(`.scene-list-row[data-target-id="widget:${String(id)}"]`);
const contentOf = (page: Page) => page.locator("[data-scene-content]");
const group = (page: Page, title: string) => contentOf(page).getByRole("button", { name: new RegExp(`^${title}`, "u") });
async function waitForPlacements(page: Page): Promise<void> {
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
}

test("geänderter Inhalt jeder Art kommt erst mit „Speichern“ in die zweite Szene", async ({ page, context }) => {
  test.setTimeout(90_000);
  const scene = await api<OverlayInfo>(page, "POST", "/overlays", { name: `${MARK} Zwei`, w: 1280, h: 720 });
  const banner = await add(page, "text_image", "Banner", textImage([entry("Alter Text")]));
  const words = await add(page, "hot_words", "Wörter", defaultHotWordsSettings());
  const foreign = await add(page, "web_page", "Seite", defaultWebPageSettings(), { address: "https://alt.example/box?key=alt" });
  await intoBoth(page, scene, banner, 5);
  await intoBoth(page, scene, words, 35);
  await intoBoth(page, scene, foreign, 65);
  const overlay = await openOverlay(context, scene);
  const shown = ({ id }: WidgetView) => overlay.locator(`#widgets [data-widget-id="${String(id)}"]`);
  await expect(shown(banner)).toContainText("Alter Text");
  await expect(shown(words)).toContainText(words.name);
  await expect(shown(foreign).locator("iframe").contentFrame().getByText("alt.example")).toBeVisible();

  await page.reload();
  await openScene(page);
  await waitForPlacements(page);
  await rowOf(page, banner).click();
  await expect(contentOf(page)).toContainText(`Gilt überall, auch in ${scene.name}.`);
  await contentOf(page).getByRole("textbox", { name: "Text", exact: true }).fill("Neuer Text");
  await rowOf(page, words).click();
  await contentOf(page).getByRole("textbox", { name: "Name, auch im Overlay" }).fill(`${MARK} Neue Wörter`);
  // Ein Doppelklick führt in das erste Feld und nicht aus der Szene.
  await page.locator(`[data-scene-stage] [data-scene-id="widget:${String(foreign.id)}"]`).dblclick();
  await expect(contentOf(page).getByRole("textbox", { name: "Name", exact: true })).toBeFocused();
  const address = contentOf(page).getByRole("textbox", { name: "Neue Adresse" });
  await expect(address).toHaveValue("");
  await address.fill("https://neu.example/box?key=neu");
  await expect(page.locator(`[data-scene-stage] [data-scene-id="widget:${String(foreign.id)}"]`)).toContainText("neu.example");

  // Bis hierher steht im Stream nichts davon; die Seite hätte es längst bekommen.
  await overlay.waitForTimeout(500);
  await expect(shown(banner)).toContainText("Alter Text");
  await expect(shown(words)).toContainText(words.name);
  await expect(shown(foreign).locator("iframe").contentFrame().getByText("alt.example")).toBeVisible();

  await saveScene(page);
  await expect(shown(banner)).toContainText("Neuer Text");
  await expect(shown(words)).toContainText(`${MARK} Neue Wörter`);
  await expect(shown(foreign).locator("iframe").contentFrame().getByText("neu.example")).toBeVisible();
  await expect(address).toHaveValue("");
  await expect(contentOf(page)).toContainText("neu.example ist eingetragen.");
});

const shot = async (page: Page, name: string, fullPage = false): Promise<void> => {
  if (!process.env.SHOT_DIR) return;
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png`, fullPage });
};

/** Drei Widgets, wie sie im Alltag aussehen, und neun Bilder, damit die Auswahl ihre Suche hat. */
async function fill(page: Page): Promise<{ banner: WidgetView; words: WidgetView; foreign: WidgetView }> {
  await page.route("**/api/c/4567/media", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const data = await response.json() as { media: object[] };
    const images = Array.from({ length: 9 }, (_, index) => ({ id: 9101 + index, kind: "image", name: `Ein Bild mit langem Namen ${String(index + 1)}`,
      mime: "image/svg+xml", bytes: 90, duration_ms: null, url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/%3E" }));
    await route.fulfill({ response, json: { ...data, media: [...data.media, ...images] } });
  });
  const banner = await add(page, "text_image", "Banner", textImage([entry("Präsentiert von Beispielbräu"), entry("Heute 10 % mit dem Code FUCHS"), entry("Danke")],
    { format: "strip", schedule: { every_min: 20, for_s: 30 }, rotate_s: 12 }));
  const words = await add(page, "hot_words", "Wörter", { ...defaultHotWordsSettings(), auto_hide_min: 10, extra_fillers: ["lol", "gg", "moin"] });
  const foreign = await add(page, "web_page", "Chat-Box", defaultWebPageSettings(), { address: "https://alt.example/box" });
  for (const [index, { id }] of [banner, words, foreign].entries()) {
    await placeWidget(page, "main", id, { x: 5 + index * 30, y: 60, sw: 25 });
    await showWidget(page, "main", id, true);
  }
  return { banner, words, foreign };
}

/** Was in der rechten Spalte über ihren Rand steht oder, mit `least`, kleiner ist als eine Fingerkuppe. */
const faultsOf = (page: Page, least = 0): Promise<string[]> => page.locator("[data-scene-settings]").evaluate((column, least) => {
  const edge = column.getBoundingClientRect();
  const faults: string[] = [];
  const nameOf = (element: Element): string => element.getAttribute("aria-label") || (element.id || element.textContent!.trim()).slice(0, 60);
  for (const element of column.querySelectorAll<HTMLElement>("*")) {
    const box = element.getBoundingClientRect();
    if (box.width === 0 || element.closest("svg,.wg-preview,.scene-chosen-card,.sr-only,[popover],dialog")) continue;
    // Nur die Linien der Gruppen gehen bis an den Rand.
    const inset = element.closest("[data-scene-content]") && !element.matches(".scene-folds,.scene-fold") ? 14 : 0;
    if (box.left < edge.left + inset - 0.5 || box.right > edge.right - inset + 0.5) faults.push(`ragt hinaus: ${nameOf(element)}`);
    if (element.matches("button,span") && element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0 &&
      getComputedStyle(element).textOverflow !== "ellipsis") faults.push(`läuft über: ${nameOf(element)}`);
    if (least > 0 && element.matches("button,input,select,textarea,summary")) {
      const hit = element.matches("[type=checkbox],[type=radio]") ? element.closest("label")!.getBoundingClientRect() : box;
      if (hit.height < least - 0.5 || hit.width < least - 0.5) faults.push(`zu klein: ${nameOf(element)} ${String(Math.round(hit.width))} x ${String(Math.round(hit.height))}`);
    }
  }
  return faults;
}, least);

/** Ganz im Fenster. */
async function expectInside(page: Page, window: Locator): Promise<void> {
  const box = (await window.boundingBox())!;
  const { width, height } = page.viewportSize()!;
  expect(Math.min(box.x, box.y)).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
}

for (const [width, height] of [[1519, 739], [1100, 739], [1000, 739]] as const) {
  test(`bei ${String(width)} x ${String(height)} rollt mit jeder Art nur die Spalte, und nichts ragt hinaus`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height });
    const { banner, words, foreign } = await fill(page);
    await page.reload();
    await openScene(page);
    await waitForPlacements(page);
    const settings = page.getByRole("button", { name: "Einstellungen ein- und ausklappen" });
    const pick = async (widget: WidgetView) => {
      // Bei zwei Spalten zeigt ein Doppelklick auf der Bühne die Einstellungen.
      if (width < 1100) await page.locator(`[data-scene-stage] [data-scene-id="widget:${String(widget.id)}"]`).dblclick();
      else await rowOf(page, widget).click();
      await expect(settings).toHaveAttribute("aria-expanded", "true");
      await expect(contentOf(page)).toBeVisible();
    };
    const check = async (name: string) => {
      const { sideways, scrollers, sticking } = await layoutOf(page);
      // Ein offenes Fenster schwebt über allem.
      expect({ sideways, sticking: sticking.filter((found) => !/ float |\.float /u.test(`${found} `)), rollt: scrollers.includes("Seite") }, name).toEqual({ sideways: [], sticking: [], rollt: false });
      expect(await faultsOf(page), name).toEqual([]);
      await shot(page, `${String(width)}-${name}`);
    };
    const fold = async (title: string, name: string) => {
      await group(page, title).click();
      await expect(group(page, title)).toHaveAttribute("aria-expanded", "true");
      await group(page, title).evaluate((button) => button.closest("h3")!.parentElement!.scrollIntoView({ block: "end" }));
      await check(name);
    };

    await pick(banner);
    await expect(contentOf(page).locator(".wg-preview")).toHaveCount(0);
    await check("text-bild");
    await contentOf(page).getByRole("button", { name: "Bild wählen" }).click();
    const images = page.getByRole("dialog", { name: "Bild wählen" });
    await expectInside(page, images);
    await check("text-bild-bildauswahl");
    await page.keyboard.press("Escape");
    await fold("Schrift und Farben", "text-bild-schrift");
    await contentOf(page).getByRole("button", { name: "Farbe wählen" }).click();
    await expectInside(page, page.locator("[data-color-picker]"));
    await check("text-bild-farbfeld");
    await page.keyboard.press("Escape");
    await fold("Name, Format, Zeitplan", "text-bild-name");
    await expectFocusVisible(page, contentOf(page));

    await pick(words);
    await check("hot-words");
    await fold("Im Chat bedienen", "hot-words-chat");
    await fold("Füllwörter und Bots", "hot-words-listen");
    await expectFocusVisible(page, contentOf(page));
    await contentOf(page).getByRole("textbox", { name: "Einträge" }).fill("99");
    await contentOf(page).getByRole("textbox", { name: "Wort erscheint ab" }).fill("0");
    await contentOf(page).getByRole("textbox", { name: "Einträge" }).scrollIntoViewIfNeeded();
    await check("hot-words-fehler");

    await pick(foreign);
    await check("fremde-seite");
    await fold("Vor dem Stream prüfen", "fremde-seite-hinweis");
    await expectFocusVisible(page, contentOf(page));
  });
}

test("eine lange Liste von Füllwörtern rollt in der Spalte, nicht die Seite", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const words = await add(page, "hot_words", "Wörter", { ...defaultHotWordsSettings(),
    extra_fillers: Array.from({ length: 100 }, (_, index) => `füllwort${String(index)}`) });
  await placeWidget(page, "main", words.id, { x: 5, y: 5, sw: 20 });
  await page.reload();
  await openScene(page);
  await waitForPlacements(page);
  await rowOf(page, words).click();
  await group(page, "Füllwörter und Bots").click();
  await expect(contentOf(page)).toContainText("100 von 100");
  const { scrollers, sideways } = await layoutOf(page);
  expect(sideways).toEqual([]);
  expect(scrollers).not.toContain("Seite");
  expect(scrollers).toContain("section.scene-column scene-settings-column");
  expect(await faultsOf(page)).toEqual([]);
});

test("bei 390 px führt „Einstellungen“ zum Inhalt und wieder zurück, und jedes Ziel passt für den Finger", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { banner, words, foreign } = await fill(page);
  await page.reload();
  await openScene(page);
  await waitForPlacements(page);
  const check = async (name: string, title?: string) => {
    if (title) await group(page, title).click();
    const { sideways, scrollers } = await layoutOf(page);
    expect({ sideways, scrollers }, name).toEqual({ sideways: [], scrollers: ["Seite"] });
    expect(await faultsOf(page, 44), name).toEqual([]);
    await contentOf(page).evaluate((element) => { window.scrollTo(0, element.getBoundingClientRect().top + scrollY - 120); });
    await shot(page, `390-${name}`);
  };
  const open = async (widget: WidgetView) => {
    await rowOf(page, widget).click();
    await page.locator("[data-scene-tools]").getByRole("button", { name: `Einstellungen: ${widget.name}` }).click();
    await expect(page.locator("[data-scene-settings]").getByRole("heading", { level: 2, name: widget.name })).toBeInViewport();
  };

  await open(banner);
  // Die Bühne steht weit darüber.
  await expect(contentOf(page).locator(".wg-preview")).toContainText("Präsentiert von Beispielbräu");
  await shot(page, "390-text-bild-kopf");
  await check("text-bild");
  await contentOf(page).getByRole("button", { name: "Bild wählen" }).click();
  const images = page.getByRole("dialog", { name: "Bild wählen" });
  await expectInside(page, images);
  expect((await images.boundingBox())!.width).toBe(374);
  // Titel und Schließen stehen in einer Zeile, die Suche darunter.
  const close = (await images.getByRole("button", { name: "Schließen" }).boundingBox())!;
  const title = (await images.getByRole("heading", { name: "Bild wählen" }).boundingBox())!;
  const search = (await images.getByRole("searchbox").boundingBox())!;
  expect(search.y).toBeGreaterThanOrEqual(Math.max(close.y + close.height, title.y + title.height));
  expect(Math.min(close.height, close.width, search.height)).toBeGreaterThanOrEqual(44);
  await shot(page, "390-text-bild-bildauswahl");
  await page.keyboard.press("Escape");
  await check("text-bild-schrift", "Schrift und Farben");
  await contentOf(page).getByRole("button", { name: "Farbe wählen" }).click();
  const picker = page.locator("[data-color-picker]");
  await expectInside(page, picker);
  expect((await picker.boundingBox())!.width).toBe(374);
  await shot(page, "390-text-bild-farbfeld");
  await page.keyboard.press("Escape");
  await check("text-bild-name", "Name, Format, Zeitplan");
  await page.getByRole("button", { name: "Zurück zur Liste" }).click();
  await expect(rowOf(page, banner)).toBeFocused();

  await open(words);
  await check("hot-words");
  await check("hot-words-chat", "Im Chat bedienen");
  await check("hot-words-listen", "Füllwörter und Bots");
  await open(foreign);
  await check("fremde-seite");
  await check("fremde-seite-hinweis", "Vor dem Stream prüfen");
});

test("Hinweise zum Inhalt passen in die Spalte: nebenan geändert, gesperrt, entfernt", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1519, height: 739 });
  const { banner, words } = await fill(page);
  await page.reload();
  await openScene(page);
  await waitForPlacements(page);
  const entries = contentOf(page).getByRole("textbox", { name: "Einträge" });
  await rowOf(page, words).click();
  await entries.fill("7");
  // Nebenan, an diesem Tab vorbei.
  const now = (await widgetsOf(page)).find(({ id }) => id === words.id)!;
  await api(page, "PUT", `/widgets/${String(words.id)}`, { settings: { ...now.settings, entries: 9, min_persons: 4 }, ...expected(now) });
  const notice = page.locator("[data-content-conflict]");
  await expect(notice).toContainText("Einträge: 9", { timeout: 20_000 });
  await expect(page.locator("[data-scene-announce]")).toHaveText(`„${words.name}“: Wort erscheint ab von nebenan übernommen.`);
  await expect(page.locator("[data-page-save]")).toBeDisabled();
  expect(await faultsOf(page)).toEqual([]);
  expect((await layoutOf(page)).scrollers).not.toContain("Seite");
  await shot(page, "1519-nebenan-geaendert");
  await notice.getByRole("button", { name: "Meine Eingaben behalten" }).click();
  await expect(notice).toHaveCount(0);
  await expect(entries).toHaveValue("7");

  await page.getByRole("button", { name: `Entfernen: ${words.name}` }).first().click();
  await expect(page.locator("[data-scene-values]")).toContainText("Geänderter Inhalt wird nicht gespeichert, solange es entfernt ist.");
  expect(await faultsOf(page)).toEqual([]);
  await shot(page, "1519-entfernt");
  await page.locator("[data-page-discard]").click();

  // „Widgets“ hält eine Eingabe: In der Szene ist der Inhalt gesperrt, und ein Knopf führt dorthin.
  await page.evaluate(() => { location.hash = "#widgets"; });
  const panel = page.locator('[data-panel="widgets"]');
  const inList = panel.getByRole("list", { name: "Alle Widgets" }).getByRole("button", { name: new RegExp(banner.name, "u") });
  await inList.click();
  await panel.getByRole("textbox", { name: "Name", exact: true }).fill(`${MARK} Halb`);
  await page.evaluate(() => { location.hash = "#szenen/main"; });
  await waitForPlacements(page);
  await rowOf(page, banner).click();
  await expect(contentOf(page).getByRole("textbox", { name: "Text", exact: true })).toBeDisabled();
  expect(await faultsOf(page)).toEqual([]);
  await shot(page, "1519-gesperrt");
  await contentOf(page).getByRole("button", { name: "Zu „Widgets“" }).click();
  await expect(panel.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(`${MARK} Halb`);
});

const contentSaved = async (page: Page, widget: WidgetView): Promise<unknown> =>
  (await widgetsOf(page)).find(({ record_id }) => record_id === widget.record_id)!.settings;

test("geänderter Inhalt, über „Speichern“ im Dialog beim Verlassen, steht danach unter „Widgets“", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const banner = await add(page, "text_image", "Banner", textImage([entry("Alter Text")]));
  await placeWidget(page, "main", banner.id, { x: 5, y: 5, sw: 25 });
  await page.reload();
  await openScene(page);
  await waitForPlacements(page);
  await rowOf(page, banner).click();
  await contentOf(page).getByRole("textbox", { name: "Text", exact: true }).fill("Beim Verlassen gesichert");
  await openView(page, "widgets");
  const ask = page.locator("[data-leave-ask]");
  await expect(ask).toContainText("ungespeicherte Änderungen");
  await ask.getByRole("button", { name: "Speichern" }).click();
  const panel = page.locator('[data-panel="widgets"]');
  await expect(panel).toBeVisible();
  await expect.poll(() => contentSaved(page, banner)).toMatchObject({ items: [{ text: "Beim Verlassen gesichert" }] });
  await panel.getByRole("button", { name: new RegExp(banner.name, "u") }).first().click();
  const field = panel.getByRole("textbox", { name: "Text", exact: true });
  await expect(field).toHaveValue("Beim Verlassen gesichert");
  // Nichts hält das Formular mehr gesperrt.
  await expect(field).toBeEditable();
});

test("„Testen“ offen neben den Feldern eines Widgets: das erste Feld bleibt erreichbar", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const banner = await add(page, "text_image", "Banner", textImage([entry("Alter Text")]));
  const words = await add(page, "hot_words", "Wörter", defaultHotWordsSettings());
  await placeWidget(page, "main", banner.id, { x: 5, y: 5, sw: 25 });
  await placeWidget(page, "main", words.id, { x: 50, y: 50, sw: 25 });
  await showWidget(page, "main", banner.id, true);
  await showWidget(page, "main", words.id, true);
  await page.reload();
  await openScene(page);
  await waitForPlacements(page);
  await page.locator("[data-scene-test-open]").click();
  await expect(page.locator("[data-scene-test-window]")).toBeVisible();
  for (const widget of [banner, words]) {
    await page.locator(`[data-scene-stage] [data-scene-id="widget:${String(widget.id)}"]`).dblclick();
    const field = widget.kind === "hot_words" ? contentOf(page).getByRole("textbox", { name: "Name, auch im Overlay" })
      : contentOf(page).getByRole("textbox", { name: "Text", exact: true });
    await expect(field).toBeFocused();
    // Nichts liegt darüber.
    expect(await field.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    })).toBe(true);
  }
});

test("neu angelegt und verworfen: Es steht unter „Vorhandenes“", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const before = await widgetsOf(page);
  await openScene(page);
  await waitForPlacements(page);
  const addButton = page.locator("[data-scene-list] [data-scene-add]");
  await addButton.click();
  await page.getByRole("dialog").locator('[data-add-kind="text_image"]').click();
  await expect(contentOf(page).locator("[data-widget-name]")).toBeFocused();
  const created = (await widgetsOf(page)).find(({ record_id }) => before.every((old) => old.record_id !== record_id))!;
  try {
    await page.locator("[data-page-discard]").click();
    await expect(rowOf(page, created)).toHaveCount(0);
    await addButton.click();
    await page.getByRole("dialog").locator(`[data-add-target="widget:${String(created.id)}"]`).click();
    await expect(rowOf(page, created)).toBeFocused();
    await saveScene(page);
    expect((await widgetsOf(page)).find(({ id }) => id === created.id)!.places.map(({ overlay }) => overlay)).toEqual(["main"]);
  } finally {
    // Sein Name beginnt nicht mit der Marke dieser Datei.
    const left = (await widgetsOf(page)).find(({ record_id }) => record_id === created.record_id);
    if (left) await api(page, "DELETE", `/widgets/${String(left.id)}`, expected(left));
  }
});

test("„Zurück“ im Browser während des Anlegens: Fenster und Szene bleiben, danach liegt es im Entwurf", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openScene(page);
  await waitForPlacements(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  // Nichts wird angelegt: Die Antwort ist erfunden, und die Liste danach nennt es wie ein Server, der es hat.
  const invented = { id: 7001, record_id: "dazu-zurueck", revision: 1, kind: "web_page", name: `${MARK} Zurück`,
    settings: defaultWebPageSettings(), place: { x: 5, y: 5, sw: 25 }, places: [], shown_in: [], live: null, chat: "ok",
    overlay_outdated: false, overlay_denied: false, content_print: "abdruck", address_host: null, address_revision: null };
  let isCreated = false;
  await page.route("**/api/c/4567/widgets", async (route) => {
    if (route.request().method() === "GET" && isCreated) {
      const response = await route.fetch();
      const body = await response.json() as { widgets: unknown[] };
      return route.fulfill({ response, json: { ...body, widgets: [...body.widgets, invented] } });
    }
    if (route.request().method() !== "POST") return route.fallback();
    await held;
    isCreated = true;
    await route.fulfill({ status: 201, json: invented });
  });
  const address = page.url();
  await page.locator("[data-scene-list] [data-scene-add]").click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('[data-add-kind="web_page"]').click();
  await expect(dialog).toContainText("Wird angelegt");
  await page.goBack();
  await expect.poll(() => page.url()).toBe(address);
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.scene-list-row[data-target-id="widget:7001"]')).toBeVisible();
  await expect(contentOf(page).locator("[data-widget-name]")).toBeFocused();
  // Das Aufräumen liest die Liste über dieselbe Seite und soll das Erfundene nicht löschen wollen.
  await page.unrouteAll({ behavior: "wait" });
});
