import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

/** Zeigt rechts die Einstellungen der Szene: Dafür ist nichts gewählt und die Spalte offen. */
export async function showSceneSettings(page: Page): Promise<void> {
  const settings = page.locator("[data-scene-own-settings]");
  const selected = page.locator('.scene-list-row[aria-current="true"]');
  await expect(settings).toBeAttached();
  for (let step = 0; step < 2 && await selected.count() > 0; step += 1) await selected.first().press("Escape");
  const toggle = page.locator('[data-scene-toggle="settings"]');
  if (await toggle.count() > 0 && await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await expect(settings).toBeVisible();
}

export async function pickFormat(page: Page, value: string): Promise<void> {
  await showSceneSettings(page);
  await page.locator('[data-panel="scene"] [data-box-preset]').selectOption(value);
}

/** Der Hintergrund hat bei genug Breite Segmente, sonst eine Auswahlliste. */
export async function pickBackground(page: Page, value: string): Promise<void> {
  const list = page.locator('[data-panel="scene"] [data-scene-bg]');
  const button = page.locator(`[data-panel="scene"] [data-scene-bg-segment="${value}"]`);
  await expect(list.or(button).filter({ visible: true }).first()).toBeVisible();
  if (await button.isVisible()) await button.click();
  else await list.selectOption(value);
}

/**
 * Der Weg eines neuen Widgets: von seinem Formular in die erste Szene. Es liegt danach im Entwurf und ist gewählt. Hat der
 * Kanal weitere Szenen, etwa aus anderen Specs, nennt das Formular jede; mit nur einer führt es dort in das Fenster „Hinzufügen“.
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
    const entry = page.getByRole("dialog").locator("[data-add-target]").filter({ hasText: name });
    await expect(entry).toBeFocused();
    await entry.click();
  }
  await expect(rowNamed(page, name)).toHaveAttribute("aria-current", "true");
}

/** Die Zeile mit genau diesem Namen. */
const rowNamed = (page: Page, name: string): Locator =>
  page.locator(".scene-list-row").filter({ has: page.getByText(name, { exact: true }) });

/** Über das Fenster „Hinzufügen“ in den Entwurf der gezeigten Szene. */
export async function addToScene(page: Page, name: string): Promise<void> {
  await page.locator("[data-scene-list] [data-scene-add]").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("searchbox").fill(name);
  await dialog.locator("[data-add-target]").filter({ has: page.getByText(name, { exact: true }) }).click();
  await expect(rowNamed(page, name)).toBeFocused();
}

/** ✕ an der Zeile. */
export const removeFromScene = (page: Page, name: string): Promise<void> =>
  rowNamed(page, name).getByRole("button", { name: `Entfernen: ${name}`, exact: true }).click();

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
