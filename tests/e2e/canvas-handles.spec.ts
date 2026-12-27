import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { AlertDocument, LayerAnimation } from "../../src/shared/types";
import { openView } from "./navigation";
import { recordWebm } from "./recorded-video";
import { createAlert, registerZuschnittHooks, uploadMedia } from "./zuschnitt-helpers";

/* Rahmen und Griffe der gewählten Ebene liegen auf der Bühne über allen Ebenen; die Reihenfolge der Ebenen bleibt. */

registerZuschnittHooks();

const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const slide = { type: "slide" as const, from: "bottom" as const, delay_ms: 0, duration_ms: 2_000 };

/** Der Text liegt über dem ganzen unteren Rand des Videos. */
function coveredDoc(mediaId: number, enter: LayerAnimation): AlertDocument {
  const base = { opacity: 1, exit: still, states: ["normal" as const] };
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: { mode: "media", min_ms: 4_000, max_ms: 30_000 },
    layers: [
      { ...base, enter, id: "clip", name: "Video", type: "video", x: 20, y: 10, w: 50, h: 50, z: 0, media_id: mediaId, audio: false,
        loop: true, fit: "cover" },
      { ...base, enter: still, id: "text", name: "Text", type: "text", x: 5, y: 45, w: 90, h: 30, z: 900, text: "{name} ist da", role: "main",
        font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center",
        valign: "middle", max_lines: 2, bg: null }] };
}

const property = (page: Page, name: string): Locator => page.locator(`[data-properties] [data-property="${name}"]`);
const select = (page: Page, id: string): Promise<void> => page.locator(`[data-layer-list] [data-layer-id="${id}"] .layer-select`).click();
const geometry = (page: Page): Promise<string[]> => Promise.all(["x", "y", "w", "h"].map((name) => property(page, name).inputValue()));
const outlineOf = (locator: Locator): Promise<string> => locator.evaluate((node) => {
  const style = getComputedStyle(node);
  return style.outlineStyle === "none" || Number.parseFloat(style.outlineWidth) === 0 ? "none" : style.outlineStyle;
});

async function dragHandle(page: Page, handle: string, dx: number, dy: number): Promise<void> {
  const box = (await page.locator(`[data-canvas-stage] [data-resize="${handle}"]`).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Alt: ohne Einrasten.
  await page.keyboard.down("Alt");
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
}

async function openCovered(page: Page, enter: LayerAnimation = slide): Promise<void> {
  await page.setViewportSize({ width: 1519, height: 739 });
  const recorded = await recordWebm(page);
  const media = await uploadMedia(page, "griffe.webm", "video/webm", recorded.body, recorded.durationMs);
  const id = await createAlert(page, coveredDoc(media.id, enter));
  await page.reload();
  await openView(page, "alerts");
  await page.locator(`[data-alert-open="${String(id)}"]`).first().click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
}

test("Verdeckte Griffe: Das Video lässt sich unten größer ziehen, der Text bleibt, wie er ist", async ({ page }) => {
  await openCovered(page);
  await select(page, "text");
  const textBefore = await geometry(page);
  await select(page, "clip");
  const selected = page.locator("[data-layer-list] .layer-row.is-selected");
  for (const [handle, dx] of [["s", 0], ["se", 40], ["sw", -20]] as const) {
    const before = Number(await property(page, "h").inputValue());
    await dragHandle(page, handle, dx, 24);
    await expect(selected).toHaveAttribute("data-layer-id", "clip");
    expect(Number(await property(page, "h").inputValue()), handle).toBeGreaterThan(before + 1);
  }
  // Ein Klick neben die Griffe trifft weiter die obere Ebene.
  const text = (await page.locator('[data-canvas] [data-layer-id="text"]').boundingBox())!;
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/1519-griffe.png` });
  await page.mouse.click(text.x + text.width / 2, text.y + 12);
  await expect(selected).toHaveAttribute("data-layer-id", "text");
  expect(await geometry(page)).toEqual(textBefore);
});

test("Rahmen und Griffe folgen der Ebene durch ihren Eingang und an gesperrten Ebenen ändert Ziehen nichts", async ({ page }) => {
  await openCovered(page);
  await select(page, "clip");
  const offset = (): Promise<number> => page.evaluate(() => {
    const layer = document.querySelector('[data-canvas] [data-layer-id="clip"]')!.getBoundingClientRect();
    const handle = document.querySelector('[data-canvas-stage] [data-resize="se"]')!.getBoundingClientRect();
    return Math.max(Math.abs(layer.right - handle.right), Math.abs(layer.bottom - handle.bottom));
  });
  const top = async (): Promise<number> => (await page.locator('[data-canvas] [data-layer-id="clip"]').boundingBox())!.y;
  const rest = await top();
  expect(await offset()).toBeLessThan(1);
  await page.locator("[data-timeline-playhead]").focus();
  for (let step = 0; step < 5; step += 1) await page.keyboard.press("ArrowRight");
  expect(Math.abs(await top() - rest)).toBeGreaterThan(1);
  expect(await offset()).toBeLessThan(1);
  await page.keyboard.press("Home");

  await page.locator('[data-layer-action="lock"][data-layer-action-id="clip"]').click();
  const before = await geometry(page);
  await dragHandle(page, "s", 0, 24);
  expect(await geometry(page)).toEqual(before);
});

test("Die Ebenenliste zeigt nach Klick und Umschalt höchstens einen Rahmen, mit Tab genau einen", async ({ page }) => {
  await openCovered(page);
  const row = page.locator('[data-layer-list] [data-layer-id="clip"]');
  const button = row.locator(".layer-select");
  const rings = async (): Promise<string[]> => (await Promise.all([row, button].map(outlineOf))).filter((style) => style !== "none");
  await button.click();
  expect((await rings()).length).toBeLessThanOrEqual(1);
  await page.keyboard.press("Shift");
  await expect(button).toBeFocused();
  expect((await rings()).length).toBeLessThanOrEqual(1);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/1519-ebenenliste-umschalt.png` });
  await page.keyboard.press("Tab");
  await expect(row.locator('[data-layer-action="visibility"]')).toBeFocused();
  expect(await outlineOf(row.locator('[data-layer-action="visibility"]'))).not.toBe("none");
  expect(await rings()).toEqual([]);
  await page.keyboard.press("Shift+Tab");
  await expect(button).toBeFocused();
  expect(await rings()).toHaveLength(1);
});

test("Eine gewählte Ebene lässt sich verschieben, auch wenn sie am Abspielkopf noch nicht zu sehen ist", async ({ page }) => {
  await openCovered(page, { type: "fade", delay_ms: 2_000, duration_ms: 200 });
  await select(page, "clip");
  await page.locator("[data-timeline-playhead]").focus();
  await page.keyboard.press("Shift+ArrowRight");
  const layer = page.locator('[data-canvas] [data-layer-id="clip"]');
  await expect(layer).toHaveCSS("visibility", "hidden");
  const before = Number(await property(page, "x").inputValue());
  const box = (await layer.boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 40, { steps: 4 });
  await page.mouse.up();
  expect(Number(await property(page, "x").inputValue())).toBeGreaterThan(before + 1);
  // Eine sichtbare Ebene darüber bekommt ihren Klick weiter selbst.
  const text = (await page.locator('[data-canvas] [data-layer-id="text"]').boundingBox())!;
  await page.mouse.click(text.x + text.width / 2, text.y + 12);
  await expect(page.locator("[data-layer-list] .layer-row.is-selected")).toHaveAttribute("data-layer-id", "text");
});
