import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { AlertDocument } from "../../src/shared/types";
import { openView } from "./navigation";
import { createAlert, registerZuschnittHooks } from "./zuschnitt-helpers";

/* Tasten des Alert-Editors: Löschen, Rückgängig und Wiederholen wirken, egal wo der Fokus nach der Maus liegt. */

registerZuschnittHooks();

const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

function twoTexts(): AlertDocument {
  const layer = (id: string, name: string, y: number, z: number) => ({ id, name, type: "text" as const, x: 10, y, w: 80, h: 20, z, opacity: 1,
    enter: still, exit: still, states: ["normal" as const], text: name, role: id === "main" ? "main" as const : null, font: "Schibsted Grotesk" as const,
    weight: 700 as const, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center" as const, valign: "middle" as const,
    max_lines: 2, bg: null });
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: { mode: "media", min_ms: 4_000, max_ms: 30_000 }, layers: [layer("main", "Oben", 10, 1), layer("low", "Unten", 60, 0)] };
}

const rows = (page: Page): Locator => page.locator("[data-layer-list] .layer-row");
const selected = (page: Page): Locator => page.locator("[data-layer-list] .layer-row.is-selected");
const property = (page: Page, name: string): Locator => page.locator(`[data-properties] [data-property="${name}"]`);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const id = await createAlert(page, twoTexts());
  await page.reload();
  await openView(page, "alerts");
  await page.locator(`[data-alert-open="${String(id)}"]`).first().click();
  await expect(rows(page)).toHaveCount(2);
});

test("Ebene per Knopf löschen und sofort mit Strg+Z zurückholen", async ({ page }) => {
  await page.locator('[data-canvas] [data-layer-id="low"]').click();
  for (const count of [1, 0]) {
    await page.locator('[data-layer-action="remove"]').click();
    await expect(rows(page)).toHaveCount(count);
  }
  await page.keyboard.press("Control+z");
  await expect(rows(page)).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(rows(page)).toHaveCount(2);
  await expect(selected(page)).toHaveAttribute("data-layer-id", "low");
});

test("Auf der Bühne, in der Liste und in der Zeitleiste gewählte Ebenen löscht Entf in einem Schritt", async ({ page }) => {
  // Aus einem Textfeld auf die Bühne: Der Klick beendet das Tippen.
  await property(page, "text").click();
  for (const target of ['[data-canvas] [data-layer-id="low"]', '[data-layer-list] [data-layer-id="low"] .layer-select', '[data-timeline-track="low"]']) {
    await page.locator(target).click();
    await page.keyboard.press("Delete");
    await expect(rows(page), target).toHaveCount(1);
    await page.keyboard.press("Control+z");
    await expect(rows(page), target).toHaveCount(2);
    await expect(selected(page), target).toHaveAttribute("data-layer-id", "low");
  }
  await page.keyboard.press("Backspace");
  await expect(rows(page)).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(rows(page)).toHaveCount(2);
  for (const redo of ["Control+Shift+Z", "Control+y"]) {
    await page.keyboard.press(redo);
    await expect(rows(page), redo).toHaveCount(1);
    await page.keyboard.press("Control+z");
    await expect(rows(page), redo).toHaveCount(2);
  }
});

test("Beim Tippen, an gesperrten Ebenen und in Dialogen löscht Entf nichts", async ({ page }) => {
  await page.locator('[data-canvas] [data-layer-id="low"]').click();
  await property(page, "text").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await expect(property(page, "text")).toHaveValue("Unte");
  await expect(rows(page)).toHaveCount(2);

  await page.locator('[data-layer-list] [data-layer-id="low"] .layer-select').dblclick();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Escape");
  await expect(rows(page)).toHaveCount(2);

  await page.locator('[data-layer-action="lock"][data-layer-action-id="low"]').click();
  await page.locator('[data-canvas] [data-layer-id="low"]').click();
  await page.keyboard.press("Delete");
  await page.locator('[data-layer-action="lock"][data-layer-action-id="low"]').click();
  await page.keyboard.press("Control+k");
  await expect(page.locator("[data-quick-search]")).toBeVisible();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Escape");
  await expect(rows(page)).toHaveCount(2);
});

test("Strg+Z wirkt auch mit dem Fokus auf einem Schalter und lässt Textfeldern ihr eigenes Rückgängig", async ({ page }) => {
  await page.locator('[data-canvas] [data-layer-id="low"]').click();
  const nameless = page.getByRole("checkbox", { name: "Ohne Namen" });
  await nameless.click();
  await expect(nameless).toBeChecked();
  await page.keyboard.press("Control+z");
  await expect(nameless).not.toBeChecked();

  await page.locator('[data-layer-action="remove"]').click();
  await property(page, "text").click();
  await page.keyboard.press("Control+z");
  await expect(rows(page)).toHaveCount(1);
});
