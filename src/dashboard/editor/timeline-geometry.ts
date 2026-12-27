import type { LayerAnimation } from "../../shared/types";
import type { LayerWindow } from "../../shared/voice-order";
import type { VisibleSpan } from "./layer-state";

/**
 * Geometry of the timeline. Bars, line, symbols, playhead and pointer share one axis: the rectangle of
 * `.timeline-track-column`, without the margins beside it.
 */

/** Smallest width of an animation bar, so it can be grabbed. */
const BAR_MIN_PX = 8;
/** Both the playhead and the bars move in steps of this length. */
const STEP_MS = 50;

export interface TimelineAxis {
  left: number;
  width: number;
}

/** Place on the axis in percent of its width. */
export interface AxisSpan {
  left: number;
  width: number;
}

export interface TimelineBar extends AxisSpan {
  /** Half of the row when enter and exit would cover each other; `null` is the full height. */
  lane: "top" | "bottom" | null;
}

export interface LayerBars {
  visible: AxisSpan;
  enter: TimelineBar | null;
  exit: TimelineBar | null;
}

/** The axis in viewport pixels, or `null` while it has no width. `root` is any element around the timeline. */
export function timelineAxis(root: Element | null): TimelineAxis | null {
  const rect = root?.querySelector<HTMLElement>(".timeline-track-column")?.getBoundingClientRect();
  return rect && rect.width > 0 ? { left: rect.left, width: rect.width } : null;
}

/** Scene time under a pointer, within the scene and in steps. */
export function axisTime(axis: TimelineAxis, clientX: number, visibleMs: number): number {
  return snapTime((clientX - axis.left) / axis.width * visibleMs, visibleMs);
}

/** Time a pointer has covered on the axis, in steps. */
export function axisDelta(axis: TimelineAxis, fromX: number, toX: number, visibleMs: number): number {
  return Math.round((toX - fromX) / axis.width * visibleMs / STEP_MS) * STEP_MS;
}

export function snapTime(ms: number, visibleMs: number): number {
  return Math.max(0, Math.min(visibleMs, Math.round(ms / STEP_MS) * STEP_MS));
}

/** Position of a scene time in percent of the axis. */
export function axisPercent(ms: number, visibleMs: number): number {
  return Math.max(0, Math.min(100, ms / Math.max(1, visibleMs) * 100));
}

export function axisSpan(span: VisibleSpan, visibleMs: number): AxisSpan {
  const left = axisPercent(span.startMs, visibleMs);
  return { left, width: axisPercent(span.endMs, visibleMs) - left };
}

/**
 * Bars of one layer. Animation bars are clipped to `within` for display only: what reaches beyond is cut or moved in,
 * and they are at least `BAR_MIN_PX` wide where there is room for it. `within` is the visibility bar, except for the
 * speaking layer, whose animations run over the whole scene.
 */
export function layerBars(input: {
  visible: VisibleSpan; within: VisibleSpan; window: LayerWindow; enter: LayerAnimation; exit: LayerAnimation;
  visibleMs: number; axisPx: number;
}): LayerBars {
  const { window, visibleMs } = input;
  const bounds = axisSpan(input.within, visibleMs);
  const right = bounds.left + bounds.width;
  const minWidth = Math.min(bounds.width, input.axisPx > 0 ? BAR_MIN_PX / input.axisPx * 100 : 0);
  const place = (animation: LayerAnimation, fromMs: number): AxisSpan | null => {
    if (animation.type === "none" || animation.duration_ms === 0) return null;
    const inside = (ms: number): number => Math.max(bounds.left, Math.min(right, axisPercent(ms, visibleMs)));
    const start = inside(fromMs + animation.delay_ms);
    const width = Math.max(minWidth, inside(fromMs + animation.delay_ms + animation.duration_ms) - start);
    return { left: Math.min(start, right - width), width };
  };
  const enter = place(input.enter, window.startMs);
  // A layer that is gone before its exit begins has none to show.
  const leftUnseen = window.endMs !== null && window.endMs < visibleMs && window.endMs === window.exitStartMs;
  const exit = leftUnseen ? null : place(input.exit, window.exitStartMs ?? visibleMs);
  // Touching bars do not cover each other; the tolerance is for rounding only.
  const covered = enter !== null && exit !== null &&
    Math.min(enter.left + enter.width, exit.left + exit.width) - Math.max(enter.left, exit.left) > 1e-6;
  return {
    visible: axisSpan(input.visible, visibleMs),
    enter: enter && { ...enter, lane: covered ? "top" : null },
    exit: exit && { ...exit, lane: covered ? "bottom" : null }
  };
}
