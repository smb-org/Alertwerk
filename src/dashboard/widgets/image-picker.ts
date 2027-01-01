/** Was die Bildauswahl rechnet: welche Bilder sie zeigt und wo ihr Fenster steht. Ohne React. */
import type { EditorMedia } from "../editor/preview";

/** Ab so vielen Bildern gibt es die Suche. */
export const SEARCH_FROM = 8;
/** Darunter nimmt das Fenster die ganze Breite. */
export const NARROW_BELOW = 900;

const MIN_WIDTH = 252;
const MAX_WIDTH = 320;
const MAX_HEIGHT = 420;
/** Höhe, solange es die ganze Breite nimmt. */
const NARROW_HEIGHT = 640;
/** Darunter ist eine Lücke neben dem Knopf nicht zu gebrauchen; dann verdeckt das Fenster ihn. */
const LEAST_HEIGHT = 240;
const EDGE = 10;
const NARROW_EDGE = 8;
/** Abstand zum Knopf. */
const GAP = 8;

export const imagesOf = (media: readonly EditorMedia[]): EditorMedia[] =>
  media.filter(({ kind }) => kind === "image").sort((a, b) => a.name.localeCompare(b.name, "de"));

export function foundImages(images: readonly EditorMedia[], query: string): EditorMedia[] {
  const wanted = query.trim().toLocaleLowerCase("de");
  return images.filter(({ name }) => name.toLocaleLowerCase("de").includes(wanted));
}

export function placeImageWindow({ viewport, button, column, height }: {
  /** `height` und `offsetTop` aus `visualViewport`: Über einer Bildschirmtastatur ist weniger zu sehen. */
  viewport: { width: number; height: number; offsetTop: number };
  button: { top: number; bottom: number };
  /** Worin der Knopf steht. Links daran ist das Fenster bündig. */
  column: { left: number; width: number };
  /** So hoch ist der Inhalt. */
  height: number;
}): { left: number; top: number; width: number; height: number } {
  const { width: viewWidth, height: viewHeight, offsetTop } = viewport;
  if (viewWidth < NARROW_BELOW) {
    return { left: NARROW_EDGE, top: offsetTop + NARROW_EDGE, width: viewWidth - 2 * NARROW_EDGE,
      height: Math.min(height, NARROW_HEIGHT, viewHeight - 2 * NARROW_EDGE) };
  }
  const width = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, column.width));
  const left = Math.max(EDGE, Math.min(column.left, viewWidth - width - EDGE));
  const wanted = Math.min(height, MAX_HEIGHT);
  const first = offsetTop + EDGE;
  const last = offsetTop + viewHeight - EDGE;
  const below = last - button.bottom - GAP;
  const above = button.top - GAP - first;
  if (below >= wanted) return { left, top: button.bottom + GAP, width, height: wanted };
  if (above >= wanted) return { left, top: button.top - GAP - wanted, width, height: wanted };
  const room = Math.max(above, below);
  if (room >= LEAST_HEIGHT) return { left, top: below >= above ? button.bottom + GAP : first, width, height: room };
  const fitted = Math.min(wanted, last - first);
  return { left, top: last - fitted, width, height: fitted };
}
