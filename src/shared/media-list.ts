import type { AlertDocument, ImageLayer, RenderState, VideoLayer } from "./types";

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
  if (doc.duration.exact !== true || doc.duration.mode !== "media") return undefined;
  const known = (id: number): number => {
    const ms = durations.get(id);
    return ms !== undefined && ms > 0 ? ms : 0;
  };
  let videoMs = 0;
  const list = findMediaListLayer(doc);
  if (list) {
    if (choice && choice.kind === "video" && list.states.includes(state)) videoMs = known(choice.media_id);
  } else {
    for (const layer of doc.layers) {
      if (layer.type === "video" && layer.states.includes(state)) videoMs = Math.max(videoMs, known(layer.media_id));
    }
  }
  if (videoMs > 0) return Math.min(EXACT_MAX_MS, videoMs);
  const soundMs = doc.sound_media_id !== null ? known(doc.sound_media_id) : 0;
  return Math.min(EXACT_MAX_MS, Math.max(doc.duration.min_ms, soundMs));
}

export function exactDeadlineMs(visibleMs: number): number {
  return Math.min(60_000, visibleMs + 4_000);
}
