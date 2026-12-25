import type { CompositionLayer } from "../../shared/types";

/** The two sides of a layer that can hang on the end of the voice. */
export type LayerEdge = "start" | "end";

export function isAnchored(layer: CompositionLayer, edge: LayerEdge): boolean {
  return edge === "start" ? layer.start === "after_voice" : layer.end === "with_voice";
}

/** The other side is anchored, so this one cannot be: the layer would never show. */
export function anchorLocked(layer: CompositionLayer, edge: LayerEdge): boolean {
  return isAnchored(layer, edge === "start" ? "end" : "start");
}

/**
 * Anchors a side to the voice or frees it; the default is never stored. Mutates the draft only, callers run it inside
 * `store.actions.mutate`. A locked side and the speaking layer stay as they are.
 */
export function setLayerAnchor(layer: CompositionLayer, edge: LayerEdge, anchored: boolean): void {
  if (layer.type === "speaking" || anchorLocked(layer, edge)) return;
  if (!anchored) delete layer[edge];
  else if (edge === "start") layer.start = "after_voice";
  else layer.end = "with_voice";
}
