import {
  EXACT_MAX_MS, EXACT_MIN_MS, EXACT_STILL_DEFAULT_MS, MEDIA_LIST_MAX, primaryMediaId,
  type ListMediaKind, type MediaKind
} from "../../shared/media-list";
import type { AlertDocument, CompositionLayer, ImageLayer, VideoLayer } from "../../shared/types";
import { isAnchored } from "./layer-order";
import type { EditorMedia } from "./preview";
import { changeMediaLayers, readVoiceSetting } from "./voice-setting";

type MediaLayer = VideoLayer | ImageLayer;

function isMediaLayer(layer: CompositionLayer | undefined): layer is MediaLayer {
  return layer?.type === "video" || layer?.type === "image";
}

/** Entries of the layer's list, or its single medium; empty while nothing is chosen (`media_id` 0). */
export function selectedMediaIds(layer: CompositionLayer): number[] {
  if (!isMediaLayer(layer)) return [];
  if (layer.media_list) return [...layer.media_list.ids];
  return layer.media_id > 0 ? [layer.media_id] : [];
}

/** The other layer that already holds a list, if any. Only one layer per alert may have one. */
export function otherListLayer(doc: AlertDocument, layerId: string): CompositionLayer | null {
  return doc.layers.find((layer) => layer.id !== layerId && isMediaLayer(layer) && layer.media_list !== undefined) ?? null;
}

export function hasAudibleVideo(doc: AlertDocument, exceptLayerId?: string): boolean {
  return doc.layers.some((layer) => layer.type === "video" && layer.id !== exceptLayerId && layer.audio);
}

/** A spoken part runs „Zum Video“ and a video has sound; with mixed starts a video with sound that starts at once. */
export function speaksOverVideo(doc: AlertDocument): boolean {
  const { order } = readVoiceSetting(doc);
  if (!order) return doc.layers.some((layer) => layer.type === "video" && layer.audio && !isAnchored(layer, "start"));
  return hasAudibleVideo(doc) && (order.announcement === "with" || (doc.tts.read_user_text && order.message === "with"));
}

function setType(doc: AlertDocument, layer: MediaLayer, type: ListMediaKind): void {
  if (layer.type === type) return;
  const loose = layer as unknown as Record<string, unknown>;
  if (type === "video") {
    const audible = !hasAudibleVideo(doc, layer.id);
    loose.type = "video";
    loose.audio = audible;
    loose.loop = false;
  } else {
    loose.type = "image";
    delete loose.audio;
    delete loose.loop;
  }
}

/**
 * Applies the ticked media to a layer. Mutates the draft only; callers run it inside `store.actions.mutate`.
 * - none: `media_id` 0, no list (saving is blocked until something is chosen)
 * - exactly one existing image or video: plain `media_id`, no list
 * - otherwise: a list; entries that no longer exist stay until unticked but decide neither type nor `media_id`
 * Audio entries are dropped. A second list in the same alert is refused (the call changes nothing). The start of the
 * layer follows `changeMediaLayers`.
 */
export function setLayerMedia(doc: AlertDocument, layerId: string, ids: readonly number[], media: readonly EditorMedia[]): void {
  const layer = doc.layers.find((item) => item.id === layerId);
  if (!isMediaLayer(layer)) return;
  const audio = new Set(media.filter((item) => item.kind === "audio").map((item) => item.id));
  const unique = [...new Set(ids)].filter((id) => !audio.has(id)).slice(0, MEDIA_LIST_MAX);
  const kinds = new Map<number, MediaKind>();
  for (const item of media) if (item.kind === "image" || item.kind === "video") kinds.set(item.id, item.kind);
  const single = unique.length === 1 && kinds.has(unique[0]!);
  if (unique.length > 0 && !single && otherListLayer(doc, layerId)) return;
  changeMediaLayers(doc, () => applyMedia(doc, layerId, unique, kinds));
}

function applyMedia(doc: AlertDocument, layerId: string, unique: number[], kinds: ReadonlyMap<number, MediaKind>): void {
  const layer = doc.layers.find((item) => item.id === layerId);
  if (!isMediaLayer(layer)) return;
  const hadList = layer.media_list !== undefined;
  if (unique.length === 0) {
    layer.media_id = 0;
    delete layer.media_list;
    return;
  }
  if (unique.length === 1 && kinds.has(unique[0]!)) {
    layer.media_id = unique[0]!;
    delete layer.media_list;
    setType(doc, layer, kinds.get(unique[0]!) as ListMediaKind);
    return;
  }
  layer.media_list = { ids: unique };
  const primary = primaryMediaId(unique, kinds);
  if (primary !== null) {
    layer.media_id = primary;
    setType(doc, layer, unique.some((id) => kinds.get(id) === "video") ? "video" : "image");
  }
  if (!hadList && doc.duration.exact !== true) {
    doc.duration = { mode: "media", min_ms: EXACT_STILL_DEFAULT_MS, max_ms: EXACT_MAX_MS, exact: true };
  }
}

/** The three choices of „Dauer“: `media` is the exact length of the medium, `bounds` keeps minimum and maximum. */
export type DurationChoice = "media" | "bounds" | "fixed";
export function setDurationChoice(doc: AlertDocument, choice: DurationChoice): void {
  if (choice === "media") doc.duration.exact = true;
  else if (choice === "bounds") delete doc.duration.exact;
  setDurationMode(doc, choice === "fixed" ? "fixed" : "media");
}

/** Duration mode switch; with `exact` it keeps the stored values valid in both modes. */
export function setDurationMode(doc: AlertDocument, mode: "media" | "fixed"): void {
  doc.duration.mode = mode;
  if (doc.duration.exact !== true) return;
  if (mode === "fixed") doc.duration.max_ms = doc.duration.min_ms;
  else {
    doc.duration.min_ms = Math.min(EXACT_MAX_MS, Math.max(EXACT_MIN_MS, doc.duration.min_ms));
    doc.duration.max_ms = EXACT_MAX_MS;
  }
}

/** Layer for "duplicate": muted if it was audible, never a second list or a second main text; the original keeps them. */
export function prepareLayerCopy(layer: CompositionLayer): CompositionLayer {
  const copy = structuredClone(layer);
  if (copy.type === "video") copy.audio = false;
  if (copy.type === "text") copy.role = null;
  if (copy.type === "video" || copy.type === "image") delete copy.media_list;
  return copy;
}
