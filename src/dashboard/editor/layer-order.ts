import type { AlertDocument, CompositionLayer } from "../../shared/types";
import { videoEdges } from "./voice-setting";

/** The two sides of a layer that can hang on the end of the voice. */
export type LayerEdge = "start" | "end";

export const EDGE_TEXTS: Record<LayerEdge, { side: string; free: string; anchored: string }> = {
  start: { side: "Start", free: "Sofort", anchored: "Am Sprachende" },
  end: { side: "Ende", free: "Am Ende des Alerts", anchored: "Am Sprachende" }
};

/** What „Sprachende“ means, in the words of the timeline. */
export const VOICE_END_HINT = "Sprachende: wenn die Stimme fertig ist, in der Zeitleiste die gestrichelte Linie.";

/** Why a side of „das Video“ cannot be changed at the layer. */
export const VIDEO_EDGE_HINT = "Richtet sich nach Alert → Sprachausgabe.";

export function isAnchored(layer: CompositionLayer, edge: LayerEdge): boolean {
  return edge === "start" ? layer.start === "after_voice" : layer.end === "with_voice";
}

/** The other side is anchored, so this one cannot be: the layer would never show. */
export function anchorLocked(layer: CompositionLayer, edge: LayerEdge): boolean {
  return isAnchored(layer, edge === "start" ? "end" : "start");
}

export interface LayerEdgeState {
  anchored: boolean;
  /** What applies, in words. */
  label: string;
  /** `video`: the alert decides, see `VIDEO_EDGE_HINT`; `other`: the other side is anchored. */
  locked: "video" | "other" | null;
}

/** What applies at a side of a layer. At a video that is the setting of the alert, not a stored anchor beside it. */
export function layerEdgeState(doc: AlertDocument, layer: CompositionLayer, edge: LayerEdge): LayerEdgeState {
  const texts = EDGE_TEXTS[edge];
  const video = videoEdges(doc, layer);
  if (!video) {
    const anchored = isAnchored(layer, edge);
    return { anchored, label: anchored ? texts.anchored : texts.free, locked: anchorLocked(layer, edge) ? "other" : null };
  }
  if (edge === "start") return { anchored: video.start !== null, label: video.start ?? texts.free, locked: "video" };
  const anchored = video.end !== undefined;
  return { anchored, label: anchored ? texts.anchored : texts.free, locked: video.endFree ? null : "video" };
}

/**
 * Anchors a side to the voice or frees it; the default is never stored. Mutates the draft only, callers run it inside
 * `store.actions.mutate`. A locked side and the speaking layer stay as they are.
 */
export function setLayerAnchor(doc: AlertDocument, layer: CompositionLayer, edge: LayerEdge, anchored: boolean): void {
  if (layer.type === "speaking" || layerEdgeState(doc, layer, edge).locked) return;
  if (!anchored) delete layer[edge];
  else if (edge === "start") layer.start = "after_voice";
  else layer.end = "with_voice";
}
