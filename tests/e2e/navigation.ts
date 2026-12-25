import type { Page } from "@playwright/test";
import { hashOf, placeOf, type ViewId } from "../../src/dashboard/shell/views";

/** Wechselt wie ein Nutzer: im Umschalter des Orts, sonst über die Leiste (breit mit Menü, schmal in zwei Schritten). */
export async function openView(page: Page, view: ViewId, options: { timeout?: number } = {}): Promise<void> {
  const rail = page.locator(".rail");
  await rail.waitFor();
  const direct = page.locator(`[data-section="${view}"]`);
  if (await direct.count()) return direct.click(options);
  const link = rail.locator(`[data-place="${placeOf(view).id}"]`);
  if ((page.viewportSize()?.width ?? 1280) >= 900) {
    await link.press("ArrowRight", options);
    await rail.locator(`.rail-menu a[href="${hashOf(view)}"]`).click(options);
    return;
  }
  await link.click(options);
  await direct.click(options);
}
