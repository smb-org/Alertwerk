import type { Locator, Page } from "@playwright/test";

type TabKey = "Tab" | "Shift+Tab";

/** Geht mit Tab oder Umschalt+Tab zum Ziel. */
export async function focusByTab(page: Page, target: Locator, key: TabKey = "Tab",
  press: (key: TabKey) => Promise<void> = (pressed) => page.keyboard.press(pressed)): Promise<void> {
  for (let step = 0; step < 80; step += 1) {
    await press(key);
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error("Das Ziel ist mit der Tabulatortaste nicht erreichbar.");
}
