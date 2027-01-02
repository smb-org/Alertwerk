import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { DEFAULT_WIDGET_PLACE, type WidgetView } from "../../src/shared/widgets";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { defaultWebPageSettings } from "../../src/shared/web-page";
import type { OverlayInfo } from "../../src/shared/overlays";
import { expect, test } from "./fixtures";
import { api } from "./api";
import { focusByTab } from "./keyboard";
import { openScene } from "./navigation";
import { placeWidget, showWidget } from "./scene-content";
import { saveScene } from "./scene-controls";
import { openSettingsPage } from "./session";

const MARK = "Szenenkopie";

const widgetsOf = async (page: Page) => (await api<{ widgets: WidgetView[] }>(page, "GET", "/widgets")).widgets;
const scenesOf = async (page: Page) => (await api<{ overlays: OverlayInfo[] }>(page, "GET", "/overlays")).overlays;
const expected = ({ revision, record_id }: { revision: number | null; record_id: string | null }) =>
  ({ expected_revision: revision, expected_record_id: record_id });
const addWidget = (page: Page, kind: string, name: string, settings: object, extra: object = {}) =>
  api<WidgetView>(page, "POST", "/widgets", { kind, name: `${MARK} ${name}`, settings, ...extra });
async function waitWidgetNamed(page: Page, name: string): Promise<WidgetView> {
  let found: WidgetView | undefined;
  await expect.poll(async () => {
    found = (await widgetsOf(page)).find(({ name: candidate }) => candidate === name);
    return found !== undefined;
  }, { timeout: 20_000 }).toBe(true);
  return found!;
}

async function waitForQueue(page: Page): Promise<void> {
  await expect.poll(async () => {
    const active = await Promise.all(["queued", "playing"].map((status) =>
      api<{ events: unknown[] }>(page, "GET", `/events?status=${status}&limit=100`)));
    return active.reduce((count, result) => count + result.events.length, 0);
  }, { timeout: 150_000, intervals: [1_000] }).toBe(0);
}

async function removeOwn(page: Page): Promise<void> {
  await waitForQueue(page);
  for (const widget of (await widgetsOf(page)).filter(({ name }) => name.startsWith(MARK))) {
    await api(page, "DELETE", `/widgets/${String(widget.id)}`, expected(widget));
  }
  for (const scene of (await scenesOf(page)).filter(({ name }) => name.startsWith(MARK))) {
    await api(page, "DELETE", `/overlays/${scene.key}`, expected(scene));
  }
}

async function openReal(page: Page): Promise<void> {
  await openSettingsPage(page);
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
}

async function prepareScenes(page: Page): Promise<{ current: OverlayInfo; other: OverlayInfo }> {
  const sceneName = (await page.locator('[data-panel-heading="scene"]').textContent())?.trim();
  expect(sceneName).toBeTruthy();
  const current = (await scenesOf(page)).find(({ name }) => name === sceneName);
  expect(current).toBeDefined();
  const other = await api<OverlayInfo>(page, "POST", "/overlays", { name: `${MARK} Nebenan`, w: 1280, h: 720 });
  return { current: current!, other };
}

const rowOf = (page: Page, widget: WidgetView) => page.locator(`.scene-list-row[data-target-id="widget:${String(widget.id)}"]`);
const contentOf = (page: Page) => page.locator("[data-scene-content]");
const addButton = (page: Page) => page.locator("[data-scene-list] [data-scene-add]");
const entry = (text: string) => ({ ...defaultTextImageItem(), text });

async function capture(page: Page, name: string): Promise<void> {
  const directory = process.env.SHOT_DIR ?? "test-results";
  await mkdir(directory, { recursive: true });
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
}

async function openOverlay(context: BrowserContext, scene: OverlayInfo): Promise<Page> {
  const overlay = await context.newPage();
  await overlay.goto(scene.url!);
  return overlay;
}

test.beforeEach(async ({ page, context }) => {
  test.setTimeout(180_000);
  await context.route(/^https:\/\//u, (route) => route.abort());
  await openReal(page);
  await removeOwn(page);
});

test.afterEach(async ({ page, context }) => {
  for (const other of context.pages()) if (other !== page) await other.close();
  await removeOwn(page);
});

test("Als Kopie legt das Widget am Standardplatz dieser Szene an", async ({ page, context }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const { current, other } = await prepareScenes(page);
  const settings = { ...defaultTextImageSettings(), items: [entry("Alter Text")] };
  const original = await addWidget(page, "text_image", "Zeile", settings);
  await placeWidget(page, other.key, original.id, DEFAULT_WIDGET_PLACE);
  await showWidget(page, other.key, original.id, true);
  await page.reload();
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");

  await addButton(page).click();
  const copyButton = page.getByRole("button", { name: `${original.name} als Kopie hinzufügen` });
  await expect(copyButton).toBeVisible();
  await capture(page, "szenenkopie-als-desktop-1519x739");
  await page.setViewportSize({ width: 390, height: 844 });
  await copyButton.scrollIntoViewIfNeeded();
  await capture(page, "szenenkopie-als-mobil-390x844");
  await page.setViewportSize({ width: 1519, height: 739 });
  await copyButton.click();

  const clone = await waitWidgetNamed(page, `${original.name} (Kopie)`);
  await expect(rowOf(page, clone)).toHaveAttribute("aria-current", "true");
  await saveScene(page);
  const saved = await widgetsOf(page);
  expect(saved.find(({ id }) => id === original.id)?.places.map(({ overlay }) => overlay)).toEqual([other.key]);
  expect(saved.find(({ id }) => id === clone.id)?.places).toEqual([{ overlay: current.key, place: DEFAULT_WIDGET_PLACE }]);
  expect(saved.find(({ id }) => id === clone.id)?.settings).toEqual(settings);
  const overlay = await openOverlay(context, current);
  await expect(overlay.locator(`#widgets [data-widget-id="${String(clone.id)}"]`)).toContainText("Alter Text");
});

test("Hier als Kopie übernimmt den Entwurf und lässt das Original nebenan unverändert", async ({ page, context }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const { current, other } = await prepareScenes(page);
  const settings = { ...defaultTextImageSettings(), items: [entry("Alter Text")] };
  const original = await addWidget(page, "text_image", "Banner", settings);
  for (const key of [current.key, other.key]) {
    await placeWidget(page, key, original.id, { x: 10, y: 20, sw: 30 });
    await showWidget(page, key, original.id, true);
  }
  await page.reload();
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
  await rowOf(page, original).click();
  const hereCopy = contentOf(page).getByRole("button", { name: "Hier als Kopie" });
  await expect(hereCopy).toBeVisible();
  await capture(page, "szenenkopie-hier-desktop-1519x739");
  await page.setViewportSize({ width: 390, height: 844 });
  await hereCopy.scrollIntoViewIfNeeded();
  await capture(page, "szenenkopie-hier-mobil-390x844");
  await page.setViewportSize({ width: 1519, height: 739 });

  const currentOverlay = await openOverlay(context, current);
  const otherOverlay = await openOverlay(context, other);
  const shown = (overlay: Page, id: number) => overlay.locator(`#widgets [data-widget-id="${String(id)}"]`);
  await expect(shown(currentOverlay, original.id)).toContainText("Alter Text");
  await expect(shown(otherOverlay, original.id)).toContainText("Alter Text");
  await contentOf(page).getByRole("textbox", { name: "Text", exact: true }).fill("Neuer Text");
  await hereCopy.click();

  const clone = await waitWidgetNamed(page, `${original.name} (Kopie)`);
  await expect(rowOf(page, clone)).toHaveAttribute("aria-current", "true");
  await expect(contentOf(page).getByRole("textbox", { name: "Text", exact: true })).toHaveValue("Neuer Text");
  await saveScene(page);

  const saved = await widgetsOf(page);
  expect(saved.find(({ id }) => id === original.id)?.settings).toEqual(settings);
  expect(saved.find(({ id }) => id === original.id)?.places.map(({ overlay }) => overlay)).toEqual([other.key]);
  expect(saved.find(({ id }) => id === clone.id)?.settings).toMatchObject({ items: [entry("Neuer Text")] });
  expect(saved.find(({ id }) => id === clone.id)?.places.map(({ overlay }) => overlay)).toEqual([current.key]);
  await expect(shown(currentOverlay, clone.id)).toContainText("Neuer Text");
  await expect(shown(otherOverlay, original.id)).toContainText("Alter Text");
});

test("Hier als Kopie und Verwerfen: Das Original bleibt hier und die Kopie unter Widgets", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const { current, other } = await prepareScenes(page);
  const settings = { ...defaultTextImageSettings(), items: [entry("Alter Text")] };
  const original = await addWidget(page, "text_image", "Tastatur Banner", settings);
  for (const key of [current.key, other.key]) {
    await placeWidget(page, key, original.id, { x: 10, y: 20, sw: 30 });
    await showWidget(page, key, original.id, true);
  }
  await page.reload();
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");

  const originalRow = rowOf(page, original);
  await focusByTab(page, originalRow);
  await page.keyboard.press("Enter");
  await expect(originalRow).toHaveAttribute("aria-current", "true");
  const hereCopy = contentOf(page).getByRole("button", { name: "Hier als Kopie" });
  await focusByTab(page, hereCopy);
  await page.keyboard.press("Enter");

  const clone = await waitWidgetNamed(page, `${original.name} (Kopie)`);
  await expect(rowOf(page, clone)).toHaveAttribute("aria-current", "true");
  const discard = page.locator("[data-page-discard]");
  await focusByTab(page, discard);
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-page-save]")).toBeHidden();
  await expect(page.locator("[data-toast]")).toContainText(`„${clone.name}“ bleibt unter „Widgets“.`);

  const saved = await widgetsOf(page);
  expect(saved.find(({ id }) => id === original.id)?.places.map(({ overlay }) => overlay)).toEqual([current.key, other.key]);
  expect(saved.find(({ id }) => id === original.id)?.settings).toEqual(settings);
  expect(saved.find(({ id }) => id === clone.id)?.places).toEqual([]);
  expect(saved.find(({ id }) => id === clone.id)?.settings).toEqual(settings);
});

test("Fremde Seiten bleiben beim Kopieren leer und zeigen nur ihren Host", async ({ page, context }) => {
  const { current, other } = await prepareScenes(page);
  const address = "https://szenenkopie.example/private/path?hidden=word";
  let loadedAddress: string | null = null;
  await context.route(/^https:\/\/szenenkopie\.example\//u, async (route) => {
    loadedAddress = route.request().url();
    await route.fulfill({ contentType: "text/html", body: "<!doctype html><p>Szenenkopie-Seite</p>" });
  });
  const original = await addWidget(page, "web_page", "Fremde Seite", defaultWebPageSettings(), { address });
  await placeWidget(page, other.key, original.id, DEFAULT_WIDGET_PLACE);
  await page.reload();
  await openScene(page);
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
  await addButton(page).click();
  await page.getByRole("button", { name: `${original.name} als Kopie hinzufügen` }).click();
  const clone = await waitWidgetNamed(page, `${original.name} (Kopie)`);
  await rowOf(page, clone).click();
  const addressInput = contentOf(page).getByRole("textbox", { name: "Neue Adresse" });
  await expect(addressInput).toHaveValue("");
  await expect(contentOf(page)).toContainText("szenenkopie.example");
  await expect(page.locator("body")).not.toContainText(address);
  expect((await widgetsOf(page)).find(({ id }) => id === clone.id)?.address_host).toBe("szenenkopie.example");
  await saveScene(page);
  const overlay = await openOverlay(context, current);
  await expect(overlay.locator(`#widgets [data-widget-id="${String(clone.id)}"] iframe`).contentFrame().getByText("Szenenkopie-Seite"))
    .toBeVisible();
  expect(loadedAddress).toBe(address);
});
