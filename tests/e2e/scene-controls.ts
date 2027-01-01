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

/**
 * Der Weg eines neuen Widgets: von seinem Formular in die erste Szene. Es liegt danach im Entwurf und ist gewählt. Hat der
 * Kanal weitere Szenen, etwa aus anderen Specs, nennt das Formular jede; mit nur einer führt es zu ihrer Liste.
 */
export async function addFromWidgets(page: Page, name: string): Promise<void> {
  const panel = page.locator('[data-panel="widgets"]');
  await expect(panel.locator(".wg-state")).toContainText("Liegt in keiner Szene.");
  const scenes = await page.evaluate(async () =>
    (await (await fetch("/api/c/4567/overlays")).json() as { overlays: Array<{ name: string }> }).overlays);
  if (scenes.length > 1) {
    await panel.getByRole("button", { name: `Zu ${scenes[0]!.name} hinzufügen`, exact: true }).click();
  } else {
    await panel.getByRole("button", { name: "In einer Szene platzieren", exact: true }).click();
    await expect(page.getByRole("group", { name: `${name}, nicht in dieser Szene`, exact: true })).toBeFocused();
    await page.getByRole("button", { name: `Hinzufügen: ${name}`, exact: true }).click();
  }
  await expect(page.getByRole("button", { name: `Herausnehmen: ${name}`, exact: true })).toBeVisible();
}

/** „Speichern“ in „Szenen“: eine Anfrage, danach ist nichts mehr offen. Mit einem neuen Widget nennt die Antwort, was aus blieb. */
export async function saveScene(page: Page): Promise<void> {
  const saved = page.waitForResponse((response) => response.request().method() === "PUT" &&
    /\/overlays\/[^/]+\/content$/u.test(response.url()));
  await page.locator("[data-page-save]").click();
  const response = await saved;
  const { widgets = [] } = response.request().postDataJSON() as { widgets?: Array<{ shown?: unknown }> };
  expect(response.status()).toBe(widgets.some(({ shown }) => shown === "auto") ? 200 : 204);
  await expect(page.locator("[data-page-save]")).toBeHidden();
}
