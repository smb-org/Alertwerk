import type { ResolvedLayer, ResolvedScene } from "../../shared/types";
import type { LayerWindow } from "../../shared/voice-order";
import { sceneVoiceTimes } from "../../shared/voice-parts-plan";
import { overlayAnimationStyle } from "../../stage";

/** Time a layer is to be seen, in scene time. */
export interface VisibleSpan {
  startMs: number;
  endMs: number;
}

/** What the canvas shows of a layer at one point in time. */
export interface LayerState {
  visible: boolean;
  transform: string;
  opacity: number;
}

/**
 * The speaking layer shows during the voice, once per part of speech; every other layer during its window. Empty when
 * it never shows.
 */
export function visibleSpan(scene: ResolvedScene, layer: Pick<ResolvedLayer, "type">, window: LayerWindow | null): VisibleSpan[] {
  if (layer.type === "speaking") {
    const times = sceneVoiceTimes(scene);
    if (times) return times.parts.filter((part) => part !== null);
    return scene.tts ? [{ startMs: scene.tts.start_ms, endMs: Math.min(scene.visible_ms, scene.tts.start_ms + scene.tts.ms) }] : [];
  }
  return window ? [{ startMs: window.startMs, endMs: window.endMs ?? scene.visible_ms }] : [];
}

/** State of a layer at scene time `ms`, by the rules the overlay animates with. The end of the scene still shows it. */
export function layerStateAt(scene: ResolvedScene, layer: ResolvedLayer,
  window: LayerWindow | null, ms: number): LayerState {
  const hidden: LayerState = { visible: false, transform: "none", opacity: layer.opacity };
  const shown = visibleSpan(scene, layer, window)
    .some((span) => ms >= span.startMs && (ms < span.endMs || span.endMs >= scene.visible_ms));
  if (!window || !shown) return hidden;
  const { enter, exit } = layer;
  const exitStartMs = window.exitStartMs ?? scene.visible_ms;
  // An entrance that still waits when the voice ends does not come any more. A layer that waits for a fade or slide in
  // is then gone at once, like on the overlay.
  const dropped = layer.end === "with_voice" && enter.type !== "none" && window.startMs + enter.delay_ms >= exitStartMs;
  if (dropped && ms >= exitStartMs && enter.type !== "scale") return hidden;
  if (exit.type !== "none" && ms >= exitStartMs + exit.delay_ms) {
    const progress = clamp01((ms - exitStartMs - exit.delay_ms) / Math.max(1, exit.duration_ms));
    if (exit.type === "fade") return { visible: true, transform: "none", opacity: layer.opacity * (1 - progress) };
    if (exit.type === "scale") return { visible: true, transform: `scale(${String(1 - 0.2 * progress)})`, opacity: layer.opacity };
    return { visible: true, transform: slideTransform(layer, exit.from, progress), opacity: layer.opacity };
  }
  if (enter.type === "none") return { visible: true, transform: "none", opacity: layer.opacity };
  const enterMs = dropped ? Math.min(ms, exitStartMs) : ms;
  const progress = clamp01((enterMs - window.startMs - enter.delay_ms) / Math.max(1, enter.duration_ms));
  if (enter.type === "fade") return { visible: true, transform: "none", opacity: layer.opacity * progress };
  if (enter.type === "scale") return { visible: true, transform: `scale(${String(0.8 + 0.2 * progress)})`, opacity: layer.opacity };
  return { visible: true, opacity: layer.opacity,
    transform: progress <= 0 ? overlayAnimationStyle(enter, true, layer.opacity, layer).transform
      : progress >= 1 ? "none" : slideTransform(layer, enter.from, 1 - progress) };
}

/** `share` 0 is the place of the layer, 1 the edge of the stage. */
function slideTransform(layer: Pick<ResolvedLayer, "x" | "y" | "w" | "h">, from: string | undefined, share: number): string {
  const xRatio = 100 / Math.max(1, layer.w);
  const yRatio = 100 / Math.max(1, layer.h);
  const offsets: Record<string, [string, number]> = {
    left: ["X", -layer.x * xRatio], right: ["X", (100 - layer.x - layer.w) * xRatio],
    top: ["Y", -layer.y * yRatio], bottom: ["Y", (100 - layer.y - layer.h) * yRatio]
  };
  const [axis, offset] = offsets[from ?? "left"] ?? offsets.left!;
  return `translate${axis}(${String(offset * share)}%)`;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}
