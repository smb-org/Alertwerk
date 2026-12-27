import { moveTogether, orderLayersForEditor } from "../../editor";
import { validateComposition } from "../../shared/compose";
import type { AlertDocument, CompositionLayer } from "../../shared/types";
import { toast } from "../shell/toast";
import { dissolveGroups, hasGroup, isWholeGroup, layerUnit, lockReason, newGroupId, nextSelection, setGroup, type SelectMode } from "./layer-groups";
import { prepareLayerCopy } from "./media-selection";
import type { EditorStore } from "./store";
import { changeMediaLayers } from "./voice-setting";

const MAX_LAYERS = 24;
const MAX_VIDEOS = 4;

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

/** With Shift, Ctrl or Cmd a click adds a layer to the selection or takes it out. */
export function addsToSelection(event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean {
  return event.shiftKey || event.ctrlKey || event.metaKey;
}

export function selectLayer(store: EditorStore, layerId: string, mode: SelectMode): void {
  const { doc, selectedLayerIds } = store.getSnapshot();
  if (doc) store.actions.setSelectedLayers(nextSelection(doc, selectedLayerIds, layerId, mode));
}

/** Says why locked layers stay; `false` if none of them is locked. */
export function refuseLocked(store: EditorStore, ids: readonly string[]): boolean {
  const { doc, lockedLayers } = store.getSnapshot();
  const reason = doc && lockReason(doc, ids, lockedLayers);
  if (reason) toast(reason, "hint");
  return Boolean(reason);
}

/** The step of an arrow key in percent, or `null` for another key. */
export function arrowStep(event: { key: string; shiftKey: boolean }): { dx: number; dy: number } | null {
  const step = event.shiftKey ? 5 : 0.5;
  if (event.key === "ArrowLeft") return { dx: -step, dy: 0 };
  if (event.key === "ArrowRight") return { dx: step, dy: 0 };
  if (event.key === "ArrowUp") return { dx: 0, dy: -step };
  return event.key === "ArrowDown" ? { dx: 0, dy: step } : null;
}

/** What the keys act on at a layer: the whole selection if the layer is in it, otherwise the layer with its group. */
export function affectedLayers(store: EditorStore, layerId: string): readonly string[] {
  const { doc, selectedLayerIds } = store.getSnapshot();
  return selectedLayerIds.includes(layerId) || !doc ? selectedLayerIds : layerUnit(doc, layerId);
}

export function moveLayers(store: EditorStore, ids: readonly string[], { dx, dy }: { dx: number; dy: number }): void {
  if (refuseLocked(store, ids)) return;
  store.actions.mutate((next) => {
    const layers = next.layers.filter((layer) => ids.includes(layer.id));
    moveTogether(layers, dx, dy).forEach((geometry, index) => { Object.assign(layers[index]!, geometry); });
  });
}

/** The limit of the whole document that the copies would break, or `null`. */
function copyLimit(doc: AlertDocument, copies: readonly CompositionLayer[]): string | null {
  if (doc.layers.length + copies.length > MAX_LAYERS) return `Maximal ${String(MAX_LAYERS)} Ebenen sind erlaubt.`;
  const videos = (layers: readonly CompositionLayer[]): number => layers.filter((layer) => layer.type === "video").length;
  if (videos(copies) > 0 && videos(doc.layers) + videos(copies) > MAX_VIDEOS) return `Maximal ${String(MAX_VIDEOS)} Videoebenen sind erlaubt.`;
  const { errors } = validateComposition({ ...doc, layers: [...doc.layers, ...copies] });
  return errors.some((issue) => issue.code === "document_too_large") ? "Der Alert wäre mit der Kopie zu groß." : null;
}

export function duplicateLayers(store: EditorStore, ids: readonly string[]): void {
  const doc = store.getSnapshot().doc;
  const originals = doc?.layers.filter((layer) => ids.includes(layer.id)).sort((a, b) => a.z - b.z) ?? [];
  if (!doc || originals.length === 0) return;
  const taken = new Set(doc.layers.map((layer) => layer.id));
  const takenGroups = new Set(doc.layers.map((layer) => layer.group));
  const groups = new Map<string, string>();
  const top = Math.max(...doc.layers.map((layer) => layer.z), -1);
  let number = doc.layers.length + 1;
  const places = moveTogether(originals, 2, 2);
  const copyIds = new Map<string, string>();
  const copies = originals.map((original, index) => {
    const copy = Object.assign(prepareLayerCopy(original), places[index]);
    while (taken.has(`layer_${String(number)}`)) number += 1;
    copy.id = `layer_${String(number)}`;
    taken.add(copy.id);
    copyIds.set(original.id, copy.id);
    copy.name = `${original.name} Kopie`;
    copy.z = top + 1 + index;
    if (original.group !== undefined) {
      // A copy never joins the group of its original; without a second member the new group goes away again.
      if (!groups.has(original.group)) {
        const group = newGroupId(takenGroups);
        takenGroups.add(group);
        groups.set(original.group, group);
      }
      copy.group = groups.get(original.group);
    }
    return copy;
  });
  const limit = copyLimit(doc, copies);
  if (limit) {
    toast(`${limit} Es wurde nichts dupliziert.`, "error");
    return;
  }
  store.actions.mutate((next) => changeMediaLayers(next, () => { next.layers.push(...copies); }));
  store.actions.setSelectedLayers(ids.flatMap((id) => copyIds.get(id) ?? []));
}

/** Deletes all of the layers in one step, or none if one of them is locked. */
export function removeLayers(store: EditorStore, ids: readonly string[]): boolean {
  const doc = store.getSnapshot().doc;
  if (!doc?.layers.some((layer) => ids.includes(layer.id)) || refuseLocked(store, ids)) return false;
  store.actions.mutate((next) => {
    next.layers = next.layers.filter((item) => !ids.includes(item.id));
    next.layers.sort((a, b) => a.z - b.z).forEach((layer, index) => { layer.z = index; });
  });
  const left = store.getSnapshot().doc!;
  const nextId = orderLayersForEditor(left.layers)[0]?.id;
  store.actions.setSelectedLayers(nextId === undefined ? [] : layerUnit(left, nextId));
  return true;
}

export function groupSelection(store: EditorStore): void {
  const { doc, selectedLayerIds } = store.getSnapshot();
  if (!doc) return;
  if (selectedLayerIds.length < 2) toast("Zum Gruppieren mindestens zwei Ebenen wählen.", "hint");
  else if (!isWholeGroup(doc, selectedLayerIds)) store.actions.mutate((next) => setGroup(next, selectedLayerIds));
}

export function ungroupSelection(store: EditorStore): void {
  const { doc, selectedLayerIds } = store.getSnapshot();
  if (doc && hasGroup(doc, selectedLayerIds)) store.actions.mutate((next) => dissolveGroups(next, selectedLayerIds));
}
