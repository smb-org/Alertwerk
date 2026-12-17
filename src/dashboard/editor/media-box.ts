import type { CanvasSize } from "../../shared/types";

const START_X = 10;
const START_WIDTH = 40;
const MEDIA_ASPECT = 16 / 9;

/** Start box for new video and image layers: 16:9 in pixels on the surface, fully inside it from x/y = 10. */
export function defaultMediaBox(canvas: CanvasSize): { w: number; h: number } {
  const heightPerWidth = canvas.w / canvas.h / MEDIA_ASPECT;
  if (!Number.isFinite(heightPerWidth) || heightPerWidth <= 0) return { w: START_WIDTH, h: START_WIDTH };
  const limit = 100 - START_X;
  if (heightPerWidth < 1) {
    // Tall surfaces: the height is the small side, so round it first and derive the width from it.
    const h = Math.max(0.1, Math.round(START_WIDTH * heightPerWidth * 10) / 10);
    return { w: Math.min(100 - START_X, Math.round(h / heightPerWidth * 10) / 10), h };
  }
  const scale = Math.min(1, limit / Math.max(START_WIDTH, START_WIDTH * heightPerWidth));
  const w = Math.min(limit, Math.round(START_WIDTH * scale * 10) / 10);
  const h = Math.min(limit, Math.round(w * heightPerWidth * 10) / 10);
  return { w, h };
}
