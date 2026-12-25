import { openView } from "./navigation";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { rangeMedia, recordWebm } from "./recorded-video";
import { settingsPath, type E2ESession } from "./session";

interface CompositionApiAlert {
  id: number;
  record_id: string;
  revision: number;
  name: string;
  doc: Record<string, unknown>;
}
interface CompositionApiRule { id: number; record_id: string; revision: number }
interface CompositionApiState { alerts: CompositionApiAlert[]; rules: CompositionApiRule[] }

const compositionStateByPage = new WeakMap<Page, CompositionApiState>();

async function captureCompositionState(page: Page): Promise<void> {
  const state = await page.evaluate(async () => {
    const [alertsResponse, rulesResponse] = await Promise.all([
      fetch("/api/c/4567/alerts"), fetch("/api/c/4567/rules")
    ]);
    if (!alertsResponse.ok || !rulesResponse.ok) throw new Error("Could not capture composition test state.");
    const [alerts, rules] = await Promise.all([alertsResponse.json(), rulesResponse.json()]) as [
      { alerts: CompositionApiAlert[] }, { rules: CompositionApiRule[] }
    ];
    return { alerts: alerts.alerts, rules: rules.rules };
  });
  compositionStateByPage.set(page, state);
}

async function restoreCompositionState(page: Page): Promise<void> {
  const baseline = compositionStateByPage.get(page);
  if (!baseline || page.isClosed() || !new URL(page.url()).pathname.startsWith("/settings/")) return;
  compositionStateByPage.delete(page);
  await page.evaluate(async (state) => {
    const checked = async (response: Response): Promise<void> => {
      if (!response.ok) throw new Error(`Could not restore composition test state: ${response.status} ${await response.text()}`);
    };
    const [alertsResponse, rulesResponse] = await Promise.all([
      fetch("/api/c/4567/alerts"), fetch("/api/c/4567/rules")
    ]);
    await checked(alertsResponse);
    await checked(rulesResponse);
    const [alerts, rules] = await Promise.all([alertsResponse.json(), rulesResponse.json()]) as [
      { alerts: CompositionApiAlert[] }, { rules: CompositionApiRule[] }
    ];
    const originalRules = new Set(state.rules.map((rule) => rule.id));
    for (const rule of rules.rules) {
      if (originalRules.has(rule.id)) continue;
      await checked(await fetch(`/api/c/4567/rules/${String(rule.id)}`, {
        method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: rule.revision, expected_record_id: rule.record_id })
      }));
    }
    for (const alert of alerts.alerts) {
      const original = state.alerts.find((item) => item.id === alert.id);
      if (original) {
        if (alert.name === original.name && JSON.stringify(alert.doc) === JSON.stringify(original.doc)) continue;
        await checked(await fetch(`/api/c/4567/alerts/${String(alert.id)}`, {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: original.name, doc: original.doc, expected_revision: alert.revision,
            expected_record_id: alert.record_id })
        }));
      } else {
        let response!: Response;
        for (let attempt = 0; attempt < 30; attempt++) {
          response = await fetch(`/api/c/4567/alerts/${String(alert.id)}`, {
            method: "DELETE", headers: { "content-type": "application/json" },
            body: JSON.stringify({ expected_revision: alert.revision, expected_record_id: alert.record_id })
          });
          if (response.status !== 409 || (await response.clone().json() as { error?: string }).error !== "in_use") break;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        await checked(response);
      }
    }
  }, baseline);
}

function uniqueName(prefix: string): string {
  return `${prefix} ${Date.now().toString(36)} ${Math.random().toString(36).slice(2, 7)}`;
}

async function ensureLayerMenu(page: Page): Promise<void> {
  const details = page.locator(".layer-add-menu details");
  if (!(await details.evaluate((element) => (element as HTMLDetailsElement).open))) {
    await details.locator("summary").click();
  }
}

async function addLayer(page: Page, type: string): Promise<void> {
  await ensureLayerMenu(page);
  await page.locator(`[data-add-layer="${type}"]`).click();
}

async function selectLayerMenuOption(page: Page, selector: string, value: string): Promise<void> {
  await ensureLayerMenu(page);
  await page.locator(selector).selectOption(value);
}

async function insertPreset(page: Page, value: string): Promise<void> {
  await selectLayerMenuOption(page, "[data-editor-preset]", value);
  await page.locator("[data-preset-insert]").click();
}

async function importStarter(page: Page, value: string): Promise<void> {
  await selectLayerMenuOption(page, "[data-starter-composition]", value);
  await page.locator("[data-starter-import]").click();
}

async function createAlert(page: Page): Promise<void> {
  if (await page.locator("body").getAttribute("data-editor-open") === "true") {
    await page.locator("[data-alert-back]").click();
  }
  await page.locator("[data-alert-create]").click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
}

async function openPanelTab(page: Page, name: "Ebene" | "Alert"): Promise<void> {
  const tab = page.getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

test.beforeEach(async ({ page }) => {
  const response = await page.context().request.post("/__test/session", { headers: { origin: `http://localhost:${process.env.E2E_PORT ?? 22175}` } });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  expect(cookie).toBeTruthy();
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
    url: `https://localhost:${process.env.E2E_PORT ?? 22175}`, secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  const data = JSON.parse(body) as E2ESession;
  await page.goto(settingsPath(data));
  await captureCompositionState(page);
  await openView(page, "alerts");
  await expect(page.locator("[data-alert-list] .alert-tile").first()).toBeVisible();
  await page.locator("[data-alert-open]").first().click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
});

test.afterEach(async ({ page }) => restoreCompositionState(page));

const uploadedMediaByPage = new WeakMap<Page, number[]>();

/** Uploads tiny fixture files through the API and returns their ids by name (newest first, like the list). */
async function uploadListFixtures(page: Page): Promise<Record<string, number>> {
  const names = await page.evaluate(async () => {
    const send = async (name: string, type: string, bytes: number[], duration?: number): Promise<void> => {
      const response = await fetch("/api/c/4567/media", {
        method: "POST", body: new Uint8Array(bytes),
        headers: { "content-type": type, "x-aw-name": name, ...(duration === undefined ? {} : { "x-aw-duration-ms": String(duration) }) }
      });
      if (!response.ok) throw new Error(`Upload ${name} failed: ${response.status}`);
    };
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    await send("e2e-logo.png", "image/png", png);
    await send("e2e-konfetti.gif", "image/gif", [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0]);
    await send("e2e-jubel.webm", "video/webm", [0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0], 12_000);
    const list = await (await fetch("/api/c/4567/media")).json() as { media: Array<{ id: number; name: string }> };
    return list.media.filter((item) => item.name.startsWith("e2e-")).map((item) => [item.name, item.id] as const);
  });
  const ids = Object.fromEntries(names);
  uploadedMediaByPage.set(page, Object.values(ids));
  return ids;
}

test.afterEach(async ({ page }) => {
  const ids = uploadedMediaByPage.get(page);
  if (!ids || page.isClosed() || !new URL(page.url()).pathname.startsWith("/settings/")) return;
  uploadedMediaByPage.delete(page);
  await page.evaluate(async (list) => {
    for (const id of list) {
      for (let attempt = 0; attempt < 30; attempt++) {
        const response = await fetch(`/api/c/4567/media/${String(id)}`, {
          method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({})
        });
        if (response.ok || response.status !== 409) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      // Im Papierkorb zählte es weiter zur Grenze von 100 Medien.
      const { media } = await (await fetch("/api/c/4567/media/trash")).json() as
        { media: Array<{ id: number; trashed_at: number }> };
      const trashed = media.find((item) => item.id === id);
      if (trashed) await fetch(`/api/c/4567/media/${String(id)}/purge`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ trashed_at: trashed.trashed_at })
      });
    }
  }, ids);
});

async function reopenEditor(page: Page): Promise<void> {
  await page.reload();
  await openView(page, "alerts");
  await expect(page.locator("[data-alert-list] .alert-tile").first()).toBeVisible();
}

const rulesSnapshot = (page: Page) => page.evaluate(async () =>
  JSON.stringify((await (await fetch("/api/c/4567/rules")).json() as { rules: unknown }).rules));

test("tick a list, save, reload: the choice stays and no rule changes", async ({ page }) => {
  const ids = await uploadListFixtures(page);
  await reopenEditor(page);
  const rulesBefore = await rulesSnapshot(page);
  const name = uniqueName("Medienliste");
  await createAlert(page);
  await page.locator("[data-alert-name]").fill(name);
  await addLayer(page, "video");
  const checklist = page.locator("[data-properties] [data-media-checklist]");
  await expect(checklist).toBeVisible();
  await expect(checklist.locator("[data-media-count]")).toHaveText("1 gewählt");

  const gif = checklist.locator(`[data-media-option="${String(ids["e2e-konfetti.gif"])}"]`);
  await gif.focus();
  await page.keyboard.press("Space");
  await expect(gif).toBeChecked();
  await expect(checklist.locator("[data-media-count]")).toHaveText("2 gewählt");
  await checklist.locator(`[data-media-option="${String(ids["e2e-logo.png"])}"]`).check();
  await expect(checklist.locator("[data-media-count]")).toHaveText("3 gewählt");
  await expect(page.locator('[data-properties] [data-property="duration.still_s"]')).toHaveValue("6");

  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");

  await reopenEditor(page);
  await page.locator("[data-alert-list] .alert-tile").filter({ hasText: name }).locator("[data-alert-open]").click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  await page.locator('[data-layer-list] [data-layer-action="select"]').first().click();
  const reloaded = page.locator("[data-properties] [data-media-checklist]");
  await expect(reloaded.locator("[data-media-count]")).toHaveText("3 gewählt");
  for (const id of Object.values(ids)) await expect(reloaded.locator(`[data-media-option="${String(id)}"]`)).toBeChecked();
  expect(await rulesSnapshot(page)).toBe(rulesBefore);
});

test("the canvas hint for a video layer fits its line at 1440 px", async ({ page }) => {
  await uploadListFixtures(page);
  await reopenEditor(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await createAlert(page);
  await addLayer(page, "video");
  const hint = page.locator(".canvas-hint");
  await expect(hint).toContainText("Ecken halten das Verhältnis");
  const sizes = await hint.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return { available: element.clientWidth, needed: Math.ceil(range.getBoundingClientRect().width), scroll: element.scrollWidth };
  });
  test.info().annotations.push({ type: "hint-width", description: JSON.stringify(sizes) });
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.available);
});

test("the checklist fits a 360 px wide window without horizontal scrolling", async ({ page }) => {
  const ids = await uploadListFixtures(page);
  await reopenEditor(page);
  await createAlert(page);
  await addLayer(page, "video");
  const checklist = page.locator("[data-properties] [data-media-checklist]");
  await checklist.locator(`[data-media-option="${String(ids["e2e-konfetti.gif"])}"]`).check();
  await page.setViewportSize({ width: 360, height: 740 });
  await checklist.scrollIntoViewIfNeeded();
  await expect(checklist.locator("[data-media-count]")).toHaveText("2 gewählt");
  // Das Feld ist am Telefon so hoch wie der sichtbare Editorbereich (höher läge die Liste teils außerhalb des Bilds).
  const heights = await page.evaluate(() => [document.querySelector(".editor-properties")!.getBoundingClientRect().height,
    document.querySelector(".editor-layout")!.getBoundingClientRect().height]);
  expect(Math.abs(heights[0]! - Math.max(200, heights[1]!))).toBeLessThan(1);
  const overflow = await page.evaluate(() => {
    const box = document.querySelector<HTMLElement>("[data-media-checklist]")!;
    const scroller = document.querySelector<HTMLElement>("[data-properties]")!;
    return { page: document.documentElement.scrollWidth - window.innerWidth, checklist: box.scrollWidth - box.clientWidth,
      properties: scroller.scrollWidth - scroller.clientWidth };
  });
  expect(overflow).toEqual({ page: 0, checklist: 0, properties: 0 });
  const bounds = await checklist.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(360);
});

test("short phones can scroll to composition properties while the save bar stays available", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 });
  const layout = page.locator(".editor-layout");
  const properties = page.locator(".editor-properties [data-property]").first();
  const savebar = page.locator(".savebar");
  await expect(properties).toBeVisible();
  // Am Telefon erscheint der Speicherblock erst mit einer Änderung.
  await page.locator("[data-alert-name]").fill("Ungespeicherter Entwurf");
  await expect(savebar).toBeVisible();

  const scrollState = await layout.evaluate((element) => {
    const node = element as HTMLElement;
    node.scrollTop = node.scrollHeight;
    const row = node.querySelector<HTMLElement>(".editor-properties")!.getBoundingClientRect();
    const bounds = node.getBoundingClientRect();
    return { scrollTop: node.scrollTop, rowTop: row.top, rowBottom: row.bottom, top: bounds.top, bottom: bounds.bottom };
  });
  expect(scrollState.scrollTop).toBeGreaterThan(0);
  // A layer without a checklist keeps the compact row: it fits into the scrolled window as a whole.
  expect(scrollState.rowTop).toBeGreaterThanOrEqual(scrollState.top);
  expect(scrollState.rowBottom).toBeLessThanOrEqual(scrollState.bottom);

  const saveBounds = await savebar.boundingBox();
  expect(saveBounds).not.toBeNull();
  expect(saveBounds!.y + saveBounds!.height).toBeLessThanOrEqual(600);
});

test("composition editor supports placement, snapping, timeline, history, save, and revision conflicts", async ({ page }) => {
  await createAlert(page);
  await page.locator("[data-alert-name]").fill(`E2E Layout ${Date.now().toString(36)}`);
  await addLayer(page, "text");

  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  await property("x").fill("10"); await property("x").press("Tab");
  await property("y").fill("10"); await property("y").press("Tab");
  const stage = page.locator("[data-canvas-stage]");
  const layer = page.locator('[data-canvas] [data-layer-id="layer_1"]');
  const stageBox = await stage.boundingBox();
  const layerBox = await layer.boundingBox();
  expect(stageBox).not.toBeNull(); expect(layerBox).not.toBeNull();
  await page.evaluate(() => window.scrollBy(0, -140));
  const visibleLayerBox = await layer.boundingBox();
  const visibleStageBox = await stage.boundingBox();
  const start = { x: visibleLayerBox!.x + visibleLayerBox!.width / 2, y: visibleLayerBox!.y + visibleLayerBox!.height / 2 };
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(start.x + stageBox!.width * 0.2, start.y + stageBox!.height * 0.2, { steps: 6 });
  await page.mouse.up();
  await expect(property("x")).toHaveValue("30");
  await expect(property("y")).toHaveValue("30");
  await expect(page.locator("[data-guides] .snap-guide")).toHaveCount(0);

  const oldWidth = Number(await property("w").inputValue());
  const resizeHandle = page.locator('[data-canvas] [data-layer-id="layer_1"] [data-resize="se"]');
  const handleBox = await resizeHandle.boundingBox();
  const handleStart = { x: handleBox!.x + handleBox!.width / 2, y: handleBox!.y + handleBox!.height / 2 };
  await page.mouse.move(handleStart.x, handleStart.y); await page.mouse.down();
  await page.mouse.move(visibleStageBox!.x + visibleStageBox!.width * 0.82,
    visibleStageBox!.y + visibleStageBox!.height * 0.78, { steps: 6 });
  await page.mouse.up();
  expect(Number(await property("w").inputValue())).toBeGreaterThan(oldWidth);
  const resizedX = await property("x").inputValue();
  const resizedY = await property("y").inputValue();
  const resizedWidth = await property("w").inputValue();
  const resizedHeight = await property("h").inputValue();
  await page.locator("[data-editor-undo]").click();
  await expect(property("w")).toHaveValue(String(oldWidth));
  await page.locator("[data-editor-redo]").click();
  await expect(property("x")).toHaveValue(resizedX);
  await expect(property("y")).toHaveValue(resizedY);
  await expect(property("w")).toHaveValue(resizedWidth);
  await expect(property("h")).toHaveValue(resizedHeight);

  await addLayer(page, "text");
  await expect(page.locator("[data-layer-list] .layer-row")).toHaveCount(2);
  await page.locator('[data-layer-action="down"]').click();
  await expect(page.locator("[data-layer-list] .layer-row").last()).toHaveAttribute("data-layer-id", "layer_2");
  await page.locator('[data-motion="enter"] input[value="fade"]').check();
  await property("enter.duration_ms").fill("400");
  await property("enter.duration_ms").press("Tab");

  const track = page.locator('[data-timeline-track="layer_2"]');
  const enter = page.locator('[data-timeline-layer="layer_2"][data-timeline-field="enter"][data-timeline-mode="delay"]');
  await track.evaluate((element) => element.scrollIntoView({ block: "center" }));
  const trackBox = await track.boundingBox();
  const enterBox = await enter.boundingBox();
  const timelineStart = { x: enterBox!.x + enterBox!.width / 2, y: enterBox!.y + enterBox!.height / 2 };
  await page.mouse.move(timelineStart.x, timelineStart.y); await page.mouse.down();
  await page.mouse.move(trackBox!.x + trackBox!.width * 0.35, trackBox!.y + trackBox!.height / 2, { steps: 5 });
  await page.mouse.up();
  const movedDelay = Number(await property("enter.delay_ms").inputValue());
  expect(movedDelay).toBeGreaterThan(0);

  await page.locator("[data-editor-undo]").click();
  await expect(property("enter.delay_ms")).toHaveValue("0");
  await page.locator("[data-editor-redo]").click();
  await expect(property("enter.delay_ms")).toHaveValue(String(movedDelay));

  await page.locator('[data-preview-state="neutral"]').click();
  await page.locator("[data-editor-play]").click();
  await expect(page.locator("[data-canvas] .aw-layer")).toHaveCount(2);
  await page.locator("[data-editor-play]").click();

  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");
  const editedName = `E2E Saved ${Date.now().toString(36)}`;
  await page.locator("[data-alert-name]").fill(editedName);

  let conflictOnce = true;
  let conflictAttempts = 0;
  await page.route("**/api/c/4567/alerts/*", async (route) => {
    if (route.request().method() === "PUT" && conflictOnce) {
      conflictAttempts += 1;
      conflictOnce = false;
      await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "revision_conflict", revision: 3 }) });
    } else await route.continue();
  });
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-conflict]")).toBeVisible();
  expect(conflictAttempts).toBe(1);
  await expect(page.locator("[data-toast]")).toBeHidden();
  await page.locator("[data-editor-conflict]").getByRole("button", { name: "Neu laden und vergleichen" }).click();
  await expect(page.locator("[data-editor-conflict]")).toBeHidden();

  await page.locator("[data-alert-name]").fill(editedName);
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");
});

test("first visible preview is measured after layout and authenticated default media loads", async ({ page }) => {
  await openView(page, "alerts");
  await expect(page.locator("[data-canvas-stage]")).toBeVisible();
  await expect.poll(() => page.locator("[data-canvas] .aw-layer").count()).toBeGreaterThan(0);
  const measurements = await page.evaluate(async () => {
    const stage = document.querySelector<HTMLElement>("[data-canvas-stage]")!;
    const text = [...document.querySelectorAll<HTMLElement>("[data-canvas] .aw-layer")]
      .find((layer) => Number.parseFloat(layer.style.fontSize) > 0);
    const channelId = location.pathname.split("/").at(-1);
    const response = await fetch(`/api/c/${channelId}/media`);
    const media = await response.json() as { media: Array<{ name: string; url: string }> };
    const defaults = await Promise.all(media.media.filter((item) => item.name.startsWith("Standard"))
      .map(async (item) => ({ name: item.name, status: (await fetch(item.url)).status })));
    return { height: stage.getBoundingClientRect().height, fontSize: Number.parseFloat(text?.style.fontSize ?? "0"), defaults };
  });
  expect(measurements.height).toBeGreaterThan(0);
  expect(measurements.fontSize).toBeGreaterThan(0);
  expect(Math.abs(measurements.fontSize - measurements.height * 0.037)).toBeLessThan(2);
  expect(measurements.defaults.length).toBeGreaterThan(0);
  expect(measurements.defaults.every((item) => item.status === 200)).toBe(true);
});

test("avatar and circle resize handles preserve their canvas-pixel aspect ratio", async ({ page }) => {
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  for (const type of ["avatar", "shape"] as const) {
    await addLayer(page, type);
    if (type === "shape") await property("shape").selectOption("circle");
    const layerId = await page.locator("[data-layer-list] .layer-row.is-selected").getAttribute("data-layer-id");
    expect(layerId).not.toBeNull();
    const layer = page.locator(`[data-canvas] [data-layer-id="${layerId}"]`);
    const handle = layer.locator('[data-resize="e"]');
    const handleBox = await handle.boundingBox();
    expect(handleBox).not.toBeNull();
    const start = { x: handleBox!.x + handleBox!.width / 2, y: handleBox!.y + handleBox!.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 56, start.y, { steps: 4 });
    await page.mouse.up();
    const width = Number(await property("w").inputValue());
    const height = Number(await property("h").inputValue());
    expect(width / height, `${type} geometry on a 16:9 canvas`).toBeCloseTo(1080 / 1920, 2);
  }
});

test("multi-step history, property focus, local validation, arrow movement, and locked layers work", async ({ page }) => {
  await createAlert(page);
  await page.locator("[data-alert-name]").fill(uniqueName("History regression"));
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  for (const type of ["text", "shape", "avatar"]) await addLayer(page, type);
  const count = () => page.locator("[data-layer-list] .layer-row").count();
  await expect.poll(count).toBe(3);
  await page.locator("[data-editor-undo]").click();
  await expect.poll(count).toBe(2);
  await page.locator("[data-editor-undo]").click();
  await expect.poll(count).toBe(1);
  await page.locator("[data-editor-redo]").click();
  await expect.poll(count).toBe(2);
  await page.locator("[data-editor-redo]").click();
  await expect.poll(count).toBe(3);

  await page.evaluate(() => {
    const handle = document.querySelector<HTMLElement>('[data-layer-list] [data-layer-drag-handle="layer_1"]')!;
    const target = document.querySelector<HTMLElement>('[data-layer-list] [data-layer-id="layer_3"]')!;
    const transfer = new DataTransfer();
    handle.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await expect(page.locator("[data-layer-list] .layer-row").first()).toHaveAttribute("data-layer-id", "layer_1");

  await property("x").fill("20");
  await property("x").press("Enter");
  await expect(property("x")).toHaveValue("20");
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.property)).toBe("x");
  await property("x").fill("151");
  await property("x").press("Tab");
  await expect(property("x")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("[data-toast]")).toContainText("X muss zwischen");

  await openPanelTab(page, "Alert");
  const properties = page.locator("[data-properties]");
  await properties.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const scrollBefore = await properties.evaluate((element) => element.scrollTop);
  await property("duration.still_s").fill("8");
  await property("duration.still_s").press("Enter");
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.property))
    .toBe("duration.still_s");
  await expect.poll(() => properties.evaluate((element) => element.scrollTop)).toBeGreaterThanOrEqual(scrollBefore);

  // Duplizieren und Löschen stehen im Kopf des Reiters „Ebene“.
  await openPanelTab(page, "Ebene");
  await page.locator("[data-layer-action=remove]").click();
  await page.locator("[data-layer-action=remove]").click();
  const layerSelect = page.locator('[data-layer-list] [data-layer-action="select"]').last();
  await layerSelect.click();
  const before = Number(await property("x").inputValue());
  await layerSelect.press("ArrowRight");
  await expect(property("x")).toHaveValue(String(before + 0.5));
  await page.locator('[data-layer-list] [data-layer-action="lock"]').last().click();
  const lockedX = Number(await property("x").inputValue());
  const lockedLayer = page.locator("[data-canvas] .is-locked").last();
  const lockedBox = await lockedLayer.boundingBox();
  expect(lockedBox).not.toBeNull();
  await page.mouse.move(lockedBox!.x + lockedBox!.width / 2, lockedBox!.y + lockedBox!.height / 2);
  await page.mouse.down(); await page.mouse.move(lockedBox!.x + lockedBox!.width, lockedBox!.y + lockedBox!.height, { steps: 3 }); await page.mouse.up();
  await expect(property("x")).toHaveValue(String(lockedX));
});

test("duplicate main text is rejected before save and editor-only visibility or lock is not dirty", async ({ page }) => {
  await createAlert(page);
  await page.locator("[data-alert-name]").fill(uniqueName("Main text validation"));
  await addLayer(page, "text");
  await page.locator('[data-properties] [data-property="role-main"]').check();
  await addLayer(page, "text");
  await page.locator('[data-properties] [data-property="role-main"]').check();
  let creates = 0;
  await page.route("**/api/c/4567/alerts", async (route) => {
    if (route.request().method() === "POST") creates += 1;
    await route.continue();
  });
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("Nur eine Textebene darf als Haupttext markiert sein.");
  expect(creates).toBe(0);

  await page.locator('[data-properties] [data-property="role-main"]').uncheck();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");
  await page.locator('[data-layer-list] [data-layer-action="visibility"]').first().click();
  await page.locator('[data-layer-list] [data-layer-action="lock"]').first().click();
  await expect(page.locator("[data-page-save]")).toBeDisabled();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");
});

test("canvas zoom, exit window, and the example voice follow the resolved timing", async ({ page }) => {
  await createAlert(page);
  await addLayer(page, "text");
  await openPanelTab(page, "Alert");
  const sound = page.locator('[data-properties] [data-property="sound_media_id"]');
  await sound.selectOption("2");
  await page.locator('[data-properties] [data-property="tts.enabled"]').check();
  await openPanelTab(page, "Ebene");
  await page.locator('[data-motion="exit"] input[value="fade"]').check();
  await page.locator('[data-properties] [data-property="exit.duration_ms"]').fill("250");
  await page.locator('[data-properties] [data-property="exit.duration_ms"]').press("Tab");
  const tts = page.locator("[data-timeline] .timeline-tts");
  // Ohne sprechbaren Text gibt es keine Beispielstimme.
  await expect(tts).toHaveCount(0);
  await page.locator('[data-properties] [data-property="role-main"]').check();
  // 0,6 s Sound, 5 s Beispielstimme und 2 s Nachlauf: zusammen 7,6 s.
  await expect(tts).toHaveAttribute("aria-label", "Beispielstimme von 0,6 s bis 5,6 s");
  await expect(page.locator("[data-timeline-readout]")).toHaveText(/· sichtbar 7,6 s$/u);
  await expect(tts).toHaveAttribute("style", /left:\s*7\.89\d*%;\s*width:\s*65\.78\d*%/u);
  const exit = page.locator('[data-timeline-field="exit"][data-timeline-mode="delay"]');
  await expect(exit).toHaveAttribute("style", /left:\s*(?!0(?:\.0+)?%)/u);
  await page.locator("[data-canvas-zoom]").selectOption("75");
  await expect(page.locator("[data-canvas-zoom]")).toHaveValue("75");
  await expect(tts).toHaveAttribute("style", /left:\s*7\.89/u);
});

test("snapping exposes exact guides, Alt bypasses them, and far drags clamp geometry", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1200 });
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  await createAlert(page);
  await addLayer(page, "text");
  await property("y").fill("10"); await property("y").press("Enter");
  const stage = page.locator("[data-canvas-stage]");
  const stageBox = (await stage.boundingBox())!;
  const handle = page.locator('[data-canvas] [data-layer-id="layer_1"] [data-resize="e"]');
  const dragEdge = async (alt: boolean) => {
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    if (alt) await page.keyboard.down("Alt");
    await page.mouse.move(x + stageBox.width * 0.005, y, { steps: 4 });
    if (!alt) {
      const guide = page.locator("[data-guides] .snap-guide-x");
      await expect(guide).toHaveCount(1);
      await expect(guide).toHaveAttribute("style", /left:\s*50%/u);
    } else {
      // Erst loslassen, wenn der Editor alle Zwischenschritte verarbeitet hat: Der Alt-Zug endet ohne Raster
      // genau bei 40,5. Ohne diese Wartezeit zählt die Geometrie des letzten bereits verarbeiteten Moves.
      await expect(property("w")).toHaveValue("40.5");
      await expect(page.locator("[data-guides] .snap-guide")).toHaveCount(0);
    }
    await page.mouse.up();
    if (alt) await page.keyboard.up("Alt");
  };
  await dragEdge(false);
  await expect(property("x")).toHaveValue("10");
  await expect(property("w")).toHaveValue("40");
  await dragEdge(true);
  await expect(property("x")).toHaveValue("10");
  expect(Number(await property("w").inputValue())).toBeCloseTo(40.5, 1);

  const layer = page.locator('[data-canvas] [data-layer-id="layer_1"]');
  await layer.scrollIntoViewIfNeeded();
  const box = (await layer.boundingBox())!;
  const dragStart = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(dragStart.x, dragStart.y); await page.mouse.down();
  await page.mouse.move(dragStart.x + stageBox.width * 1.4, dragStart.y, { steps: 5 }); await page.mouse.up();
  await expect(property("x")).toHaveValue("150");
});

test("edits made while an alert save is pending remain dirty in the editor", async ({ page }) => {
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  await createAlert(page);
  await page.locator("[data-alert-name]").fill(uniqueName("Pending save"));
  await addLayer(page, "text");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");

  const releaseRequests: Array<() => void> = [];
  await page.route("**/api/c/4567/alerts/*", async (route) => {
    if (route.request().method() === "PUT") {
      await new Promise<void>((resolve) => { releaseRequests.push(resolve); });
    }
    await route.continue();
  });
  try {
    await page.locator("[data-alert-name]").fill(uniqueName("Submitted name"));
    await page.locator("[data-page-save]").click();
    await expect(page.locator("[data-toast]")).toContainText("Speichere");
    await expect.poll(() => releaseRequests.length).toBeGreaterThan(0);
    await property("text").fill("Edited during request");
    for (const release of releaseRequests.splice(0)) release();
    await expect(page.locator("[data-toast]")).toContainText("Weitere Änderungen sind noch ungespeichert.");
    await expect(property("text")).toHaveValue("Edited during request");
    await expect(page.locator("[data-page-save]")).toBeEnabled();
  } finally {
    for (const release of releaseRequests.splice(0)) release();
    await page.unroute("**/api/c/4567/alerts/*");
  }
});

test("editor preview and live overlay render the saved composition with matching rectangles", async ({ page }) => {
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  await createAlert(page);
  await page.locator("[data-alert-name]").fill(uniqueName("Renderer parity"));
  await addLayer(page, "shape");
  await addLayer(page, "text");
  await property("text").fill("Parity marker");
  await page.locator("[data-preview-type]").selectOption("alertwerk.test");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");
  await page.locator("[data-alert-back]").click();
  await openView(page, "rules");
  const alertId = Number(await page.locator("[data-alert-list] [data-alert-id]").first().getAttribute("data-alert-id"));
  const ruleName = uniqueName("Renderer parity rule");
  const setup = await page.evaluate(async ({ targetAlertId, ruleName }) => {
    const ruleResponse = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.test", name: ruleName, enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: targetAlertId }] }],
        expected_revision: 0 })
    });
    const rule = await ruleResponse.json() as { id: number; error?: string };
    const linksResponse = await fetch("/api/c/4567/links");
    const links = await linksResponse.json() as { links?: { overlay?: string }; error?: string };
    return { rule, overlay: links.links?.overlay ?? null, ruleStatus: ruleResponse.status };
  }, { targetAlertId: alertId, ruleName });
  expect(setup.ruleStatus).toBe(201);
  expect(setup.rule.id).toBeGreaterThan(0);
  expect(setup.overlay).toBeTruthy();

  const overlay = await page.context().newPage();
  await overlay.goto(setup.overlay!);
  await page.waitForTimeout(200);
  const testEvent = await page.evaluate(async ({ ruleId }) => {
    const response = await fetch("/api/c/4567/test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "alertwerk.test", force_rule_id: ruleId, run_fx: false })
    });
    return { status: response.status, body: await response.json() as { accepted?: boolean; error?: string } };
  }, { ruleId: setup.rule.id });
  expect(testEvent.status).toBe(202);
  await expect(overlay.locator("#canvas [data-layer-id]")).toHaveCount(2);
  await expect(overlay.locator("#canvas")).toContainText("Parity marker");

  const editorRects = await page.locator("[data-canvas]").evaluate((canvas) =>
    [...canvas.querySelectorAll<HTMLElement>(".aw-layer")].map((layer) => ({
      id: layer.dataset.layerId, left: layer.style.left, top: layer.style.top,
      width: layer.style.width, height: layer.style.height
    })));
  const overlayRects = await overlay.locator("#canvas").evaluate((canvas) =>
    [...canvas.querySelectorAll<HTMLElement>(".aw-layer")].map((layer) => ({
      id: layer.dataset.layerId, left: layer.style.left, top: layer.style.top,
      width: layer.style.width, height: layer.style.height
    })));
  expect(overlayRects).toEqual(editorRects);
  await overlay.close();
});

test("Testen spielt im Overlay den geöffneten Alert ohne passende Regel", async ({ page }) => {
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  const marker = uniqueName("Test-Marker");
  await createAlert(page);
  await expect(page.locator("[data-editor-test-send]")).toBeDisabled();
  await page.locator("[data-alert-name]").fill(uniqueName("Test ohne Regel"));
  await addLayer(page, "text");
  await property("text").fill(marker);
  await page.locator("[data-preview-type]").selectOption("alertwerk.test");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");
  await expect(page.locator("[data-editor-test-send]")).toBeEnabled();
  const overlayUrl = await page.evaluate(async () => {
    const links = await (await fetch("/api/c/4567/links")).json() as { links?: { overlay?: string } };
    return links.links?.overlay ?? null;
  });
  expect(overlayUrl).toBeTruthy();
  const overlay = await page.context().newPage();
  await overlay.goto(overlayUrl!);
  await page.waitForTimeout(200);
  await expect(overlay.locator("#canvas")).not.toContainText(marker);
  await page.locator("[data-editor-test-send]").click();
  await expect(page.locator("[data-toast]")).toContainText("Test gesendet.");
  await expect(overlay.locator("#canvas")).toContainText(marker);
  await overlay.close();
});

test("unsaved new alerts are protected when changing alerts or leaving the editor", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    if (dialogs.length % 2 === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  await createAlert(page);
  await page.locator("[data-alert-name]").fill("Unsaved draft");
  await addLayer(page, "text");
  await page.locator("[data-alert-back]").click();
  await expect(page.locator("[data-alert-name]")).toHaveValue("Unsaved draft");
  await page.locator("[data-alert-back]").click();
  await expect(page.locator("[data-alert-overview]")).toBeVisible();
  await page.locator("[data-alert-open]").first().click();
  await page.locator("[data-alert-name]").fill("Unsaved edit");
  await openView(page, "rules");
  await expect(page.locator("[data-panel=alerts]")).toBeVisible();
  await openView(page, "rules");
  await expect(page.locator("[data-panel=rules]")).toBeVisible();
  expect(dialogs).toHaveLength(4);
  expect(dialogs.slice(0, 2).every((message) => message.toLowerCase().includes("ungespeicherte änderungen"))).toBe(true);
  expect(dialogs.slice(2).every((message) => message.toLowerCase().includes("ungespeichert"))).toBe(true);
});

test("shape layers, avatar rings, Baukasten presets, and starter compositions work in the editor", async ({ page }) => {
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);

  await addLayer(page, "shape");
  await expect(page.locator("[data-layer-list] .layer-row.is-selected .layer-type-icon")).toHaveAttribute("title", "Form");
  const shapeRow = page.locator("[data-layer-list] .layer-row.is-selected");
  const shapeId = await shapeRow.getAttribute("data-layer-id");
  await property("shape").selectOption("rounded");
  await property("radius_pct").fill("18");
  await property("shape").selectOption("pill");
  await property("fill.mode").selectOption("gradient");
  await property("fill.gradient.from").fill("#17181bcc");
  await property("fill.gradient.to").fill("#e9a23b");
  await property("fill.gradient.angle").fill("135");
  await property("border.enabled").check();
  await property("border.width_pct").fill("0.5");
  await property("glow.enabled").check();
  await property("glow.blur_pct").fill("2");
  await expect(page.locator(`[data-canvas] [data-layer-id="${shapeId}"]`)).toHaveCSS("border-radius", "9999px");
  await expect(page.locator(`[data-canvas] [data-layer-id="${shapeId}"]`)).toHaveCSS("border-style", "solid");
  await expect(page.locator(`[data-canvas] [data-layer-id="${shapeId}"]`)).toHaveCSS("box-shadow", /rgba?\(233, 162, 59/i);
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");

  await addLayer(page, "avatar");
  await property("ring.enabled").check();
  const avatarId = await page.locator("[data-layer-list] .layer-row.is-selected").getAttribute("data-layer-id");
  await expect(page.locator(`[data-canvas] [data-layer-id="${avatarId}"]`)).toHaveCSS("border-style", "solid");
  await expect(property("ring.width_pct")).toHaveValue("0.6");

  await insertPreset(page, "text_title");
  await expect(page.locator("[data-layer-list] .layer-row.is-selected .layer-select")).toHaveText("Titel");
  await expect(page.locator("[data-layer-list] .layer-row.is-selected .layer-type-icon")).toHaveAttribute("title", "Text");
  await insertPreset(page, "text_name");
  await expect(page.locator("[data-layer-list] .layer-row.is-selected .layer-select")).toHaveText("Name");
  await expect(page.locator("[data-layer-list] .layer-row.is-selected .layer-type-icon")).toHaveAttribute("title", "Text");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");
  await insertPreset(page, "slide_up");
  await expect(page.locator('[data-motion="enter"] input:checked')).toHaveValue("slide");
  await expect(property("enter.from")).toHaveValue("bottom");
  await insertPreset(page, "shape_accent");
  await expect(page.locator("[data-layer-list] .layer-row.is-selected .layer-type-icon")).toHaveAttribute("title", "Form");
  await insertPreset(page, "avatar_light");
  await expect(page.locator("[data-layer-list] .layer-row.is-selected .layer-type-icon")).toHaveAttribute("title", "Avatar");
  await insertPreset(page, "speech_pulse");
  await expect(page.locator("[data-layer-list] .layer-row.is-selected .layer-type-icon")).toHaveAttribute("title", "Sprechanzeige");

  await importStarter(page, "raid");
  await expect(page.locator("[data-preview-type]")).toHaveValue("channel.raid");
  const raidLayerTypes = await page.locator("[data-layer-list] .layer-type-icon").evaluateAll((icons) =>
    icons.map((icon) => icon.getAttribute("title")));
  expect(raidLayerTypes).toEqual(expect.arrayContaining(["Form", "Avatar", "Text", "Sprechanzeige"]));
  expect(raidLayerTypes).not.toContain("Bild");
  expect(raidLayerTypes).not.toContain("Video");
  await page.locator('[data-preview-state="neutral"]').click();
  await expect(page.locator('[data-canvas] [data-layer-id="avatar"]')).toHaveCount(0);
  await expect(page.locator('[data-canvas] [data-layer-id="panel"]')).toBeVisible();

  await importStarter(page, "sub");
  await expect(page.locator("[data-preview-type]")).toHaveValue("channel.subscribe");
  await page.locator('[data-layer-list] [data-layer-id="title"] .layer-select').click();
  await expect(property("text")).toHaveValue("NEUER SUB");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");
});

test("Shiny and Aurora presets save, reload, seek, and render in the live overlay", async ({ page }) => {
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  const effectLayout = () => page.locator("[data-fx-controls]").evaluate((controls) => {
    const scroll = controls.closest<HTMLElement>("[data-properties]")!;
    const parameters = controls.querySelector<HTMLElement>("[data-fx-parameters]")!;
    const direction = controls.querySelector<HTMLElement>('[data-property="fx.direction"]')?.closest("label");
    const followingContent = controls.nextElementSibling as HTMLElement | null;
    const scrollRect = scroll.getBoundingClientRect();
    const controlsRect = controls.getBoundingClientRect();
    const directionRect = direction?.getBoundingClientRect();
    const followingRect = followingContent?.getBoundingClientRect();
    return {
      controlsHeight: controlsRect.height,
      parametersHeight: parameters.getBoundingClientRect().height,
      controlsInsideScroll: controlsRect.top >= scrollRect.top - 1 && controlsRect.bottom <= scrollRect.bottom + 1,
      directionInsideControls: Boolean(directionRect && directionRect.top >= controlsRect.top - 1 && directionRect.bottom <= controlsRect.bottom + 1),
      directionInsideScroll: Boolean(directionRect && directionRect.top >= scrollRect.top - 1 && directionRect.bottom <= scrollRect.bottom + 1),
      followingContentVisible: Boolean(followingRect && followingRect.height > 0),
      directionBeforeNextContent: Boolean(directionRect && followingRect && directionRect.bottom <= followingRect.top)
    };
  });
  const revealEffectControls = () => page.locator("[data-fx-controls]").evaluate((controls) => {
    const scroll = controls.closest<HTMLElement>("[data-properties]")!;
    scroll.scrollTop += controls.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  });
  const parameterFullyVisible = (name: string) => property(name).evaluate((element) => {
    const field = element.closest<HTMLElement>("label")!;
    const scroll = element.closest<HTMLElement>("[data-properties]")!;
    const fieldRect = field.getBoundingClientRect();
    const scrollRect = scroll.getBoundingClientRect();
    return fieldRect.top >= scrollRect.top - 1 && fieldRect.bottom <= scrollRect.bottom + 1;
  });
  const revealParameterField = (name: string) => property(name).evaluate((element) => {
    const scroll = element.closest<HTMLElement>("[data-properties]")!;
    const field = element.closest<HTMLElement>("label")!;
    scroll.scrollTop += field.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  });
  const name = uniqueName("Effekt-Alert");
  await createAlert(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator("[data-alert-name]").fill(name);

  await addLayer(page, "shape");
  const panelId = await page.locator("[data-layer-list] .layer-row.is-selected").getAttribute("data-layer-id");
  await insertPreset(page, "polarlicht");
  await expect(property("fx.type")).toHaveValue("aurora");
  await property("x").fill("55"); await property("x").press("Tab");
  await property("y").fill("45"); await property("y").press("Tab");
  await property("w").fill("35"); await property("w").press("Tab");
  await property("h").fill("30"); await property("h").press("Tab");
  await property("fx.direction").scrollIntoViewIfNeeded();
  const auroraLayout = await effectLayout();
  expect(auroraLayout.controlsInsideScroll).toBe(true);
  expect(auroraLayout.directionInsideControls).toBe(true);
  expect(auroraLayout.directionInsideScroll).toBe(true);
  expect(auroraLayout.followingContentVisible).toBe(true);
  expect(auroraLayout.directionBeforeNextContent).toBe(true);

  await insertPreset(page, "text_title");
  const titleId = await page.locator("[data-layer-list] .layer-row.is-selected").getAttribute("data-layer-id");
  await property("text").fill("Titelglanz");
  await property("stroke.enabled").check();
  await expect(property("shadow.enabled")).toBeChecked();
  await insertPreset(page, "titelglanz");
  await expect(property("fx.type")).toHaveValue("shiny");
  const shinyLayers = await page.locator(`[data-canvas] [data-layer-id="${titleId}"]`).evaluate((layer) => {
    const nativeText = layer.querySelector(":scope > span") as HTMLElement;
    const highlight = layer.querySelector('[data-fx-type="shiny"] span') as HTMLElement;
    const nativeStyle = getComputedStyle(nativeText);
    const highlightStyle = getComputedStyle(highlight);
    return {
      nativeText: nativeText.textContent,
      highlightText: highlight.textContent,
      nativeColor: nativeStyle.color,
      nativeFill: nativeStyle.webkitTextFillColor,
      nativeBackground: nativeStyle.backgroundImage,
      nativeStroke: nativeStyle.webkitTextStroke,
      nativeShadow: nativeStyle.textShadow,
      highlightStroke: highlightStyle.webkitTextStroke,
      highlightShadow: highlightStyle.textShadow,
      ariaHidden: highlight.parentElement?.getAttribute("aria-hidden")
    };
  });
  expect(shinyLayers.nativeText).toBe("Titelglanz");
  expect(shinyLayers.highlightText).toBe(shinyLayers.nativeText);
  expect(shinyLayers.nativeColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(shinyLayers.nativeFill).not.toBe("rgba(0, 0, 0, 0)");
  expect(shinyLayers.nativeBackground).toBe("none");
  expect(shinyLayers.nativeStroke).toMatch(/px/);
  expect(shinyLayers.nativeShadow).not.toBe("none");
  expect(shinyLayers.highlightStroke).toMatch(/^0px rgb\(/);
  expect(shinyLayers.highlightShadow).toBe("none");
  expect(shinyLayers.ariaHidden).toBe("true");
  await page.locator("[data-fx-controls]").scrollIntoViewIfNeeded();
  const shinyLayout = await effectLayout();
  expect(shinyLayout.directionInsideControls).toBe(true);
  expect(shinyLayout.directionInsideScroll).toBe(true);
  expect(shinyLayout.controlsInsideScroll).toBe(true);
  expect(shinyLayout.followingContentVisible).toBe(true);
  expect(shinyLayout.directionBeforeNextContent).toBe(true);
  expect(shinyLayout.controlsHeight).toBe(auroraLayout.controlsHeight);
  expect(shinyLayout.parametersHeight).toBe(auroraLayout.parametersHeight);
  await property("fx.type").selectOption("none");
  const noEffectLayout = await effectLayout();
  expect(noEffectLayout.controlsInsideScroll).toBe(true);
  expect(noEffectLayout.controlsHeight).toBe(shinyLayout.controlsHeight);
  expect(noEffectLayout.parametersHeight).toBe(shinyLayout.parametersHeight);
  await property("fx.type").selectOption("shiny");
  await expect(property("fx.type")).toHaveValue("shiny");
  await property("fx.period_ms").fill("2000");
  await property("fx.period_ms").press("Tab");
  await page.locator("[data-editor-undo]").click();
  await expect(property("fx.period_ms")).toHaveValue("1800");
  await page.locator("[data-editor-redo]").click();
  await expect(property("fx.period_ms")).toHaveValue("2000");
  await property("state-neutral").uncheck();

  const inspectorViewports = [{ width: 1440, height: 900 }, { width: 360, height: 740 }];
  const output = resolve(".gstack/tmp/shots");
  if (process.env.CAPTURE_SETTINGS_SHOTS) await mkdir(output, { recursive: true });
  for (const viewport of inspectorViewports) {
    await page.setViewportSize(viewport);
    if (viewport.width === 360) await page.locator("[data-fx-controls]").scrollIntoViewIfNeeded();
    else await revealEffectControls();
    await expect(property("fx.type")).toBeVisible();
    if (viewport.width === 360) {
      const mobileShinyLayout = await effectLayout();
      await property("fx.type").selectOption("none");
      const mobileEmptyLayout = await effectLayout();
      expect(mobileEmptyLayout.controlsHeight).toBe(mobileShinyLayout.controlsHeight);
      expect(mobileEmptyLayout.parametersHeight).toBe(mobileShinyLayout.parametersHeight);
      await property("fx.type").selectOption("shiny");
      await property("fx.period_ms").fill("2000");
      await property("fx.period_ms").press("Tab");
      await expect(property("fx.period_ms")).toHaveValue("2000");
      for (const field of ["fx.color", "fx.period_ms", "fx.direction"]) {
        await revealParameterField(field);
        expect(await parameterFullyVisible(field)).toBe(true);
      }
    }
    const layout = await effectLayout();
    if (viewport.width === 1440) expect(layout.controlsInsideScroll).toBe(true);
    expect(layout.directionInsideControls).toBe(true);
    expect(layout.directionInsideScroll).toBe(true);
    expect(layout.followingContentVisible).toBe(true);
    expect(layout.directionBeforeNextContent).toBe(true);
    expect(layout.controlsHeight).toBe(shinyLayout.controlsHeight);
    expect(layout.parametersHeight).toBe(shinyLayout.parametersHeight);
    if (process.env.CAPTURE_SETTINGS_SHOTS) {
      await page.screenshot({ path: resolve(output, `inspector-effects-${viewport.width}x${viewport.height}.png`) });
    }
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await addLayer(page, "text");
  const splitId = await page.locator("[data-layer-list] .layer-row.is-selected").getAttribute("data-layer-id");
  await property("text").fill("Unicode 👋 é");
  await insertPreset(page, "buchstabenfolge");
  await expect(property("fx.type")).toHaveValue("split");
  await property("fx.duration_ms").fill("1200");
  await property("fx.duration_ms").press("Tab");
  await expect(property("fx.duration_ms")).toHaveValue("1200");
  const splitLayout = await effectLayout();
  expect(splitLayout.controlsHeight).toBe(shinyLayout.controlsHeight);
  expect(splitLayout.parametersHeight).toBe(shinyLayout.parametersHeight);

  await addLayer(page, "shape");
  const particleId = await page.locator("[data-layer-list] .layer-row.is-selected").getAttribute("data-layer-id");
  await insertPreset(page, "sternenstaub");
  await expect(property("fx.type")).toHaveValue("particles");
  await expect(property("fx.count")).toHaveValue("12");
  const particleLayout = await effectLayout();
  expect(particleLayout.controlsHeight).toBe(shinyLayout.controlsHeight);
  expect(particleLayout.parametersHeight).toBe(shinyLayout.parametersHeight);
  await property("x").fill("55"); await property("x").press("Tab");
  await property("y").fill("10"); await property("y").press("Tab");
  await property("w").fill("35"); await property("w").press("Tab");
  await property("h").fill("25"); await property("h").press("Tab");

  await page.locator('[data-preview-state="normal"]').click();
  const playhead = page.locator("[data-timeline-playhead]");
  await playhead.focus();
  await page.keyboard.press("Home");
  for (let step = 0; step < 18; step += 1) await page.keyboard.press("ArrowRight");
  await expect(playhead).toHaveAttribute("aria-valuenow", "900");
  const shinyFrame = await page.locator(`[data-canvas] [data-layer-id="${titleId}"] [data-fx-type="shiny"] span`).evaluate((element) =>
    (element as HTMLElement).style.backgroundPosition);
  const auroraFrame = await page.locator(`[data-canvas] [data-layer-id="${panelId}"] [data-fx-sheet]`).evaluate((element) =>
    (element as HTMLElement).style.transform);
  expect(shinyFrame).toBe("77.5% 50%");
  expect(auroraFrame).toBe("translateX(-42.5%)");
  await playhead.focus();
  await page.keyboard.press("Home");
  for (let step = 0; step < 8; step += 1) await page.keyboard.press("ArrowRight");
  await expect(playhead).toHaveAttribute("aria-valuenow", "400");
  const splitAt400 = await page.locator(`[data-canvas] [data-layer-id="${splitId}"] [data-fx-type="split"]`).evaluate((effect) =>
    [...effect.querySelectorAll<HTMLElement>("[data-fx-glyph]")].map((glyph) =>
      [glyph.textContent, glyph.style.opacity, glyph.style.transform]));
  for (let step = 0; step < 10; step += 1) await page.keyboard.press("ArrowRight");
  for (let step = 0; step < 10; step += 1) await page.keyboard.press("ArrowLeft");
  await expect(playhead).toHaveAttribute("aria-valuenow", "400");
  const splitAfterBackwardSeek = await page.locator(`[data-canvas] [data-layer-id="${splitId}"] [data-fx-type="split"]`).evaluate((effect) =>
    [...effect.querySelectorAll<HTMLElement>("[data-fx-glyph]")].map((glyph) =>
      [glyph.textContent, glyph.style.opacity, glyph.style.transform]));
  expect(splitAfterBackwardSeek).toEqual(splitAt400);
  for (let step = 0; step < 10; step += 1) await page.keyboard.press("ArrowRight");
  await expect(playhead).toHaveAttribute("aria-valuenow", "900");
  if (process.env.CAPTURE_SETTINGS_SHOTS) {
    await page.locator("[data-canvas-stage]").screenshot({ path: resolve(".gstack/tmp/shots/editor-fx-mid-sweep-fixed-time.png") });
  }

  await page.locator('[data-preview-state="neutral"]').click();
  await expect(page.locator(`[data-canvas] [data-layer-id="${titleId}"]`)).toHaveCount(0);
  await expect(page.locator(`[data-canvas] [data-layer-id="${panelId}"] [data-fx-type="aurora"]`)).toBeVisible();
  await page.locator('[data-preview-state="normal"]').click();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");

  const saved = await page.evaluate(async (alertName) => {
    const response = await fetch("/api/c/4567/alerts");
    if (!response.ok) throw new Error("Could not reload the saved effect alert.");
    const body = await response.json() as { alerts: CompositionApiAlert[] };
    return body.alerts.find((alert) => alert.name === alertName) ?? null;
  }, name);
  expect(saved?.doc.layers).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: panelId, fx: expect.objectContaining({ type: "aurora", period_ms: 6000 }) }),
    expect.objectContaining({ id: titleId, text: "Titelglanz", fx: expect.objectContaining({ type: "shiny", period_ms: 2000 }) }),
    expect.objectContaining({ id: splitId, text: "Unicode 👋 é", fx: expect.objectContaining({ type: "split", duration_ms: 1200 }) }),
    expect.objectContaining({ id: particleId, fx: expect.objectContaining({ type: "particles", count: 12 }) })
  ]));

  await page.locator("[data-alert-back]").click();
  const effectTile = page.locator("[data-alert-list] .alert-tile").filter({ hasText: name });
  const tileShiny = effectTile.locator("[data-fx-type=shiny]");
  const tileSplit = effectTile.locator("[data-fx-type=split]");
  const tileParticles = effectTile.locator("[data-fx-type=particles]");
  await expect(tileShiny).toBeVisible();
  await expect(tileSplit).toBeVisible();
  await expect(tileParticles.locator("canvas")).toBeVisible();
  await expect(tileShiny).toHaveAttribute("data-fx-phase", "0.45");
  await page.waitForTimeout(100);
  await expect(tileShiny).toHaveAttribute("data-fx-phase", "0.45");
  if (process.env.CAPTURE_SETTINGS_SHOTS) {
    const output = resolve(".gstack/tmp/shots");
    await mkdir(output, { recursive: true });
    await page.screenshot({ path: resolve(output, "alerts-overview-effect-tile-1440x900.png") });
  }
  await effectTile.locator("[data-alert-open]").click();
  await page.locator(`[data-layer-list] [data-layer-id="${titleId}"] .layer-select`).click();
  await expect(property("fx.type")).toHaveValue("shiny");
  await expect(page.locator(`[data-canvas] [data-layer-id="${titleId}"] [data-fx-type="shiny"]`)).toBeVisible();
  await page.locator(`[data-layer-list] [data-layer-id="${splitId}"] .layer-select`).click();
  await expect(property("fx.type")).toHaveValue("split");
  await expect(page.locator(`[data-canvas] [data-layer-id="${splitId}"] [data-fx-type="split"]`)).toBeVisible();
  const completionPlayhead = page.locator("[data-timeline-playhead]");
  await completionPlayhead.focus();
  await page.keyboard.press("Home");
  for (let step = 0; step < 26; step += 1) await page.keyboard.press("ArrowRight");
  await expect(completionPlayhead).toHaveAttribute("aria-valuenow", "1300");
  const completedSplit = page.locator(`[data-canvas] [data-layer-id="${splitId}"]`);
  await expect(completedSplit.locator("[data-fx-type='split']")).toHaveCount(0);
  await expect(completedSplit.locator(":scope > span")).toHaveText("Unicode 👋 é");
  await page.locator(`[data-layer-list] [data-layer-id="${particleId}"] .layer-select`).click();
  await expect(property("fx.type")).toHaveValue("particles");
  await expect(page.locator(`[data-canvas] [data-layer-id="${particleId}"] [data-fx-type="particles"] canvas`)).toBeVisible();

  await page.locator("[data-alert-back]").click();
  await openView(page, "rules");
  const alertId = saved?.id;
  expect(alertId).toBeGreaterThan(0);
  const setup = await page.evaluate(async ({ targetAlertId, ruleName }) => {
    const ruleResponse = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.test", name: ruleName, enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: targetAlertId }] }],
        expected_revision: 0 })
    });
    const rule = await ruleResponse.json() as { id: number; error?: string };
    const linksResponse = await fetch("/api/c/4567/links");
    const links = await linksResponse.json() as { links?: { overlay?: string } };
    return { status: ruleResponse.status, rule, overlay: links.links?.overlay ?? null };
  }, { targetAlertId: alertId, ruleName: uniqueName("FX overlay rule") });
  expect(setup.status).toBe(201);
  expect(setup.overlay).toBeTruthy();

  const overlay = await page.context().newPage();
  const overlayErrors: string[] = [];
  overlay.on("console", (message) => { if (message.type() === "error") overlayErrors.push(message.text()); });
  overlay.on("pageerror", (error) => overlayErrors.push(error.message));
  await overlay.goto(setup.overlay!);
  await page.evaluate(async ({ ruleId }) => {
    const response = await fetch("/api/c/4567/test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "alertwerk.test", force_rule_id: ruleId, run_fx: false })
    });
    if (response.status !== 202) throw new Error(`Effect test event returned ${response.status}.`);
  }, { ruleId: setup.rule.id });
  await expect(overlay.locator(`#canvas [data-layer-id="${titleId}"] [data-fx-type="shiny"]`)).toBeVisible();
  await expect(overlay.locator(`#canvas [data-layer-id="${panelId}"] [data-fx-type="aurora"]`)).toBeVisible();
  await expect(overlay.locator(`#canvas [data-layer-id="${splitId}"] [data-fx-type="split"]`)).toBeVisible();
  await expect(overlay.locator(`#canvas [data-layer-id="${particleId}"] [data-fx-type="particles"] canvas`)).toBeVisible();
  await expect.poll(() => overlay.locator("[data-fx-type=shiny]").getAttribute("data-fx-phase")).not.toBeNull();
  await expect.poll(() => overlay.locator(`#canvas [data-layer-id="${particleId}"] [data-fx-type="particles"]`)
    .getAttribute("data-fx-phase")).not.toBeNull();
  expect(overlayErrors).toEqual([]);

  const reducedOverlay = await page.context().newPage();
  await reducedOverlay.emulateMedia({ reducedMotion: "reduce" });
  await reducedOverlay.goto(setup.overlay!);
  await page.evaluate(async ({ ruleId }) => {
    await fetch("/api/c/4567/test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "alertwerk.test", force_rule_id: ruleId, run_fx: false })
    });
  }, { ruleId: setup.rule.id });
  await expect(reducedOverlay.locator(`#canvas [data-layer-id="${titleId}"] span`)).toHaveText("Titelglanz", { timeout: 20_000 });
  await expect(reducedOverlay.locator(`#canvas [data-layer-id="${splitId}"] span`)).toHaveText("Unicode 👋 é");
  await expect(reducedOverlay.locator("[data-fx-type]")).toHaveCount(0);
  await overlay.close();
  await reducedOverlay.close();
});

test("changing a rectangular shape to rounded adds its default radius before saving", async ({ page }) => {
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  await insertPreset(page, "shape_edge");
  await expect(property("shape")).toHaveValue("rect");
  await property("shape").selectOption("rounded");
  await expect(property("radius_pct")).toHaveValue("8");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");
});

test("the link to Medien keeps a new unsaved alert; the uploaded file shows up without reloading", async ({ page }) => {
  const name = uniqueName("Umweg");
  await createAlert(page);
  await page.locator("[data-alert-name]").fill(name);
  await addLayer(page, "image");
  await expect(page.locator("[data-properties] [data-media-checklist]")).toBeVisible();
  page.on("dialog", (dialog) => { void dialog.dismiss(); });
  await page.locator("[data-media-open]").click();
  await expect(page.locator("[data-panel=media]")).toBeVisible();
  await page.locator("[data-media-upload]").setInputFiles({
    name: "e2e-umweg.png", mimeType: "image/png", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  });
  await expect(page.locator("[data-media-status]")).toHaveText("Medium hochgeladen.");
  const uploaded = await page.evaluate(async () => (await (await fetch("/api/c/4567/media")).json() as
    { media: Array<{ id: number; name: string }> }).media.filter((item) => item.name === "e2e-umweg.png").map((item) => item.id));
  uploadedMediaByPage.set(page, uploaded);
  expect(uploaded).toHaveLength(1);

  await openView(page, "alerts");
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  await expect(page.locator("[data-alert-name]")).toHaveValue(name);
  await expect(page.locator("[data-layer-list] .layer-row")).toHaveCount(1);
  const checklist = page.locator("[data-properties] [data-media-checklist]");
  const fresh = checklist.locator(`[data-media-option="${String(uploaded[0])}"]`);
  await expect(fresh).toBeVisible();
  await fresh.check();
  await expect(checklist.locator("[data-media-count]")).toHaveText("2 gewählt");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");
});

test("the draft survives the way from Medien over other sections back to Alerts", async ({ page }) => {
  const name = uniqueName("Umweg lang");
  await createAlert(page);
  await page.locator("[data-alert-name]").fill(name);
  await addLayer(page, "image");
  page.on("dialog", (dialog) => { void dialog.dismiss(); });
  await page.locator("[data-media-open]").click();
  await expect(page.locator("[data-panel=media]")).toBeVisible();
  await openView(page, "rules");
  await openView(page, "alerts");
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  await expect(page.locator("[data-alert-name]")).toHaveValue(name);

  await page.locator("[data-media-open]").click();
  await expect(page.locator("[data-panel=media]")).toBeVisible();
  for (const view of ["counters", "lists", "scene", "alerts"] as const) await openView(page, view);
  await expect(page.locator('[data-section="alerts"]')).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  await expect(page.locator("[data-alert-name]")).toHaveValue(name);
  await expect(page.locator("[data-layer-list] .layer-row")).toHaveCount(1);
});

for (const size of [{ width: 360, height: 740 }, { width: 768, height: 1024 }]) {
  test(`"+ Ebene" can be hit at ${String(size.width)} x ${String(size.height)} with a checklist layer selected`, async ({ page }) => {
    await uploadListFixtures(page);
    await reopenEditor(page);
    await page.setViewportSize(size);
    await createAlert(page);
    await addLayer(page, "video");
    await expect(page.locator("[data-properties] [data-media-checklist]")).toBeVisible();
    const target = page.locator(".layer-add-menu summary");
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    const hit = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return element?.closest("summary") !== null && element?.closest(".layer-add-menu") !== null;
    }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    expect(hit).toBe(true);
  });
}

test("other sections still close the editor", async ({ page }) => {
  await createAlert(page);
  await addLayer(page, "image");
  page.on("dialog", (dialog) => { void dialog.accept(); });
  await openView(page, "rules");
  await openView(page, "alerts");
  await expect(page.locator("[data-editor-workspace]")).toBeHidden();
});

test("at 360 x 740 a list entry is visible and can be ticked by clicking", async ({ page }) => {
  const ids = await uploadListFixtures(page);
  await reopenEditor(page);
  await createAlert(page);
  await addLayer(page, "video");
  await page.setViewportSize({ width: 360, height: 740 });
  await page.evaluate(() => {
    const layout = document.querySelector<HTMLElement>(".editor-layout")!;
    layout.scrollTop = layout.scrollHeight;
    const properties = document.querySelector<HTMLElement>("[data-properties]")!;
    const list = document.querySelector<HTMLElement>("[data-media-list]")!;
    properties.scrollTop += list.getBoundingClientRect().top - properties.getBoundingClientRect().top - 40;
  });
  const gif = page.locator(`[data-media-option="${String(ids["e2e-konfetti.gif"])}"]`);
  const box = await gif.boundingBox();
  const savebar = await page.locator(".savebar").boundingBox();
  const timeline = await page.locator("[data-timeline]").boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThan(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(savebar!.y);
  if (timeline) expect(box!.y + box!.height <= timeline.y || box!.y >= timeline.y + timeline.height).toBe(true);
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("label")?.textContent ?? "",
    { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 });
  expect(hit).toContain("e2e-konfetti.gif");
  await gif.click();
  await expect(gif).toBeChecked();
  const overflow = await page.evaluate(() => ({ page: document.documentElement.scrollWidth - window.innerWidth,
    list: document.querySelector<HTMLElement>("[data-media-list]")!.scrollWidth - document.querySelector<HTMLElement>("[data-media-list]")!.clientWidth }));
  expect(overflow).toEqual({ page: 0, list: 0 });
});

for (const width of [360, 1280]) {
  test(`the test hint is fully visible at ${String(width)} px after a change`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 360 ? 740 : 800 });
    const hint = page.locator("[data-editor-test-hint]");
    await expect(hint).toHaveCount(0);
    await page.locator("[data-alert-name]").fill(uniqueName("Hinweis"));
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText("Gespielt wird die gespeicherte Fassung");
    const box = (await hint.boundingBox())!;
    // Der Hinweis hat einen festen Platz: breit unten in den Eigenschaften, schmal neben „Testen“.
    const parent = (await page.locator("[data-editor-notes]").boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(parent.x);
    expect(box.x + box.width).toBeLessThanOrEqual(parent.x + parent.width);
    expect(box.y).toBeGreaterThanOrEqual(parent.y);
    expect(box.y + box.height).toBeLessThanOrEqual(parent.y + parent.height);
    expect(box.height).toBeLessThanOrEqual(40);
    const clipped = await hint.evaluate((element) => element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight);
    expect(clipped).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
    const buttons = await page.locator("[data-editor-test-send]").boundingBox();
    expect(buttons).not.toBeNull();
  });
}

test("Vorschau wartet auf den Sprung", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const recorded = await recordWebm(page);
  const uploaded = await page.evaluate(async ({ base64, durationMs }) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const upload = await fetch("/api/c/4567/media", { method: "POST", body: bytes,
      headers: { "content-type": "video/webm", "x-aw-name": "e2e-sprung.webm", "x-aw-duration-ms": String(durationMs) } });
    if (!upload.ok) throw new Error(`Upload failed: ${upload.status}`);
    const media = await upload.json() as { id: number; url: string };
    const trim = await fetch(`/api/c/4567/media/${String(media.id)}`, { method: "PATCH",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ trim_start_ms: 400, trim_end_ms: 1_400 }) });
    if (!trim.ok) throw new Error(`Trim failed: ${trim.status}`);
    return media;
  }, { base64: recorded.body.toString("base64"), durationMs: recorded.durationMs });
  uploadedMediaByPage.set(page, [uploaded.id]);
  // Der Sprung an den Start (0,4 s) braucht Daten hinter dem ersten Viertel; sie kommen erst, wenn der Test es sagt.
  let release!: () => void;
  const released = new Promise<void>((done) => { release = done; });
  await page.route((url) => url.pathname === uploaded.url, rangeMedia(recorded.body, {
    firstBytes: Math.floor(recorded.body.length / 4), later: () => released
  }));

  await reopenEditor(page);
  await createAlert(page);
  const name = uniqueName("Sprung");
  await page.locator("[data-alert-name]").fill(name);
  await addLayer(page, "video");
  await expect(page.locator("[data-timeline-readout]")).toContainText("sichtbar 1,0 s");
  const canvasVideo = page.locator("[data-canvas] video");
  await expect(canvasVideo).toHaveAttribute("data-trim-start-ms", "400");

  // Abtasten je Bild: Uhr der Vorschau, Sichtbarkeit und Zeit des Videos.
  await page.evaluate(() => {
    const samples: Array<{ at: number; clock: number; visible: boolean; time: number }> = [];
    (window as unknown as { previewSamples: typeof samples }).previewSamples = samples;
    const sample = (): void => {
      const video = document.querySelector<HTMLVideoElement>("[data-canvas] video");
      const clock = Number(document.querySelector("[data-timeline-playhead]")?.getAttribute("aria-valuenow") ?? 0);
      if (video) samples.push({ at: performance.now(), clock, visible: getComputedStyle(video).visibility === "visible",
        time: video.currentTime });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const clickedAt = await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click();
    return performance.now();
  });
  // Länger als der Ausschnitt: Liefe die Uhr sofort los, wäre sie am Ende, bevor das Video an seinem Start steht.
  await page.waitForTimeout(1_200);
  release();
  await expect(page.locator("[data-editor-play]")).toHaveText("Abspielen", { timeout: 6_000 });

  const samples = await page.evaluate(() =>
    (window as unknown as { previewSamples: Array<{ at: number; clock: number; visible: boolean; time: number }> }).previewSamples);
  const afterClick = samples.filter((item) => item.at >= clickedAt);
  // Die Uhr stand, solange der Sprung lief.
  for (const item of afterClick.filter((entry) => entry.at < clickedAt + 1_000)) expect(item.clock).toBe(0);
  // Der Ausschnitt war zu sehen, bevor die Uhr das Ende erreichte, und nie ein Bild außerhalb.
  const shown = afterClick.filter((item) => item.visible);
  expect(shown.some((item) => item.clock > 0 && item.clock < 1_000 && item.time >= 0.4 - 0.07 && item.time <= 1.4 + 0.07)).toBe(true);
  for (const item of shown) {
    expect(item.time).toBeGreaterThanOrEqual(0.4 - 0.07);
    expect(item.time).toBeLessThanOrEqual(1.4 + 0.07);
  }

  // Alert-Vorschau einer Regel: zeigt das erste Bild des Ausschnitts.
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");
  const ruleId = await page.evaluate(async (alertName) => {
    const { alerts } = await (await fetch("/api/c/4567/alerts")).json() as { alerts: Array<{ id: number; name: string }> };
    const alert = alerts.find((item) => item.name === alertName);
    if (!alert) throw new Error("The saved alert is missing.");
    const response = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.cheer", name: `${alertName} Regel`, enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alert.id }] }], expected_revision: 0 })
    });
    const rule = await response.json() as { id?: number; error?: string };
    if (response.status !== 201 || rule.id === undefined) throw new Error(rule.error ?? `Could not create rule: ${response.status}`);
    return rule.id;
  }, name);
  await page.reload();
  await openView(page, "rules");
  await page.locator('[data-rule-tabs] [data-event="channel.cheer"]').click();
  const details = page.locator("[data-settings-aside] details");
  if (await details.count() && await details.first().getAttribute("open") === null) await page.locator("[data-settings-aside] summary").first().click();
  await page.locator(`#rules [data-rule-id="${String(ruleId)}"] .rule-info`).click();
  const sidebarVideo = page.locator("[data-rule-preview-mount] [data-sidebar-preview-canvas] video");
  await expect(sidebarVideo).toHaveAttribute("data-trim-start-ms", "400");
  await expect.poll(() => sidebarVideo.evaluate((video: HTMLVideoElement) => ({
    visible: getComputedStyle(video).visibility === "visible",
    inClip: video.currentTime >= 0.4 - 0.07 && video.currentTime <= 1.4 + 0.07
  })), { timeout: 4_000 }).toEqual({ visible: true, inClip: true });
});


test("Medienliste: Video zuschneiden, Vorschau und Liste folgen", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const ids = await uploadListFixtures(page);
  const recorded = await recordWebm(page);
  const uploaded = await page.evaluate(async ({ base64, durationMs }) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const upload = await fetch("/api/c/4567/media", { method: "POST", body: bytes,
      headers: { "content-type": "video/webm", "x-aw-name": "e2e-schnitt.webm", "x-aw-duration-ms": String(durationMs) } });
    if (!upload.ok) throw new Error(`Upload failed: ${upload.status}`);
    return await upload.json() as { id: number };
  }, { base64: recorded.body.toString("base64"), durationMs: recorded.durationMs });
  uploadedMediaByPage.set(page, [...Object.values(ids), uploaded.id]);

  await reopenEditor(page);
  await createAlert(page);
  await page.locator("[data-alert-name]").fill(uniqueName("Schnitt"));
  await addLayer(page, "video");
  const checklist = page.locator("[data-properties] [data-media-checklist]");
  await checklist.locator(`[data-media-option="${String(uploaded.id)}"]`).check();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");
  const canvasVideo = page.locator("[data-canvas] video");
  await expect(canvasVideo).not.toHaveAttribute("data-trim-start-ms", /./u);

  const trigger = checklist.getByRole("button", { name: "e2e-schnitt.webm zuschneiden" });
  await expect(trigger).toHaveAttribute("title", "Zuschneiden");
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Video zuschneiden" });
  const start = dialog.getByRole("spinbutton", { name: "Start bei" });
  await expect(start).toBeFocused();
  await expect(dialog).toContainText("Video: 1,5 s");
  expect(await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { inside: box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth,
      innerScroll: element.scrollHeight - element.clientHeight, page: document.documentElement.scrollWidth - innerWidth };
  }), "Dialog ganz sichtbar, ohne eigenen Scroll").toEqual({ inside: true, innerScroll: 0, page: 0 });
  // Strg+Z im Dialog bleibt dort und nimmt im Editor nichts zurück (die Leiste meldet unten weiter „gespeichert“).
  await page.keyboard.press("Control+z");
  await start.fill("0.3");
  await dialog.getByRole("spinbutton", { name: "Ende bei" }).fill("1.3");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-toast]")).toContainText("Zuschnitt gespeichert.");
  await expect(trigger).toBeFocused();

  // Liste und Vorschau folgen dem Zuschnitt, der Alert selbst bleibt unverändert.
  const row = checklist.locator("li").filter({ has: page.getByRole("button", { name: "e2e-schnitt.webm zuschneiden" }) });
  await expect(row.locator(".media-checklist-meta")).toHaveText("Video · 0:00,3–0:01,3 · zugeschnitten");
  await expect(canvasVideo).toHaveAttribute("data-trim-start-ms", "300");
  await expect(page.locator("[data-timeline-readout]")).toContainText("sichtbar 1,0 s");
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");

  // Spalten bündig: Vorschau- und Zuschnittknöpfe (oder die leere Zelle der Bilder) stehen in jeder Zeile gleich.
  const columns = await checklist.evaluate((element) => {
    const left = (selector: string) => [...element.querySelectorAll(selector)].map((node) => Math.round(node.getBoundingClientRect().left));
    const list = element.querySelector<HTMLElement>("[data-media-list]")!;
    return { preview: [...new Set(left("[data-media-preview]"))], trim: [...new Set(left("[data-media-trim], [data-media-trim-gap]"))],
      overflow: list.scrollWidth - list.clientWidth, page: document.documentElement.scrollWidth - innerWidth };
  });
  expect(columns.preview).toHaveLength(1);
  expect(columns.trim).toHaveLength(1);
  expect({ overflow: columns.overflow, page: columns.page }).toEqual({ overflow: 0, page: 0 });

  const shot = process.env.TRIM_SCREENSHOT;
  if (shot) {
    await mkdir(resolve(shot, ".."), { recursive: true });
    await page.screenshot({ path: shot });
  }
});

for (const size of [{ width: 1519, height: 739 }, { width: 390, height: 844 }]) {
  test(`the selected layer keeps its distance from the layer list head at ${String(size.width)} x ${String(size.height)}`, async ({ page }) => {
    await page.setViewportSize(size);
    await createAlert(page);
    await addLayer(page, "text");
    const row = page.locator("[data-layer-list] .layer-row.is-selected");
    await expect(row).toBeVisible();
    await row.scrollIntoViewIfNeeded();
    const rects = await page.evaluate(() => {
      const box = (element: Element | null) => {
        const rect = element!.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      };
      return {
        add: box(document.querySelector(".layer-add-menu summary")),
        head: box(document.querySelector(".layer-head")),
        row: box(document.querySelector("[data-layer-list] .layer-row.is-selected")),
        column: box(document.querySelector(".layer-column")),
        list: box(document.querySelector("[data-layer-list]"))
      };
    });
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/ebenen-${size.width}.png`, clip: { x: 0, y: 0, width: Math.min(size.width, 700), height: size.height } });
    // The selection frame must not touch the "+ Ebene" button or the head, and must not sit on the column edge.
    expect(rects.row.top - rects.add.bottom).toBeGreaterThanOrEqual(8);
    expect(rects.row.top - rects.head.bottom).toBeGreaterThanOrEqual(8);
    expect(rects.row.left - rects.column.left).toBeGreaterThanOrEqual(8);
    expect(rects.column.right - rects.row.right).toBeGreaterThanOrEqual(8);
  });
}

for (const size of [{ width: 1519, height: 739 }, { width: 390, height: 844 }]) {
  test(`the "+ Ebene" menu stays inside the layer column with one scroll area at ${String(size.width)} x ${String(size.height)}`, async ({ page }) => {
    await page.setViewportSize(size);
    await createAlert(page);
    await page.locator(".layer-add-menu summary").click();
    const popover = page.locator(".layer-menu-popover");
    await expect(popover).toBeVisible();
    await popover.locator("[data-editor-preset]").focus();
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/menue-${size.width}.png` });
    await popover.evaluate((element) => { element.scrollTop = 0; });
    const result = await page.evaluate(() => {
      const box = (element: Element) => element.getBoundingClientRect();
      const pop = document.querySelector(".layer-menu-popover")!;
      const column = document.querySelector(".layer-column")!;
      const head = document.querySelector(".layer-head")!;
      const p = box(pop), c = box(column), h = box(head);
      const first = box(pop.querySelector("h4")!);
      const select = box(pop.querySelector("[data-editor-preset]")!);
      const scrollers = [column, ...column.querySelectorAll("*")].filter((element) => {
        const style = getComputedStyle(element);
        return /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1 && element.getClientRects().length > 0
          && getComputedStyle(element).display !== "none";
      }).map((element) => element.className);
      return {
        insideColumn: p.left >= c.left && p.right <= c.right && p.top >= c.top && p.bottom <= c.bottom,
        belowHead: p.top - h.bottom, firstHeading: first.top - p.top,
        focusInside: select.left - 3 >= p.left && select.right + 3 <= p.right,
        scrollers
      };
    });
    expect(result.insideColumn).toBe(true);
    expect(result.belowHead).toBeGreaterThanOrEqual(0);
    expect(result.firstHeading).toBeGreaterThanOrEqual(0);
    expect(result.focusInside).toBe(true);
    expect(result.scrollers.filter((name) => !String(name).includes("layer-menu-popover"))).toEqual([]);
    const bottom = await popover.evaluate((element) => { element.scrollTop = element.scrollHeight; return element.getBoundingClientRect().bottom; });
    const columnBottom = (await page.locator(".layer-column").boundingBox())!;
    expect(bottom).toBeLessThanOrEqual(columnBottom.y + columnBottom.height);
    await expect(popover.getByRole("button", { name: "Importieren" })).toBeInViewport();
  });
}

for (const size of [{ width: 1519, height: 739 }, { width: 390, height: 844 }]) {
  for (const name of ["Text", "Unterkante Verlauf", "Hinweis Rahmen Twitch", "Ein sehr langer Ebenenname der niemals in die Zeile passt und abgeschnitten werden muss"]) {
    test(`layer row content stays inside the row at ${String(size.width)} x ${String(size.height)} for "${name.slice(0, 20)}"`, async ({ page }) => {
      await page.setViewportSize(size);
      await createAlert(page);
      await addLayer(page, "text");
      const row = page.locator("[data-layer-list] .layer-row.is-selected");
      await row.locator("[data-layer-action=select]").dblclick();
      await row.locator("input").fill(name);
      await row.locator("input").press("Enter");
      await expect(row.locator("[data-layer-action=select]")).toBeVisible();
      if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/zeile-${size.width}-${name.slice(0, 8).replace(/\W/g, "_")}.png`, clip: { x: 0, y: 100, width: 430, height: 140 } });
      const outside = await page.evaluate(() => {
        const rowElement = document.querySelector("[data-layer-list] .layer-row.is-selected")!;
        const list = document.querySelector("[data-layer-list]")!;
        const bounds = rowElement.getBoundingClientRect();
        const listBounds = list.getBoundingClientRect();
        const problems = [...rowElement.children].flatMap((child) => {
          const rect = child.getBoundingClientRect();
          const inset = 4;
          return rect.left >= bounds.left + inset - 0.5 && rect.right <= bounds.right - inset + 0.5
            && rect.top >= bounds.top - 0.5 && rect.bottom <= bounds.bottom + 0.5 ? [] : [`${child.className || child.tagName}: ${rect.left}-${rect.right} / ${rect.top}-${rect.bottom} vs ${bounds.left}-${bounds.right} / ${bounds.top}-${bounds.bottom}`];
        });
        if (bounds.right > listBounds.right + 0.5 || bounds.left < listBounds.left - 0.5) problems.push("row outside list");
        if (list.scrollWidth > list.clientWidth + 1) problems.push("list scrolls horizontally");
        return problems;
      });
      expect(outside).toEqual([]);
    });
  }
}

for (const size of [{ width: 1519, height: 739 }, { width: 390, height: 844 }]) {
  test(`the open "+ Ebene" menu leaves no hidden control focusable and closes with Escape and outside clicks at ${String(size.width)} x ${String(size.height)}`, async ({ page }) => {
    await page.setViewportSize(size);
    await createAlert(page);
    await addLayer(page, "text");
    const summary = page.locator(".layer-add-menu summary");
    await summary.click();
    const popover = page.locator(".layer-menu-popover");
    await expect(popover).toBeVisible();
    await summary.focus();
    const stray: string[] = [];
    for (let step = 0; step < 24; step += 1) {
      await page.keyboard.press("Tab");
      const where = await page.evaluate(() => {
        const active = document.activeElement;
        if (!active || active === document.body) return "body";
        if (active.closest(".layer-menu-popover")) return "menu";
        return active.closest(".layer-column") ? `column:${active.getAttribute("data-layer-action") ?? active.tagName}` : "outside";
      });
      if (where.startsWith("column:")) stray.push(where);
    }
    expect(stray).toEqual([]);
    await summary.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();
    await expect(summary).toBeFocused();
    await summary.click();
    await expect(popover).toBeVisible();
    await page.locator(".canvas-stage, .canvas-column").first().click({ position: { x: 5, y: 5 }, force: true });
    await expect(popover).toBeHidden();
  });
}

test("each panel tab keeps its own scroll position", async ({ page }) => {
  // Niedrig genug, dass beide Reiter scrollen: Bei 739 passt „Alert“ ganz ins Feld.
  await page.setViewportSize({ width: 1519, height: 600 });
  await createAlert(page);
  await addLayer(page, "text");
  const scroller = page.locator("[data-properties]");
  const scrollTop = () => scroller.evaluate((element) => Math.round(element.scrollTop));
  const scrollTo = (top: number) => scroller.evaluate((element, value) => { element.scrollTop = value; }, top);
  await openPanelTab(page, "Ebene");
  await scrollTo(120);
  expect(await scrollTop()).toBe(120);
  await openPanelTab(page, "Alert");
  await expect.poll(scrollTop).toBe(0);
  await scrollTo(60);
  await openPanelTab(page, "Ebene");
  await expect.poll(scrollTop).toBe(120);
  await openPanelTab(page, "Alert");
  await expect.poll(scrollTop).toBe(60);
});

test("„Ablauf“ is in view without scrolling at 1519 x 739, also with the extra field of a picture", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await createAlert(page);
  for (const type of ["text", "avatar"]) {
    await addLayer(page, type);
    await openPanelTab(page, "Ebene");
    const hidden = await page.locator("[data-properties]").evaluate((scroller) => {
      const view = scroller.getBoundingClientRect();
      return scroller.querySelector("[data-layer-order]")!.getBoundingClientRect().bottom - view.bottom;
    });
    expect(hidden, type).toBeLessThanOrEqual(0);
  }
});

/** Ein Alert mit Stimme, einem Text bis zu ihrem Ende und einem 1-s-Video danach; geöffnet im Editor. */
async function openVoiceAlert(page: Page, clip: { enter: number; exit: number }): Promise<void> {
  const recorded = await recordWebm(page);
  const name = uniqueName("Ablauf");
  const mediaId = await page.evaluate(async ({ base64, durationMs, alertName, enter, exit }) => {
    const checked = async (response: Response): Promise<Response> => {
      if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
      return response;
    };
    const json = { "content-type": "application/json" };
    const media = await (await checked(await fetch("/api/c/4567/media", { method: "POST",
      body: Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)),
      headers: { "content-type": "video/webm", "x-aw-name": "e2e-ablauf.webm", "x-aw-duration-ms": String(durationMs) } }))).json() as { id: number };
    await checked(await fetch(`/api/c/4567/media/${String(media.id)}`, { method: "PATCH", headers: json,
      body: JSON.stringify({ trim_start_ms: null, trim_end_ms: 1_000 }) }));
    const none = { type: "none", delay_ms: 0, duration_ms: 0 };
    const fade = (ms: number) => ms > 0 ? { type: "fade", delay_ms: 0, duration_ms: ms } : none;
    await checked(await fetch("/api/c/4567/alerts", { method: "POST", headers: json, body: JSON.stringify({ name: alertName, expected_revision: 0,
      doc: { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
        tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
        duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true },
        layers: [
          { id: "clip", name: "Video", type: "video", x: 10, y: 10, w: 60, h: 60, z: 0, opacity: 1, states: ["normal"],
            enter: fade(enter), exit: fade(exit), media_id: media.id, audio: false, loop: false, fit: "contain", start: "after_voice" },
          { id: "text", name: "Text", type: "text", x: 10, y: 75, w: 80, h: 20, z: 1, opacity: 1, states: ["normal"], enter: none, exit: none,
            text: "{name} ist da", role: "main", font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null,
            shadow: null, align: "center", valign: "middle", max_lines: 2, bg: null, end: "with_voice" }] } }) }));
    return media.id;
  }, { base64: recorded.body.toString("base64"), durationMs: recorded.durationMs, alertName: name, ...clip });
  uploadedMediaByPage.set(page, [mediaId]);
  await reopenEditor(page);
  await page.locator("[data-alert-list] .alert-tile").filter({ hasText: name }).locator("[data-alert-open]").click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  // 5 s Beispielstimme und danach 1 s Video.
  await expect(page.locator("[data-timeline-readout]")).toContainText("sichtbar 6,0 s");
}

const axisOf = (page: Page) => page.locator(".timeline-track-column").evaluate((element) => {
  const { left, right, width } = element.getBoundingClientRect();
  return { left, right, width };
});

/** Zieht von der Mitte des Ziels um `dx` px und liefert die Zeit, die dieser Strecke auf der Achse entspricht. */
async function dragOnAxis(page: Page, target: Locator, dx: number, visibleMs: number): Promise<number> {
  await target.evaluate((element) => element.scrollIntoView({ block: "nearest" }));
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 4 });
  await page.mouse.up();
  return Math.round(dx / (await axisOf(page)).width * visibleMs / 50) * 50;
}

test("drags enter and exit of the same short clip", async ({ page }) => {
  await openVoiceAlert(page, { enter: 4_000, exit: 4_000 });
  await page.setViewportSize({ width: 360, height: 740 });
  const value = async (name: string) => Number(await page.locator(`[data-properties] [data-property="${name}"]`).inputValue());
  const bar = (field: string) => page.locator(`button[data-timeline-layer="clip"][data-timeline-field="${field}"]`);
  await bar("enter").evaluate((element) => element.scrollIntoView({ block: "nearest" }));
  const [enterBox, exitBox] = [(await bar("enter").boundingBox())!, (await bar("exit").boundingBox())!];
  expect([enterBox.height, exitBox.height]).toEqual([9, 9]);
  expect(exitBox.y).toBeCloseTo(enterBox.y + enterBox.height, 1);

  for (const field of ["enter", "exit"]) {
    const other = field === "enter" ? "exit" : "enter";
    const before = [await value(`${other}.delay_ms`), await value(`${other}.duration_ms`)];
    const shorter = await dragOnAxis(page, bar(field).locator(".timeline-end-handle"), -60, 6_000);
    expect(shorter).toBeLessThan(-1_000);
    expect(await value(`${field}.duration_ms`)).toBe(4_000 + shorter);
    expect(await value(`${field}.delay_ms`)).toBe(0);
    const later = await dragOnAxis(page, bar(field), 20, 6_000);
    expect(later).toBeGreaterThan(0);
    expect(await value(`${field}.delay_ms`)).toBe(later);
    expect(await value(`${field}.duration_ms`)).toBe(4_000 + shorter);
    expect([await value(`${other}.delay_ms`), await value(`${other}.duration_ms`)]).toEqual(before);
  }
});

test("uses one axis for bars, line, playhead and pointer", async ({ page }) => {
  await openVoiceAlert(page, { enter: 0, exit: 500 });
  await page.setViewportSize({ width: 360, height: 740 });
  // Ein voller Balken: eine weitere Ebene ohne Anker.
  await addLayer(page, "shape");
  const full = page.locator("[data-timeline-visible]").last();
  const axis = await axisOf(page);
  const bounds = await full.evaluate((element) => { const { left, right } = element.getBoundingClientRect(); return { left, right }; });
  expect(Math.abs(bounds.left - axis.left)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(bounds.right - axis.right)).toBeLessThanOrEqual(0.5);
  const center = (selector: string) => page.locator(selector).evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    return (left + right) / 2;
  });
  const playhead = page.locator("[data-timeline-playhead]");
  await playhead.focus();
  await page.keyboard.press("Home");
  expect(Math.abs(await center("[data-timeline-playhead]") - axis.left)).toBeLessThanOrEqual(0.5);
  await page.keyboard.press("End");
  expect(Math.abs(await center("[data-timeline-playhead]") - axis.right)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(await center("[data-timeline-voice-end]") - (axis.left + axis.width * 5 / 6))).toBeLessThanOrEqual(0.5);
  // Linie und Abspielkopf laufen über alle Spuren.
  const heights = await page.locator(".timeline-track-column").evaluate((column) => {
    const tracks = [...column.querySelectorAll(".timeline-track")].map((track) => track.getBoundingClientRect());
    return ["[data-timeline-voice-end]", "[data-timeline-playhead]"].map((selector) => {
      const { top, bottom } = column.querySelector(selector)!.getBoundingClientRect();
      return top <= tracks[0]!.top && bottom >= tracks.at(-1)!.bottom;
    });
  });
  expect(heights).toEqual([true, true]);
  // Ränder neben der Achse, kein waagerechtes Scrollen.
  const list = await page.locator("[data-timeline]").evaluate((element) => ({ overflow: element.scrollWidth - element.clientWidth,
    gap: element.getBoundingClientRect().left + element.clientWidth - element.querySelector(".timeline-track-column")!.getBoundingClientRect().right }));
  expect(list).toEqual({ overflow: 0, gap: 16 });

  // Eine gemessene Strecke ergibt für Abspielkopf und Balken dieselbe Zeit.
  await page.keyboard.press("Home");
  const moved = await dragOnAxis(page, playhead, 80, 6_000);
  await expect(playhead).toHaveAttribute("aria-valuenow", String(moved));
  await page.locator('[data-layer-list] [data-layer-id="clip"] .layer-select').click();
  const delay = await dragOnAxis(page, page.locator('button[data-timeline-layer="clip"][data-timeline-field="exit"]'), 40, 6_000);
  await expect(page.locator('[data-properties] [data-property="exit.delay_ms"]')).toHaveValue(String(delay));
});

const anchorOf = (page: Page, layer: string, edge: "start" | "end") =>
  page.locator(`button[data-timeline-anchor="${edge}"][data-timeline-anchor-layer="${layer}"]`);
const centerOf = async (target: Locator): Promise<{ x: number; y: number }> => {
  await target.evaluate((element) => element.scrollIntoView({ block: "nearest" }));
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

test("dragging an anchor never toggles it", async ({ page }) => {
  await openVoiceAlert(page, { enter: 500, exit: 500 });
  const start = anchorOf(page, "clip", "start");
  const before = await start.getAttribute("aria-label");
  const undo = page.locator("[data-editor-undo]");
  // Eine andere Ebene ist gewählt und „Alert“ offen: Ein Zug an einer Marke ändert auch daran nichts.
  await page.locator('[data-layer-list] [data-layer-id="text"] .layer-select').click();
  await openPanelTab(page, "Alert");
  const unchanged = async () => {
    await expect(start).toHaveAttribute("aria-label", before!);
    await expect(undo).toBeDisabled();
    await expect(page.locator('[data-layer-list] .layer-row.is-selected')).toHaveAttribute("data-layer-id", "text");
    await expect(page.getByRole("tab", { name: "Alert", exact: true })).toHaveAttribute("aria-selected", "true");
  };
  const from = await centerOf(start);
  // Nach außen.
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x - 60, from.y - 30, { steps: 4 });
  await page.mouse.up();
  await unchanged();
  // Hinaus und auf dieselbe Marke zurück.
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y, { steps: 4 });
  await page.mouse.move(from.x, from.y, { steps: 4 });
  await page.mouse.up();
  await unchanged();
  // Auf der eigenen Spur und auf der anderen Marke derselben Zeile loslassen.
  for (const target of [{ x: from.x + 14, y: from.y }, await centerOf(anchorOf(page, "clip", "end"))]) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 4 });
    await page.mouse.up();
    await unchanged();
  }
  // Auf einer Marke einer anderen Zeile loslassen.
  const other = await centerOf(anchorOf(page, "text", "end"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(other.x, other.y, { steps: 4 });
  await page.mouse.up();
  await unchanged();
  await expect(anchorOf(page, "text", "end")).toHaveAttribute("aria-label", /Ende: Mit der Sprachausgabe\./u);

  const anchored = /Start: Nach der Sprachausgabe\./u;
  const free = /Start: Sofort\./u;
  await start.click();
  await expect(start).toHaveAttribute("aria-label", free);
  await expect(start).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(start).toHaveAttribute("aria-label", anchored);
  await page.keyboard.press("Space");
  await expect(start).toHaveAttribute("aria-label", free);
  // Gehaltene Tasten schalten genau einmal.
  for (const [key, expected] of [["Enter", anchored], ["Space", free]] as const) {
    for (let repeat = 0; repeat < 4; repeat += 1) await page.keyboard.down(key);
    await page.keyboard.up(key);
    await expect(start).toHaveAttribute("aria-label", expected);
  }
  await expect(start).toBeFocused();
  // Vier Umschaltungen nach der ersten: fünf Schritte zurück führen zum Anfang.
  for (let step = 0; step < 5; step += 1) await undo.click();
  await unchanged();
});

test("anchors do not disturb dragging", async ({ page }) => {
  await openVoiceAlert(page, { enter: 4_000, exit: 4_000 });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.locator('[data-layer-list] [data-layer-id="clip"] .layer-select').click();
  const value = async (name: string) => Number(await page.locator(`[data-properties] [data-property="${name}"]`).inputValue());
  const bar = (field: string) => page.locator(`button[data-timeline-layer="clip"][data-timeline-field="${field}"]`);
  const rowHeights = () => page.locator(".timeline-track-column .timeline-track")
    .evaluateAll((tracks) => tracks.map((track) => track.getBoundingClientRect().height));

  // Eingang und Ausgang füllen den Balken und grenzen damit an beide Marken.
  for (const field of ["enter", "exit"]) {
    const shorter = await dragOnAxis(page, bar(field).locator(".timeline-end-handle"), -40, 6_000);
    expect(await value(`${field}.duration_ms`)).toBe(4_000 + shorter);
    const later = await dragOnAxis(page, bar(field), 15, 6_000);
    expect(later).toBeGreaterThan(0);
    expect(await value(`${field}.delay_ms`)).toBe(later);
  }
  const animation = async () => [await value("enter.delay_ms"), await value("enter.duration_ms"),
    await value("exit.delay_ms"), await value("exit.duration_ms")];
  const before = await animation();
  const label = await anchorOf(page, "clip", "start").getAttribute("aria-label");
  await dragOnAxis(page, anchorOf(page, "clip", "start"), -50, 6_000);
  await dragOnAxis(page, anchorOf(page, "clip", "end"), -50, 6_000);
  expect(await animation()).toEqual(before);
  await expect(anchorOf(page, "clip", "start")).toHaveAttribute("aria-label", label!);

  const heights = await rowHeights();
  await anchorOf(page, "clip", "start").click();
  await expect(anchorOf(page, "clip", "start")).toHaveAttribute("aria-label", /Start: Sofort\./u);
  expect(await rowHeights()).toEqual(heights);
  await anchorOf(page, "clip", "start").click();
  expect(await rowHeights()).toEqual(heights);

  // Beide Marken jeder Zeile liegen bündig am Balken, sind ganz zu sehen und oben auf.
  for (const layer of ["clip", "text"]) {
    for (const edge of ["start", "end"] as const) {
      await anchorOf(page, layer, edge).evaluate((element) => element.scrollIntoView({ block: "nearest" }));
      const measured = await anchorOf(page, layer, edge).evaluate((element, side) => {
        const mark = element.getBoundingClientRect();
        const bar = element.parentElement!.querySelector("[data-timeline-visible]")!.getBoundingClientRect();
        const list = element.closest("[data-timeline]")!.getBoundingClientRect();
        return {
          gap: Math.abs(side === "start" ? mark.right - bar.left : mark.left - bar.right),
          size: [mark.width, mark.height],
          inside: mark.left >= list.left && mark.right <= list.right && mark.top >= list.top && mark.bottom <= list.bottom,
          hit: [0.2, 0.5, 0.8].every((part) =>
            document.elementFromPoint(mark.left + mark.width * part, mark.top + mark.height / 2) === element)
        };
      }, edge);
      expect(measured.gap, `${layer}:${edge}`).toBeLessThanOrEqual(0.5);
      expect(measured, `${layer}:${edge}`).toMatchObject({ size: [16, 18], inside: true, hit: true });
    }
  }
});
