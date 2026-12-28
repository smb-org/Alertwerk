import type { Locator, Page } from "@playwright/test";
import { expect, test as base } from "./fixtures";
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

type Platform = "Win32" | "Linux x86_64" | "MacIntel";

/* Die Tasten hängen vom System ab: Es wird immer gesetzt, nie das der Maschine genommen. Je Test nur ein Skript,
   denn die Reihenfolge mehrerer Init-Skripte sichert Playwright nicht zu. */
const test = base.extend<{ platform: Platform }>({ platform: ["Win32", { option: true }] });

/** Drückt die Rücktaste und sagt, ob die Seite sie für sich genommen hat. */
async function backspaceTaken(page: Page): Promise<boolean> {
  await page.evaluate(() => window.addEventListener("keydown", (event) => {
    document.body.dataset.backspaceTaken = String(event.defaultPrevented);
  }, { once: true }));
  await page.keyboard.press("Backspace");
  return await page.evaluate(() => document.body.dataset.backspaceTaken) === "true";
}

test.beforeEach(async ({ page, platform }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const id = await createAlert(page, twoTexts());
  await page.addInitScript((value) => Object.defineProperty(Navigator.prototype, "platform", { configurable: true, get: () => value }), platform);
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
  await page.keyboard.press("Delete");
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

for (const platform of ["Win32", "Linux x86_64"] as const) {
  test.describe(platform, () => {
    test.use({ platform });

    test(`Die Rücktaste löscht unter ${platform} keine Ebene, auch nicht nach einem Klick auf den Beispieltext`, async ({ page }) => {
      expect(await page.evaluate(() => navigator.platform)).toBe(platform);
      // Der gemeldete Fall: Der Beispieltext sieht wie ein Feld aus, nimmt aber keinen Fokus an.
      await page.locator('[data-canvas] [data-layer-id="low"]').click();
      await page.locator('[data-editor-tab="alert"]').click();
      await page.locator("[data-alert-text-preview]").getByText("Beispiel:", { exact: false }).first().click();
      await expect(selected(page)).toHaveAttribute("data-layer-id", "low");
      expect(await backspaceTaken(page)).toBe(false);
      await expect(rows(page)).toHaveCount(2);

      await page.locator('[data-editor-tab="layer"]').click();
      for (const target of ['[data-canvas] [data-layer-id="low"]', '[data-layer-list] [data-layer-id="low"] .layer-select', '[data-timeline-track="low"]']) {
        await page.locator(target).click();
        expect(await backspaceTaken(page), target).toBe(false);
        await expect(rows(page), target).toHaveCount(2);
      }
      const remove = page.locator('[data-layer-action="remove"][data-layer-action-id="low"]');
      await expect(remove).toHaveAttribute("aria-keyshortcuts", "Delete");

      await page.locator('[data-canvas] [data-layer-id="main"]').click({ modifiers: ["Shift"] });
      await expect(selected(page)).toHaveCount(2);
      await expect(page.locator('[data-selection-action="remove"]')).toHaveAttribute("aria-keyshortcuts", "Delete");
    });
  });
}

test.describe("Mac", () => {
  test.use({ platform: "MacIntel" });

  test("Am Mac löscht auch die Rücktaste die gewählte Ebene", async ({ page }) => {
    expect(await page.evaluate(() => navigator.platform)).toBe("MacIntel");
    await page.locator('[data-canvas] [data-layer-id="low"]').click();
    await expect(page.locator('[data-layer-action="remove"][data-layer-action-id="low"]')).toHaveAttribute("aria-keyshortcuts", "Delete Backspace");
    expect(await backspaceTaken(page)).toBe(true);
    await expect(rows(page)).toHaveCount(1);
    await page.keyboard.press("Control+z");
    await expect(rows(page)).toHaveCount(2);

    await page.locator('[data-canvas] [data-layer-id="main"]').click({ modifiers: ["Shift"] });
    await expect(selected(page)).toHaveCount(2);
    await expect(page.locator('[data-selection-action="remove"]')).toHaveAttribute("aria-keyshortcuts", "Delete Backspace");
    await page.keyboard.press("Backspace");
    await expect(rows(page)).toHaveCount(0);
  });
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

test("Während eines Zugs auf der Bühne lassen die Tasten den Alert in Ruhe", async ({ page }) => {
  const layer = page.locator('[data-canvas] [data-layer-id="low"]');
  const drag = async (dx: number): Promise<void> => {
    const box = (await layer.boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 30 + dx, box.y + 20, { steps: 4 });
  };
  await drag(25);
  await page.mouse.up();
  const first = await property(page, "x").inputValue();
  await drag(25);
  for (const key of ["Control+z", "Control+y", "Delete"]) await page.keyboard.press(key);
  await expect(rows(page)).toHaveCount(2);
  await page.mouse.up();
  // Der Zug ist ein Schritt, der davor steht noch.
  await expect(property(page, "x")).not.toHaveValue(first);
  await page.keyboard.press("Control+z");
  await expect(property(page, "x")).toHaveValue(first);
  await page.keyboard.press("Control+z");
  await expect(property(page, "x")).toHaveValue("10");
  await page.keyboard.press("Control+y");
  await expect(property(page, "x")).toHaveValue(first);
});

test("Entf gehört einem offenen Fenster im Kopf, bis wieder in den Editor geklickt wird", async ({ page }) => {
  await page.locator('[data-canvas] [data-layer-id="low"]').click();
  await page.locator("[data-channel-identity]").click();
  await expect(page.getByRole("group", { name: "Kanäle", exact: true })).toBeVisible();
  await page.keyboard.press("Delete");
  await expect(rows(page)).toHaveCount(2);

  // Das Fenster „Overlay getrennt“ bleibt beim Klick auf die Bühne offen; dann gilt die Ebene.
  await page.locator("[data-overlay-warning]").click();
  await page.keyboard.press("Delete");
  await expect(rows(page)).toHaveCount(2);
  await page.locator('[data-canvas] [data-layer-id="low"]').click();
  await page.keyboard.press("Delete");
  await expect(rows(page)).toHaveCount(1);
});
