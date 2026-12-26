import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

/** Format und Hintergrund sind bei genug Breite Segmente, sonst Auswahllisten. */
async function pick(page: Page, segment: string, select: string, value: string): Promise<void> {
  const list = page.locator(`[data-panel="scene"] ${select}`);
  const button = page.locator(`[data-panel="scene"] [${segment}="${value}"]`);
  await expect(list.or(button).filter({ visible: true }).first()).toBeVisible();
  if (await button.isVisible()) await button.click();
  else await list.selectOption(value);
}

export const pickFormat = (page: Page, value: string): Promise<void> => pick(page, "data-box-segment", "[data-box-preset]", value);
export const pickBackground = (page: Page, value: string): Promise<void> => pick(page, "data-scene-bg-segment", "[data-scene-bg]", value);
