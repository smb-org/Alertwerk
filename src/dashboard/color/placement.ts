export interface Edges { left: number; top: number; right: number; bottom: number }

/** Abstand zum Auslöser und zum Rand des Bildes. */
export const GAP = 8;

/**
 * Platz für ein Fenster an seinem Feld: darunter, sonst darüber, sonst daneben, immer ganz im sichtbaren Ausschnitt.
 * Nur wenn nirgends Platz ist, liegt es auf dem Feld (`covers`).
 */
export function placeBeside(anchor: Edges, size: { width: number; height: number }, view: Edges): { left: number; top: number; covers: boolean } {
  const clampLeft = (left: number): number => Math.max(view.left + GAP, Math.min(left, view.right - GAP - size.width));
  const clampTop = (top: number): number => Math.max(view.top + GAP, Math.min(top, view.bottom - GAP - size.height));
  const below = anchor.bottom + GAP;
  const above = anchor.top - GAP - size.height;
  if (below === clampTop(below)) return { left: clampLeft(anchor.left), top: below, covers: false };
  if (above === clampTop(above)) return { left: clampLeft(anchor.left), top: above, covers: false };
  const beside = [anchor.left - GAP - size.width, anchor.right + GAP].find((left) => left === clampLeft(left));
  if (beside !== undefined) return { left: beside, top: clampTop(anchor.top), covers: false };
  return { left: clampLeft(anchor.left), top: clampTop(below), covers: true };
}
