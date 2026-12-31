import { stripInertMedia } from "../shared/compose";
import { isPersonalMediaCondition, readPersonalMedia } from "../shared/personal-media";
import type { TextImageSettings } from "../shared/text-image";
import { layerMedia } from "./changes/references";
import { isRecord } from "./helpers";

/** Format of the channel export (`GET /admin/c/<id>/export`) and the matching import. */
export const EXPORT_FORMAT = "alertwerk-channel-export";
export const EXPORT_VERSION = 2;
/**
 * The versions an import reads. Version 2 names every scene an alert is in, the first one too. In version 1 an alert was
 * in the first scene, and on there, unless the file says that it is off.
 */
export const IMPORT_VERSIONS: readonly unknown[] = [1, EXPORT_VERSION];
/** Upper bound for an import body: 100 alerts of 72 KiB each plus rules, lists and counters. */
export const IMPORT_MAX_BYTES = 8 * 1024 * 1024;

export const EXPORT_KEYS = ["format", "version", "rules", "overlays", "alerts", "lists", "counters", "webhook_targets",
  "media", "widgets", "settings"] as const;

export interface TransferResult { status: number; body: Record<string, unknown> }

function isPositiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

/** Media ids a single layer points to: its own id and every entry of its media list. */
function layerMediaIds(layer: Record<string, unknown>): number[] {
  const { own, listed } = layerMedia(layer);
  return [own, ...listed].filter(isPositiveInteger);
}

/** All media ids a composition document refers to (sound and layers). */
export function docMediaIds(doc: unknown): number[] {
  if (!isRecord(doc)) return [];
  const ids: number[] = isPositiveInteger(doc.sound_media_id) ? [doc.sound_media_id] : [];
  if (Array.isArray(doc.layers)) {
    for (const layer of doc.layers) if (isRecord(layer)) ids.push(...layerMediaIds(layer));
  }
  return ids;
}

/**
 * Rewrites the media ids of a composition document with `map` (export id to target id).
 * A reference without a target is cleared: the sound becomes `null`, a layer with such a media is dropped. A `media_id`
 * that does nothing is left out first, so it cannot cost its layer.
 */
export function remapDocMedia(doc: unknown, map: ReadonlyMap<number, number>): unknown {
  if (!isRecord(doc)) return doc;
  const out = structuredClone(stripInertMedia(doc) as Record<string, unknown>);
  if (isPositiveInteger(out.sound_media_id)) out.sound_media_id = map.get(out.sound_media_id) ?? null;
  if (Array.isArray(out.layers)) {
    out.layers = out.layers.flatMap((layer: unknown) => {
      if (!isRecord(layer)) return [layer];
      if (layerMediaIds(layer).some((id) => !map.has(id))) return [];
      if (isPositiveInteger(layer.media_id)) layer.media_id = map.get(layer.media_id)!;
      if (isRecord(layer.media_list) && Array.isArray(layer.media_list.ids)) {
        layer.media_list.ids = layer.media_list.ids.map((id: unknown) => isPositiveInteger(id) ? map.get(id)! : id);
      }
      return [layer];
    });
  }
  return out;
}

/**
 * Rewrites the media ids of the person table in `conditions` with `map` (export id to target id) and returns the ids
 * the table named. An id without a target is left out, its person stays. Only for conditions `validateRule` has passed:
 * anything else it would tidy up.
 */
export function remapPersonalMedia(conditions: unknown, map: ReadonlyMap<number, number>): number[] {
  if (!isRecord(conditions) || !Array.isArray(conditions.all)) return [];
  const table: unknown = conditions.all.find(isPersonalMediaCondition);
  if (!isRecord(table)) return [];
  const people = readPersonalMedia(conditions);
  table.value = { people: people.map((person) =>
    ({ ...person, media_ids: person.media_ids.flatMap((id) => map.get(id) ?? []) })) };
  return people.flatMap((person) => person.media_ids);
}

/**
 * The settings of a widget with the media ids of `map` (old id to new id). An id without a target leaves its item, and an
 * item without text goes with it; the widget may end up without any. Only for settings the kind has validated.
 */
export function remapWidgetMedia(kind: string, settings: Record<string, unknown>,
  map: ReadonlyMap<number, number>): Record<string, unknown> {
  if (kind !== "text_image") return settings;
  const items = (settings as unknown as TextImageSettings).items.map((item) =>
    ({ ...item, media_id: item.media_id === null ? null : map.get(item.media_id) ?? null }));
  return { ...settings, items: items.filter((item) => item.media_id !== null || item.text.trim() !== "") };
}

/** Applies `visit` to every action of a rule (always and per choice); `null` drops the action. */
export function mapRuleActions(rule: { always_actions: unknown; choices: unknown },
  visit: (action: Record<string, unknown>, path: string) => Record<string, unknown> | null): void {
  const mapList = (actions: unknown, path: string): unknown => Array.isArray(actions)
    ? actions.flatMap((action: unknown, index) => {
      if (!isRecord(action)) return [action];
      const next = visit(action, `${path}[${String(index)}]`);
      return next ? [next] : [];
    }) : actions;
  rule.always_actions = mapList(rule.always_actions, "always_actions");
  if (Array.isArray(rule.choices)) {
    rule.choices = rule.choices.map((choice: unknown, index) => isRecord(choice)
      ? { ...choice, actions: mapList(choice.actions, `choices[${String(index)}].actions`) } : choice);
  }
}
