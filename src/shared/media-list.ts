import type { ClipLength } from "./media-trim";
import type { AlertDocument, ImageLayer, RenderState, ResolvedScene, VideoLayer } from "./types";

export const MEDIA_LIST_MAX = 100;
export const EXACT_MIN_MS = 1_000;
export const EXACT_MAX_MS = 30_000;
export const EXACT_STILL_DEFAULT_MS = 6_000;
export const EXACT_START_WAIT_MS = 2_000;
export const EXACT_VISIBLE_MAX_MS = 56_000;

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

/** Visible length in ms for `exact` durations, or undefined when the document does not use them. */
export function exactVisualMs(
  doc: AlertDocument,
  choice: MediaChoice | null,
  state: RenderState,
  durations: ReadonlyMap<number, number>
): number | undefined {
  const lengths = new Map<number, ClipLength>();
  for (const [id, ms] of durations) if (ms > 0) lengths.set(id, { state: "exact", ms });
  return exactVisual(doc, choice, state, lengths)?.ms;
}

/**
 * Visible length for `exact` durations from the clip lengths (see `clipLength`), and whether the deciding video
 * may end earlier (`at_most`). A repeated video ("wiederholen") of certain length below the still duration
 * (`duration.min_ms`) counts with that duration. Undefined when the document does not use exact durations.
 */
export function exactVisual(
  doc: AlertDocument,
  choice: MediaChoice | null,
  state: RenderState,
  lengths: ReadonlyMap<number, ClipLength>
): { ms: number; uncertain: boolean } | undefined {
  if (doc.duration.exact !== true || doc.duration.mode !== "media") return undefined;
  const stillMs = doc.duration.min_ms;
  let videoMs = 0;
  let uncertain = false;
  const consider = (id: number, loop: boolean): void => {
    const length = lengths.get(id);
    if (!length || length.state === "unknown" || length.ms <= 0) return;
    const ms = loop && length.state === "exact" && length.ms < stillMs ? stillMs : length.ms;
    const atMost = length.state === "at_most";
    // On a tie a video of certain length decides: it runs to the end in any case.
    if (ms > videoMs) { videoMs = ms; uncertain = atMost; } else if (ms === videoMs) uncertain = uncertain && atMost;
  };
  const list = findMediaListLayer(doc);
  if (list) {
    // A video chosen for an image layer plays without repeating (see `applyMediaChoice`).
    if (choice && choice.kind === "video" && list.states.includes(state)) consider(choice.media_id, list.type === "video" && list.loop);
  } else {
    for (const layer of doc.layers) {
      if (layer.type === "video" && layer.states.includes(state)) consider(layer.media_id, layer.loop);
    }
  }
  if (videoMs > 0) return { ms: Math.min(EXACT_MAX_MS, videoMs), uncertain };
  const sound = doc.sound_media_id !== null ? lengths.get(doc.sound_media_id) : undefined;
  const soundMs = sound && sound.state !== "unknown" && sound.ms > 0 ? sound.ms : 0;
  return { ms: Math.min(EXACT_MAX_MS, Math.max(stillMs, soundMs)), uncertain: false };
}

export function exactDeadlineMs(visibleMs: number): number {
  return Math.min(60_000, visibleMs + 4_000);
}

/**
 * Deadline of a scene in ms. Exact durations follow the visible length. Otherwise it is counted from the
 * stored file lengths (`fileMs`, the longest of the alert's media) as before trimming existed, plus the start
 * reserve; a trim never shortens it. At most 60 s.
 */
export function sceneDeadlineMs(scene: Pick<ResolvedScene, "visual_ms" | "visible_ms" | "tts" | "start_wait_ms">,
  exact: boolean, fileMs: number): number {
  if (exact) return exactDeadlineMs(scene.visible_ms);
  return Math.min(60_000, Math.max(scene.visual_ms, fileMs, 0) + (scene.tts?.ms ?? 0) + 2_000 + (scene.start_wait_ms ?? 0));
}
