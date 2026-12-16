import type { AlertDocument, ImageLayer, VideoLayer } from "./types";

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
