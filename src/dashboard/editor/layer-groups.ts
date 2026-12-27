import { orderLayersForEditor } from "../../editor";
import type { AlertDocument } from "../../shared/types";

/**
 * How a layer is chosen: `pick` takes it with its group, `toggle` adds or removes both, `single` takes only the layer,
 * `switch` changes between the group and the single layer (keyboard).
 */
export type SelectMode = "pick" | "toggle" | "single" | "switch";

/** The layer with all members of its group; the layer itself comes last, the list scrolls to that one. */
export function layerUnit(doc: AlertDocument, id: string): string[] {
  const group = doc.layers.find((layer) => layer.id === id)?.group;
  const others = group === undefined ? [] : doc.layers.filter((layer) => layer.group === group && layer.id !== id);
  return [...others.map((layer) => layer.id), id];
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

export function nextSelection(doc: AlertDocument, selected: readonly string[], id: string, mode: SelectMode): string[] {
  const unit = layerUnit(doc, id);
  if (mode === "single") return [id];
  if (mode === "switch") return sameIds(selected, unit) ? [id] : unit;
  // Whoever has gone into a group stays there while using the same layer.
  if (mode === "pick") return sameIds(selected, [id]) ? [id] : unit;
  if (!selected.includes(id)) return [...selected.filter((item) => !unit.includes(item)), ...unit];
  return selected.filter((item) => !unit.includes(item));
}

/** The selection is one whole group and nothing else. */
export function isWholeGroup(doc: AlertDocument, ids: readonly string[]): boolean {
  return ids.length > 1 && sameIds(ids, layerUnit(doc, ids[0]!));
}

export function hasGroup(doc: AlertDocument, ids: readonly string[]): boolean {
  return doc.layers.some((layer) => layer.group !== undefined && ids.includes(layer.id));
}

/** Numbers for the groups in the order of the layer list; the stored name says nothing to a person. */
export function groupNumbers(doc: AlertDocument): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const { group } of orderLayersForEditor(doc.layers)) {
    if (group !== undefined && !numbers.has(group)) numbers.set(group, numbers.size + 1);
  }
  return numbers;
}

export function newGroupId(taken: ReadonlySet<string | undefined>): string {
  let index = 1;
  while (taken.has(`group_${String(index)}`)) index += 1;
  return `group_${String(index)}`;
}

/** Puts the layers into one new group. Mutates the draft, like the two below. */
export function setGroup(doc: AlertDocument, ids: readonly string[]): void {
  const group = newGroupId(new Set(doc.layers.map((layer) => layer.group)));
  for (const layer of doc.layers) if (ids.includes(layer.id)) layer.group = group;
}

/** Dissolves every group that has one of the layers. */
export function dissolveGroups(doc: AlertDocument, ids: readonly string[]): void {
  const groups = new Set(doc.layers.filter((layer) => ids.includes(layer.id)).map((layer) => layer.group));
  for (const layer of doc.layers) if (groups.has(layer.group)) delete layer.group;
}

/** A group needs two members. */
export function dropSingleGroups(doc: AlertDocument): void {
  const counts = new Map<string, number>();
  for (const { group } of doc.layers) if (group !== undefined) counts.set(group, (counts.get(group) ?? 0) + 1);
  for (const layer of doc.layers) if (layer.group !== undefined && counts.get(layer.group) === 1) delete layer.group;
}

export function selectionTitle(doc: AlertDocument, ids: readonly string[]): string {
  const count = `${String(ids.length)} Ebenen gewählt`;
  const group = isWholeGroup(doc, ids) ? doc.layers.find((layer) => layer.id === ids[0])?.group : undefined;
  return group === undefined ? count : `Gruppe ${String(groupNumbers(doc).get(group))} · ${count}`;
}

/** Why the layers can be neither moved nor deleted. One locked layer holds all of them, so that the distances stay. */
export function lockReason(doc: AlertDocument, ids: readonly string[], lockedLayers: ReadonlySet<string>): string | null {
  const locked = doc.layers.filter((layer) => ids.includes(layer.id) && lockedLayers.has(layer.id));
  if (locked.length === 0) return null;
  const who = locked.length === 1 ? `„${locked[0]!.name}“ ist` : `${String(locked.length)} Ebenen sind`;
  return ids.length === 1 ? `${who} gesperrt und lässt sich nicht verschieben oder löschen.`
    : `${who} gesperrt: Die Auswahl lässt sich nicht verschieben oder löschen.`;
}
