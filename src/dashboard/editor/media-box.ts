import type { CanvasSize } from "../../shared/types";

const START_X = 10;
const START_WIDTH = 40;
const MEDIA_ASPECT = 16 / 9;

/** Startbox für neue Video- und Bildebenen: auf der Fläche 16:9 (in Pixeln), ganz innerhalb ab x/y = 10. */
export function defaultMediaBox(canvas: CanvasSize): { w: number; h: number } {
  const heightPerWidth = canvas.w / canvas.h / MEDIA_ASPECT;
  if (!Number.isFinite(heightPerWidth) || heightPerWidth <= 0) return { w: START_WIDTH, h: START_WIDTH };
  const limit = 100 - START_X;
  const scale = Math.min(1, limit / Math.max(START_WIDTH, START_WIDTH * heightPerWidth));
  const w = Math.min(limit, Math.round(START_WIDTH * scale * 10) / 10);
  const h = Math.min(limit, Math.round(w * heightPerWidth * 10) / 10);
  return { w, h };
}
