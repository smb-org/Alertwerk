/** Wo das Fenster „Hinzufügen“ steht. Reine Rechnung in Pixeln des Browserfensters. */

const WIDTH = 660;
const HEIGHT = 480;
/** Höhe, solange es die ganze Breite nimmt. */
const NARROW_HEIGHT = 640;
/** Ab hier darunter nimmt es die ganze Breite. */
export const NARROW_BELOW = 900;
const EDGE = 10;
const NARROW_EDGE = 8;
/** Abstand zum Knopf. */
const GAP = 8;

export interface AddWindowPlace { left: number; top: number; width: number; height: number }

export function placeAddWindow({ viewport, button, column }: {
  /** `height` und `offsetTop` aus `visualViewport`: Über einer Bildschirmtastatur ist weniger zu sehen. */
  viewport: { width: number; height: number; offsetTop: number };
  button: { top: number; bottom: number };
  /** Worin der Knopf steht: die Liste, sonst er selbst. Links daran ist das Fenster bündig. */
  column: { left: number };
}): AddWindowPlace {
  const { width: viewWidth, height: viewHeight, offsetTop } = viewport;
  if (viewWidth < NARROW_BELOW) {
    return { left: NARROW_EDGE, top: offsetTop + NARROW_EDGE, width: viewWidth - 2 * NARROW_EDGE,
      height: Math.min(NARROW_HEIGHT, viewHeight - 2 * NARROW_EDGE) };
  }
  const width = Math.min(WIDTH, viewWidth - 2 * EDGE);
  const height = Math.min(HEIGHT, viewHeight - 2 * EDGE);
  const first = offsetTop + EDGE;
  const last = offsetTop + viewHeight - EDGE - height;
  let top = button.bottom + GAP;
  // Passt es nicht darunter, dann darüber, sonst so tief, wie es geht.
  if (top > last) top = button.top - GAP - height >= first ? button.top - GAP - height : last;
  return { left: Math.max(EDGE, Math.min(column.left, viewWidth - width - EDGE)), top: Math.max(first, top), width, height };
}
