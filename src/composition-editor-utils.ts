import { WIDGET_NAME_MAX } from "./shared/widgets";

export function fitCanvasPreview(sourceWidth: number, sourceHeight: number, viewportWidth: number, viewportHeight: number):
  { scale: number; left: number; top: number } {
  const scale = Math.min(viewportWidth / sourceWidth, viewportHeight / sourceHeight);
  return { scale, left: (viewportWidth - sourceWidth * scale) / 2, top: (viewportHeight - sourceHeight * scale) / 2 };
}

/** A unique widget copy name, keeping the copy suffix inside the widget name limit. */
export function uniqueWidgetCopyName(sourceName: string, existingNames: readonly string[]): string {
  const existing = new Set(existingNames.map((name) => name.toLocaleLowerCase("de-DE")));
  let suffixNumber = 1;
  let candidate: string;
  do {
    const suffix = suffixNumber === 1 ? " (Kopie)" : ` (Kopie ${String(suffixNumber)})`;
    candidate = `${sourceName.slice(0, WIDGET_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
    suffixNumber += 1;
  } while (existing.has(candidate.toLocaleLowerCase("de-DE")));
  return candidate;
}

export function uniqueAlertCopyName(sourceName: string, existingNames: readonly string[]): string {
  const existing = new Set(existingNames.map((name) => name.toLocaleLowerCase("de-DE")));
  let suffixNumber = 1;
  let candidate: string;
  do {
    const suffix = suffixNumber === 1 ? " Kopie" : ` Kopie ${String(suffixNumber)}`;
    candidate = `${sourceName.slice(0, 80 - suffix.length).trimEnd()}${suffix}`;
    suffixNumber += 1;
  } while (existing.has(candidate.toLocaleLowerCase("de-DE")));
  return candidate;
}

export function compositionLayerIndexFromErrorPath(path: string): number | null {
  const match = /^layers(?:\[(\d+)\]|\.(\d+))(?:\.|\[|$)/u.exec(path);
  if (!match) return null;
  const index = Number(match[1] ?? match[2]);
  return Number.isSafeInteger(index) ? index : null;
}
