import type { ClipLength } from "./media-trim";
import type { AlertDocument, ImageLayer, LayerAnimation, RenderState, ResolvedScene, SceneAfterVoice, SceneEarlyEnd, VideoLayer } from "./types";

export const MEDIA_LIST_MAX = 100;
export const EXACT_MIN_MS = 1_000;
export const EXACT_MAX_MS = 30_000;
export const EXACT_STILL_DEFAULT_MS = 6_000;
export const EXACT_START_WAIT_MS = 2_000;
/** Latest end with a start reserve. `sceneSpans` (voice-order.ts) repeats the value as a literal; change both together. */
export const EXACT_VISIBLE_MAX_MS = 56_000;
/** The voice waits for the fixed sound, but not longer than this. */
export const VOICE_START_MAX_MS = 4_000;
/**
 * Latest end of a scene with an order and no start reserve: 2 s before the deadline of 60 s. `sceneSpans`
 * (voice-order.ts) repeats the value as a literal; change both together.
 */
export const VOICE_ORDER_VISIBLE_MAX_MS = 58_000;
/** How long the overlay waits for a hanging voice or a late video. */
export const VOICE_ORDER_WAIT_MS = 2_000;

export type MediaKind = "image" | "video" | "audio";
export type ListMediaKind = "image" | "video";

export interface MediaChoice {
  layer_id: string;
  media_id: number;
  kind: ListMediaKind;
}

export function findMediaListLayer(doc: AlertDocument): VideoLayer | ImageLayer | null {
  for (const layer of doc.layers) {
    if ((layer.type === "video" || layer.type === "image") && layer.media_list) return layer;
  }
  return null;
}

/** First entry whose kind fits the layer type: video as soon as the list holds one, otherwise image. */
export function primaryMediaId(ids: readonly number[], kinds: ReadonlyMap<number, MediaKind>): number | null {
  const wanted: ListMediaKind = ids.some((id) => kinds.get(id) === "video") ? "video" : "image";
  for (const id of ids) {
    if (kinds.get(id) === wanted) return id;
  }
  return null;
}

export function defaultMediaChoice(doc: AlertDocument, kinds: ReadonlyMap<number, MediaKind>): MediaChoice | null {
  const layer = findMediaListLayer(doc);
  if (!layer) return null;
  const kind = kinds.get(layer.media_id);
  if (kind !== "video" && kind !== "image") return null;
  return { layer_id: layer.id, media_id: layer.media_id, kind };
}

function without<T extends object>(value: T, ...keys: string[]): Record<string, unknown> {
  const copy = { ...value } as Record<string, unknown>;
  for (const key of keys) delete copy[key];
  return copy;
}

/** Copy of the document with the chosen entry applied; the result never carries a `media_list`. */
export function applyMediaChoice(doc: AlertDocument, choice: MediaChoice | null): AlertDocument {
  const layers: AlertDocument["layers"] = [];
  const listLayer = findMediaListLayer(doc);
  for (const layer of doc.layers) {
    if (choice === null && layer === listLayer) continue;
    if (choice !== null && layer.id === choice.layer_id && (layer.type === "video" || layer.type === "image")) {
      const rest = without(layer, "media_list");
      if (choice.kind === "video") {
        layers.push((layer.type === "video"
          ? { ...rest, media_id: choice.media_id }
          : { ...rest, type: "video", media_id: choice.media_id, audio: false, loop: false }) as unknown as VideoLayer);
      } else {
        layers.push({ ...without(rest, "audio", "loop"), type: "image", media_id: choice.media_id } as unknown as ImageLayer);
      }
      continue;
    }
    if ((layer.type === "video" || layer.type === "image") && layer.media_list) {
      layers.push(without(layer, "media_list") as unknown as typeof layer);
    } else layers.push(layer);
  }
  return { ...doc, layers };
}

/**
 * Visible length in ms without `exact`: fixed, or the longest video that `state` shows, between the shortest and the
 * longest duration.
 */
export function resolveDuration(doc: AlertDocument, state: RenderState,
  mediaDurations?: ReadonlyMap<number, number>): number {
  if (doc.duration.mode === "fixed") return doc.duration.min_ms;
  const longestVideo = doc.layers
    .filter((layer): layer is VideoLayer => layer.type === "video" && layer.states.includes(state))
    .map((layer) => mediaDurations?.get(layer.media_id) ?? doc.duration.min_ms)
    .reduce((longest, duration) => Math.max(longest, duration), doc.duration.min_ms);
  return Math.min(doc.duration.max_ms, Math.max(doc.duration.min_ms, longestVideo));
}

/** Visible length in ms for `exact` durations, or undefined when the document does not use them. */
export function exactVisualMs(
  doc: AlertDocument,
  choice: MediaChoice | null,
  state: RenderState,
  durations: ReadonlyMap<number, number>
): number | undefined {
  return exactVisual(doc, choice, state, certainLengths(durations))?.ms;
}

/** Stored lengths as clip lengths that are certain. */
export function certainLengths(durations: ReadonlyMap<number, number>): Map<number, ClipLength> {
  const lengths = new Map<number, ClipLength>();
  for (const [id, ms] of durations) if (ms > 0) lengths.set(id, { state: "exact", ms });
  return lengths;
}

/**
 * Visible length for `exact` durations from the clip lengths (see `clipLength`), and whether the deciding video
 * may end earlier: it is `at_most` and not repeated (a repeated clip runs for its length in any case). A repeated
 * video ("wiederholen") of certain length below the still duration (`duration.min_ms`) counts with that duration.
 * With an uncertain end, `earlyEnd` names the deciding layers that may end early and the length the others need
 * (`min_ms`); the overlay ends the visible phase early only by these. Undefined when the document does not use
 * exact durations.
 */
export function exactVisual(
  doc: AlertDocument,
  choice: MediaChoice | null,
  state: RenderState,
  lengths: ReadonlyMap<number, ClipLength>
): { ms: number; uncertain: boolean; earlyEnd?: SceneEarlyEnd } | undefined {
  if (doc.duration.exact !== true || doc.duration.mode !== "media") return undefined;
  const stillMs = doc.duration.min_ms;
  const deciding: Array<{ layerId: string; ms: number; early: boolean }> = [];
  const consider = (layerId: string, id: number, loop: boolean): void => {
    const length = lengths.get(id);
    if (!length || length.state === "unknown" || length.ms <= 0) return;
    const ms = loop && length.state === "exact" && length.ms < stillMs ? stillMs : length.ms;
    deciding.push({ layerId, ms, early: length.state === "at_most" && !loop });
  };
  const list = findMediaListLayer(doc);
  if (list) {
    // A video chosen for an image layer plays without repeating (see `applyMediaChoice`).
    if (choice && choice.kind === "video" && list.states.includes(state)) consider(list.id, choice.media_id, list.type === "video" && list.loop);
  } else {
    for (const layer of doc.layers) {
      if (layer.type === "video" && layer.states.includes(state)) consider(layer.id, layer.media_id, layer.loop);
    }
  }
  const videoMs = Math.max(0, ...deciding.map((entry) => entry.ms));
  if (videoMs > 0) {
    // On a tie a video of certain length decides: it runs to the end in any case.
    const ms = Math.min(EXACT_MAX_MS, videoMs);
    const minMs = Math.min(EXACT_MAX_MS, Math.max(0, ...deciding.filter((entry) => !entry.early).map((entry) => entry.ms)));
    if (minMs >= ms) return { ms, uncertain: false };
    // A clip that is not longer than the certain ones cannot make the visible phase longer.
    const layers = deciding.filter((entry) => entry.early && entry.ms > minMs).map((entry) => entry.layerId);
    return { ms, uncertain: true, earlyEnd: { layers, min_ms: minMs } };
  }
  const sound = doc.sound_media_id !== null ? lengths.get(doc.sound_media_id) : undefined;
  const soundMs = sound && sound.state !== "unknown" && sound.ms > 0 ? sound.ms : 0;
  return { ms: Math.min(EXACT_MAX_MS, Math.max(stillMs, soundMs)), uncertain: false };
}

/** Longest exit animation of the layers with its delay; stored times of an exit without an animation do not count. */
export function longestExitMs(layers: ReadonlyArray<{ exit: Pick<LayerAnimation, "type" | "delay_ms" | "duration_ms"> }>): number {
  return Math.max(0, ...layers.map(({ exit }) => exit.type === "none" ? 0 : exit.delay_ms + exit.duration_ms));
}

export function exactDeadlineMs(visibleMs: number): number {
  return Math.min(60_000, visibleMs + 4_000);
}

/**
 * Deadline of a scene in ms. Exact durations follow the visible length. Otherwise it is counted from the
 * stored file lengths (`fileMs`, the longest of the alert's media) as before trimming existed, plus the start
 * reserve; a trim never shortens it. A scene with a start reserve gets at least what an exact duration gets
 * (`visible_ms` + reserve + 2 s): the overlay counts the deadline from receipt, the regular end from the start of
 * the clock. At most 60 s. A scene with an order after the voice has a rule of its own (`voiceOrderDeadlineMs`), one
 * with parts of speech (`voice_order`) always gets the 60 s.
 */
export function sceneDeadlineMs(
  scene: Pick<ResolvedScene, "visual_ms" | "visible_ms" | "tts" | "start_wait_ms" | "after_voice" | "voice_order" | "layers">,
  exact: boolean, fileMs: number): number {
  if (scene.voice_order) return 60_000;
  if (scene.after_voice) return voiceOrderDeadlineMs(scene, scene.after_voice);
  if (exact) return exactDeadlineMs(scene.visible_ms);
  const wait = scene.start_wait_ms ?? 0;
  const files = Math.max(scene.visual_ms, fileMs, 0) + (scene.tts?.ms ?? 0) + 2_000 + wait;
  return Math.min(60_000, scene.start_wait_ms === undefined ? files : Math.max(files, scene.visible_ms + wait + 2_000));
}

/**
 * Start reserve + latest regular end + 2 s, at most 60 s. The latest end covers a voice that hangs, a late video that
 * loads for long and, without late layers, a voice that fails: then every exit animation still plays.
 */
function voiceOrderDeadlineMs(scene: Pick<ResolvedScene, "visual_ms" | "tts" | "start_wait_ms" | "layers">, order: SceneAfterVoice): number {
  const late = scene.layers.some((layer) => layer.start === "after_voice");
  const latestEndMs = Math.max(order.min_visible_ms, scene.visual_ms, order.voice_end_ms + order.wait_ms + order.rest_ms,
    late ? 0 : (scene.tts?.start_ms ?? 0) + order.wait_ms + longestExitMs(scene.layers));
  return Math.min(60_000, (scene.start_wait_ms ?? 0) + latestEndMs + 2_000);
}
