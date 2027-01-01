/** Wohin Fokus und Bild im Szenen-Editor gehen, wenn ein Sprung oder ein Umbau das verlangt. */
import type { SceneTarget } from "./scene-geometry";

const SETTINGS = "[data-scene-settings]";

/** Gibt dem Ersten davon den Fokus, das es gibt und das zu sehen und nicht verdeckt ist. */
function focusFirst(selectors: string[], options?: FocusOptions): boolean {
  for (const selector of selectors) {
    const found = [...document.querySelectorAll<HTMLElement>(selector)].find((item) => item.closest("[hidden],[inert]") === null);
    if (found) { found.focus(options); return true; }
  }
  return false;
}

const CURRENT_ROW = "[data-scene-list] .scene-list-row[aria-current]";
const SETTINGS_HEADING = `${SETTINGS} [data-settings-heading]`;

/** Nach einem Umbau der Liste: die gewählte Zeile, sonst die Suche, bei eingeklappter Liste die Einstellungen. */
export const focusSelection = (options?: FocusOptions): boolean =>
  focusFirst([CURRENT_ROW, "[data-scene-list] input[type=search]", SETTINGS_HEADING, "[data-scene-toggle=list]"], options);

export const focusSettings = (): boolean => focusFirst([SETTINGS_HEADING, "[data-scene-toggle=settings]"]);

const CONTENT = `${SETTINGS} [data-scene-content]`;

/** In den Inhalt des gewählten Widgets: sein erstes Feld, sonst sein erster Knopf. */
export const focusContent = (): boolean => focusFirst([`${CONTENT} :is(input,textarea,select):not(:disabled)`,
  `${CONTENT} button:not(:disabled)`, SETTINGS_HEADING, "[data-scene-toggle=settings]"]);

export const focusRow = (target: SceneTarget): boolean =>
  focusFirst([`[data-scene-list] .scene-list-row[data-target-id="${String(target)}"]`]);

/** In einer Spalte: zum Anfang der Einstellungen rollen. */
export function goToSettings(): void {
  document.querySelector<HTMLElement>(SETTINGS)?.scrollIntoView({ block: "start" });
  focusFirst([SETTINGS_HEADING], { preventScroll: true });
}

/** In einer Spalte: zurück zur gewählten Zeile. */
export function goToRow(): void {
  document.querySelector<HTMLElement>(CURRENT_ROW)?.scrollIntoView({ block: "center" });
  focusSelection();
}

/** Nach „Entfernen“ und „Zurückholen“ an der Zeile: auf „Zurückholen“, solange es das gibt, sonst auf die Zeile. */
export const focusRowAction = (target: SceneTarget): boolean =>
  focusFirst([`[data-scene-list] [data-target-id="${String(target)}"] [data-scene-restore]`]) || focusRow(target);

/** Dasselbe rechts, auf den Knopf, der den gedrückten ersetzt. */
export const focusSettingsAction = (button: "restore" | "remove"): boolean =>
  focusFirst([`${SETTINGS} [data-scene-values] [data-scene-${button}]`]);

/** Holt die Bühne ganz unter Kopfzeile und Reiter ins Bild. */
export function scrollToStage(stage: HTMLElement): void {
  const bounds = stage.getBoundingClientRect();
  const tabs = document.querySelector<HTMLElement>(".side-nav [role=tablist]");
  const tabBounds = tabs?.getBoundingClientRect();
  const tabsOverlapStage = Boolean(tabBounds && tabBounds.left < bounds.right && tabBounds.right > bounds.left);
  const headerBottom = document.querySelector(".global-header")?.getBoundingClientRect().bottom ?? 0;
  const visibleTop = tabsOverlapStage ? tabBounds!.bottom : headerBottom;
  const stageVisible = bounds.top >= visibleTop && bounds.bottom <= window.innerHeight && bounds.left >= 0 &&
    bounds.right <= window.innerWidth;
  if (!stageVisible) stage.scrollIntoView({ block: "nearest", inline: "nearest" });

  const afterScroll = stage.getBoundingClientRect();
  const delta = afterScroll.top < visibleTop ? afterScroll.top - visibleTop
    : afterScroll.bottom > window.innerHeight ? afterScroll.bottom - window.innerHeight : 0;
  if (delta !== 0) window.scrollBy({ top: delta, left: 0 });
}
