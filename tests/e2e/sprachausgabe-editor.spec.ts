import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { AlertDocument } from "../../src/shared/types";
import { openView } from "./navigation";
import { recordWebm } from "./recorded-video";
import { call, createAlert, registerZuschnittHooks, uploadMedia } from "./zuschnitt-helpers";

/* Ablauf der Sprachausgabe im Alert-Editor: „Ansage“ und „Nachricht des Zuschauers“ vor, zum oder nach dem Video. */

registerZuschnittHooks();

const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

/** Bestand mit Stimme und Video, das mit der Sprachausgabe endet; ohne `tts.order`. */
function voiceDoc(mediaId: number): AlertDocument {
  const base = { opacity: 1, enter: still, exit: still, states: ["normal" as const] };
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: true },
    duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true },
    layers: [
      { ...base, id: "clip", name: "Video", type: "video", x: 10, y: 10, w: 60, h: 60, z: 0, media_id: mediaId, audio: false, loop: false,
        fit: "contain", end: "with_voice" },
      { ...base, id: "text", name: "Text", type: "text", x: 10, y: 75, w: 80, h: 20, z: 1, text: "{name} ist da", role: "main",
        font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center",
        valign: "middle", max_lines: 2, bg: null }] };
}

const property = (page: Page, name: string): Locator => page.locator(`[data-properties] [data-property="${name}"]`);
const anchor = (page: Page, edge: "start" | "end"): Locator =>
  page.locator(`button[data-timeline-anchor="${edge}"][data-timeline-anchor-layer="clip"]`);
const saveState = (page: Page): Locator => page.locator("[data-page-save-state]");

/** Geht mit Tab bis zum Ziel. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let step = 0; step < 200; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Mit Tab nicht erreichbar");
}

async function openPanel(page: Page, name: "Ebene" | "Alert"): Promise<void> {
  const tab = page.getByRole("tab", { name, exact: true });
  await tabTo(page, page.locator('[data-editor-tab][aria-selected="true"]'));
  if (await tab.getAttribute("aria-selected") !== "true") await page.keyboard.press("ArrowRight");
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

async function openAlert(page: Page, id: number): Promise<void> {
  await page.reload();
  await openView(page, "alerts");
  await tabTo(page, page.locator(`[data-alert-open="${String(id)}"]`).first());
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
}

test("Startfall mit der Tastatur wählen, zurücknehmen, wiederholen, speichern und neu laden", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const recorded = await recordWebm(page);
  const video = await uploadMedia(page, "ablauf-editor.webm", "video/webm", recorded.body, recorded.durationMs);
  const id = await createAlert(page, voiceDoc(video.id));
  await openAlert(page, id);

  const [announcement, message] = [property(page, "tts.order.announcement"), property(page, "tts.order.message")];
  const chosen = async (first: string, second: string): Promise<void> => {
    await expect(announcement).toHaveValue(first);
    await expect(message).toHaveValue(second);
  };
  await openPanel(page, "Alert");
  await chosen("with", "with");
  await expect(anchor(page, "end")).toHaveAttribute("aria-label", "Video, Ende: Mit der Sprachausgabe. Umschalten auf: Am Schluss");
  await tabTo(page, announcement);
  await page.keyboard.press("ArrowDown");
  await tabTo(page, message);
  await page.keyboard.press("ArrowDown");
  await chosen("after", "after");
  await expect(message).toHaveAccessibleDescription("Erst das Video, dann die Ansage, dann die Nachricht.");
  // Das Vorschauereignis hat keine Nachricht: Zu hören ist nur die Ansage.
  await expect(page.locator("[data-timeline-track^=tts]")).toHaveCount(1);
  await expect(page.locator("[data-timeline-track=tts-announcement]")).toBeVisible();

  // Der Start am Video ist an der Marke und an der Ebene gesperrt, die Marke aber erreichbar.
  const locked = "Gesperrt. Richtet sich nach Alert → Sprachausgabe.";
  await tabTo(page, anchor(page, "start"));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await expect(anchor(page, "start")).toHaveAttribute("aria-label", `Video, Start: Sofort. ${locked}`);
  await expect(anchor(page, "end")).toHaveAttribute("aria-label", `Video, Ende: Am Schluss. ${locked}`);
  await openPanel(page, "Ebene");
  await expect(property(page, "start")).toBeDisabled();
  await expect(property(page, "end")).toBeDisabled();
  await expect(page.locator("[data-order-hint]")).toHaveText("Richtet sich nach Alert → Sprachausgabe.");

  // Zwei Auswahlen sind zwei Schritte; zurück ist auch das Ende am Video wieder da.
  await openPanel(page, "Alert");
  await page.keyboard.press("Control+z");
  await chosen("after", "with");
  await page.keyboard.press("Control+z");
  await chosen("with", "with");
  await expect(anchor(page, "end")).toHaveAttribute("aria-label", /Ende: Mit der Sprachausgabe\. Umschalten/u);
  await expect(saveState(page)).toHaveText("Alle Änderungen gespeichert");
  await page.keyboard.press("Control+Shift+z");
  await page.keyboard.press("Control+Shift+z");
  await chosen("after", "after");

  await tabTo(page, page.locator("[data-page-save]"));
  await page.keyboard.press("Enter");
  await expect(saveState(page)).toHaveText("Alle Änderungen gespeichert");
  await openAlert(page, id);
  await openPanel(page, "Alert");
  await chosen("after", "after");
  const { body: { alerts } } = await call<{ alerts: Array<{ id: number; doc: AlertDocument }> }>(page, "GET", "/alerts");
  const { doc } = alerts.find((item) => item.id === id)!;
  expect(doc.tts.order).toEqual({ announcement: "after", message: "after" });
  expect(doc.layers.map((layer) => [layer.id, layer.start, layer.end])).toEqual([["clip", undefined, undefined], ["text", undefined, undefined]]);
});
