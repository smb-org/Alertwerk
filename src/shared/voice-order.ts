/**
 * Order within an alert: layers that start after the voice (`start: "after_voice"`) or end with it
 * (`end: "with_voice"`). `voiceOrderLengths` gives the lengths the scene is planned with; the other functions decide
 * the times of a playing scene.
 *
 * `overlayTiming`, `lateWaitUntil` and `voiceTransition` are self-contained on purpose: they are copied into the
 * overlay script with `toString()`. No module constants and no calls to other functions of a module.
 */
import {
  EXACT_MAX_MS, exactVisual, longestExitMs, resolveDuration, type MediaChoice
} from "./media-list";
import type { ClipLength } from "./media-trim";
import type { AlertDocument, CompositionLayer, LayerAnimation, RenderState, ResolvedScene, SceneAfterVoice } from "./types";

export interface VoiceOrderInput {
  /** Document with the media choice applied. */
  doc: AlertDocument;
  /** The choice itself: its layer alone decides the length of its group. */
  choice: MediaChoice | null;
  state: RenderState;
  /** Layers the resolved scene shows; the others belong to no group. */
  layerIds: ReadonlySet<string>;
  /** Lengths of videos and the fixed sound by media id. */
  lengths: ReadonlyMap<number, ClipLength>;
  /** Length of the same alert without a voice. */
  visualMs: number;
}

export interface VoiceOrderLengths {
  /** The scene lasts at least this long from its start. */
  min_visible_ms: number;
  /** What follows after the voice. */
  rest_ms: number;
  /** The scene has layers that start after the voice. */
  late: boolean;
}

/** Lengths of a scene with a voice, or `null` when no layer it shows carries one of the two fields. */
export function voiceOrderLengths(input: VoiceOrderInput): VoiceOrderLengths | null {
  const layers = input.doc.layers.filter((layer) => input.layerIds.has(layer.id));
  const late = layers.filter((layer) => layer.start === "after_voice");
  const withVoice = layers.filter((layer) => layer.end === "with_voice");
  if (late.length > 0) {
    return { min_visible_ms: minVisibleBesideLate(input, layers), rest_ms: groupLength(input, late), late: true };
  }
  if (withVoice.length === 0) return null;
  // Nothing but the speaking layer would stay after the voice, and it shows only during the voice.
  if (layers.every((layer) => layer.end === "with_voice" || layer.type === "speaking")) {
    return { min_visible_ms: 0, rest_ms: longestExitMs(withVoice), late: false };
  }
  return { min_visible_ms: input.visualMs, rest_ms: 2_000, late: false };
}

/** What the layers that run from the start to the end need when others start after the voice. */
function minVisibleBesideLate(input: VoiceOrderInput, layers: CompositionLayer[]): number {
  const { doc, lengths } = input;
  if (doc.duration.mode === "fixed") return 0;
  const throughout = layers.filter((layer) => layer.start === undefined && layer.end === undefined);
  if (throughout.some((layer) => layer.type === "video")) return groupLength(input, throughout);
  if (doc.duration.exact !== true || doc.sound_media_id === null || layers.some((layer) => layer.type === "video")) return 0;
  const sound = lengths.get(doc.sound_media_id);
  return sound && sound.state !== "unknown" ? Math.min(EXACT_MAX_MS, sound.ms) : 0;
}

/** Length of a group by the duration setting: as an alert with only these layers and no sound would have. */
export function groupLength(input: VoiceOrderInput, group: CompositionLayer[]): number {
  const chosen = group.filter((layer) => layer.id === input.choice?.layer_id);
  const doc: AlertDocument = { ...input.doc, sound_media_id: null, layers: chosen.length > 0 ? chosen : group };
  const durations = new Map<number, number>();
  for (const [id, length] of input.lengths) if (length.state !== "unknown") durations.set(id, length.ms);
  return exactVisual(doc, null, input.state, input.lengths)?.ms ?? resolveDuration(doc, input.state, durations);
}

/**
 * Common exit window at the end of the visible phase. It starts at `notBeforeMs` at the earliest (the transition of a
 * scene with an order); a longer exit is then cut off at the end.
 */
export function overlayTiming(visibleMs: number, exits: Array<Pick<LayerAnimation, "delay_ms" | "duration_ms">>, notBeforeMs = 0): {
  visibleMs: number; exitWindowMs: number; exitStartMs: number;
} {
  const exitWindowMs = exits.reduce((maximum, exit) => Math.max(maximum, exit.delay_ms + exit.duration_ms), 0);
  return {
    visibleMs,
    exitWindowMs,
    exitStartMs: Math.max(notBeforeMs, visibleMs - exitWindowMs)
  };
}

/**
 * Asked when the voice is completed: until when the late layers may wait for their videos, or `null` when less than
 * 1 s is left for them; then they drop out and nothing waits. `limitMs` is the latest regular end in scene time.
 */
export function lateWaitUntil(input: { order: SceneAfterVoice; completedMs: number; limitMs: number }): number | null {
  const { order, completedMs, limitMs } = input;
  if (limitMs - completedMs < 1_000) return null;
  return Math.min(completedMs + order.wait_ms, order.voice_end_ms + order.wait_ms, limitMs - 1_000);
}

/**
 * Asked at the transition: the end of the scene, and whether the late layers play. `visualMs` is the length without a
 * voice, `exitMs` the longest exit animation of all layers; both count only after a failed voice.
 */
export function voiceTransition(input: {
  order: SceneAfterVoice; visualMs: number; result: "spoken" | "failed"; transitionMs: number; limitMs: number;
  hasLate: boolean; exitMs: number;
}): { endMs: number; playLate: boolean } {
  const { order, transitionMs, limitMs, hasLate } = input;
  const playLate = hasLate && limitMs - transitionMs >= 1_000;
  let endMs: number;
  if (hasLate && !playLate) endMs = Math.max(transitionMs, order.min_visible_ms);
  else if (input.result === "spoken") endMs = Math.max(transitionMs + order.rest_ms, order.min_visible_ms);
  else endMs = Math.max(transitionMs + (hasLate ? order.rest_ms : input.exitMs), order.min_visible_ms, input.visualMs);
  return { endMs: Math.min(limitMs, endMs), playLate };
}

/** Time a layer is on stage, in scene time; `null` for an edge that is not certain yet. */
export interface LayerWindow {
  startMs: number;
  /** Start of the exit window, without the exit delay of the layer. */
  exitStartMs: number | null;
  endMs: number | null;
}

/**
 * Whether the entrance of a layer still waits when the layer leaves with the voice. It does not come any more then, like
 * in `leaveWithVoice` of the overlay.
 */
export function entranceDropped(enter: LayerAnimation, startMs: number, leaveMs: number): boolean {
  return enter.type !== "none" && startMs + enter.delay_ms >= leaveMs;
}

/**
 * Window of a layer that ends with the voice. One that still waits to fade or slide in is gone at once, without an exit;
 * one that scales in is already to be seen and leaves with its exit.
 */
export function leavingWindow({ enter, exit }: Pick<CompositionLayer, "enter" | "exit">, leaveMs: number, visibleMs: number): LayerWindow {
  const unseen = enter.type !== "scale" && entranceDropped(enter, 0, leaveMs);
  const exitEndMs = leaveMs + (unseen ? 0 : exit.delay_ms + exit.duration_ms);
  return { startMs: 0, exitStartMs: leaveMs, endMs: Math.min(visibleMs, exitEndMs) };
}

/** Planned window of every layer by id; `null` for a late layer that drops out because no time is left for it. */
export function sceneSpans(
  scene: Pick<ResolvedScene, "visible_ms" | "start_wait_ms" | "after_voice" | "layers">,
  timing: typeof overlayTiming
): Map<string, LayerWindow | null> {
  const order = scene.after_voice;
  // Without a block there is no transition and every layer shares the exit window.
  const transitionMs = order ? Math.min(order.voice_end_ms, scene.visible_ms) : 0;
  // Literals: `VOICE_ORDER_VISIBLE_MAX_MS` and `EXACT_VISIBLE_MAX_MS` (media-list.ts) hold the same values; change
  // them together.
  const limitMs = scene.start_wait_ms === undefined ? 58_000 : 56_000;
  const playLate = order !== undefined && limitMs - order.voice_end_ms >= 1_000;
  const spans = new Map<string, LayerWindow | null>();
  const exits: LayerAnimation[] = [];
  for (const layer of scene.layers) {
    if (order && layer.end === "with_voice") continue;
    if (order && layer.start === "after_voice" && !playLate) continue;
    exits.push(layer.exit);
  }
  const { exitStartMs } = timing(scene.visible_ms, exits, transitionMs);
  for (const layer of scene.layers) {
    if (order && layer.end === "with_voice") spans.set(layer.id, leavingWindow(layer, transitionMs, scene.visible_ms));
    else if (order && layer.start === "after_voice") {
      spans.set(layer.id, playLate ? { startMs: transitionMs, exitStartMs, endMs: scene.visible_ms } : null);
    } else spans.set(layer.id, { startMs: 0, exitStartMs, endMs: scene.visible_ms });
  }
  return spans;
}
