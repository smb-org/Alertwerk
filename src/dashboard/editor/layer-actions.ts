import { orderLayersForEditor } from "../../editor";
import { prepareLayerCopy } from "./media-selection";
import type { EditorStore } from "./store";
import { changeMediaLayers } from "./voice-setting";

export function reorderLayer(store: EditorStore, sourceId: string, targetId: string): void {
  if (sourceId === targetId) return;
  store.actions.mutate((next) => {
    const ordered = orderLayersForEditor(next.layers);
    const sourceIndex = ordered.findIndex((layer) => layer.id === sourceId);
    const targetIndex = ordered.findIndex((layer) => layer.id === targetId);
    if (sourceIndex < 0 || targetIndex < 0) return;
    const [moving] = ordered.splice(sourceIndex, 1);
    ordered.splice(targetIndex, 0, moving!);
    ordered.forEach((layer, index) => { layer.z = ordered.length - index - 1; });
  });
}

export function duplicateLayer(store: EditorStore, layerId: string): void {
  const doc = store.getSnapshot().doc;
  const selected = doc?.layers.find((layer) => layer.id === layerId);
  if (!doc || !selected || doc.layers.length >= 24) return;
  const duplicate = prepareLayerCopy(selected);
  let index = doc.layers.length + 1;
  let id = `layer_${String(index)}`;
  while (doc.layers.some((layer) => layer.id === id)) { index += 1; id = `layer_${String(index)}`; }
  duplicate.id = id;
  duplicate.name = `${selected.name} Kopie`;
  duplicate.x += 2;
  duplicate.y += 2;
  duplicate.z = Math.max(...doc.layers.map((layer) => layer.z), -1) + 1;
  store.actions.mutate((next) => changeMediaLayers(next, () => { next.layers.push(duplicate); }));
  store.actions.setSelectedLayer(id);
}

export function removeLayer(store: EditorStore, layerId: string): void {
  const doc = store.getSnapshot().doc;
  if (!doc) return;
  const nextId = orderLayersForEditor(doc.layers).find((layer) => layer.id !== layerId)?.id ?? null;
  store.actions.mutate((next) => {
    next.layers = next.layers.filter((item) => item.id !== layerId);
    next.layers.sort((a, b) => a.z - b.z).forEach((layer, index) => { layer.z = index; });
  });
  store.actions.setSelectedLayer(nextId);
}
