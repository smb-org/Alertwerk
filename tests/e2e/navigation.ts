import type { Page } from "@playwright/test";
import { hashOf, placeOf, type ViewId } from "../../src/dashboard/shell/views";

/** Wechselt wie ein Nutzer: im Umschalter des Orts, sonst über die Leiste (breit mit Menü, schmal in zwei Schritten). */
export async function openView(page: Page, view: ViewId, options: { timeout?: number } = {}): Promise<void> {
  const rail = page.locator(".rail");
  await rail.waitFor();
  const direct = page.locator(`[data-section="${view}"]`);
  // Im offenen Editor ist der Umschalter ausgeblendet, dann führt der Weg über die Leiste.
  if (await direct.isVisible()) return direct.click(options);
  const link = rail.locator(`[data-place="${placeOf(view).id}"]`);
  if ((page.viewportSize()?.width ?? 1280) >= 900) {
    await link.press("ArrowRight", options);
    await rail.locator(`.rail-menu a[href="${hashOf(view)}"]`).click(options);
    return;
  }
  await link.click(options);
  // Der Ort selbst zeigt schon seine erste Ansicht.
  if (view !== placeOf(view).views[0].id) await direct.click(options);
}

/** „Szenen“ beginnt auf der Liste; öffnet den Editor einer Szene, ohne Angabe den der ersten. */
export async function openScene(page: Page, key = "main"): Promise<void> {
  await openView(page, "scene");
  await page.locator(`[data-scene-row="${key}"]`).getByRole("link", { name: /bearbeiten$/u }).click();
}

/** „Regeln“ beginnt auf dem Linienplan; öffnet die Linie eines Ereignisses. */
export async function openLine(page: Page, type = "channel.raid"): Promise<void> {
  await page.locator(`[data-open-line="${type}"]`).click();
}

/** Cheer ist ein Gleis der Bits-Linie: erst die Linie, dann die Art. */
export async function openKind(page: Page, type: "channel.cheer"): Promise<void> {
  await page.locator('[data-rule-tabs] [data-event="channel.bits.use"]').click();
  await page.locator(`[data-kind="${type}"]`).click();
}
