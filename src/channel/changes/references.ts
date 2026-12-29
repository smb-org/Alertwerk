import { showsNoMedia } from "../../shared/compose";
import { readPersonalMedia } from "../../shared/personal-media";
import { isRecord } from "../helpers";

export type ReferenceKind = "alert" | "fallback_alert" | "list" | "counter" | "media";

/** How often a record points to each target. A counter is known by its name, everything else by its id. */
export type ReferenceCounts = ReadonlyMap<ReferenceKind, ReadonlyMap<number | string, number>>;

class Counts extends Map<ReferenceKind, Map<number | string, number>> {
  add(kind: ReferenceKind, id: unknown): void {
    if (typeof id !== "string" && !(Number.isSafeInteger(id) && (id as number) > 0)) return;
    const ids = this.get(kind) ?? new Map<number | string, number>();
    ids.set(id as number | string, (ids.get(id as number | string) ?? 0) + 1);
    this.set(kind, ids);
  }
}

/**
 * What a rule points to. Null if `conditions.all`, `always_actions`, `choices` or the actions of a variant are not the
 * list they should be, so nobody can tell what the rule pointed to. A single unreadable condition or action inside
 * such a list is skipped.
 */
export function ruleReferences(rule: { conditions?: unknown; always_actions?: unknown; choices?: unknown }):
  ReferenceCounts | null {
  const { conditions, always_actions: always, choices } = rule;
  if (!isRecord(conditions) || !Array.isArray(conditions.all) || !Array.isArray(always) || !Array.isArray(choices)) return null;
  const counts = new Counts();
  for (const condition of conditions.all as unknown[]) {
    if (isRecord(condition) && (condition.op === "in_list" || condition.op === "not_in_list") && isRecord(condition.value)) {
      counts.add("list", condition.value.list_id);
    }
  }
  for (const person of readPersonalMedia(conditions)) for (const id of person.media_ids) counts.add("media", id);
  for (const actions of [always, ...choices.map((choice: unknown) => isRecord(choice) ? choice.actions : null)]) {
    if (!Array.isArray(actions)) return null;
    for (const action of actions as unknown[]) {
      if (!isRecord(action)) continue;
      if (action.type === "alert") counts.add("alert", action.alert_id);
      else if (action.type === "topfi") counts.add("fallback_alert", action.fallback_alert_id);
      else if (action.type === "counter") counts.add("counter", action.counter);
      else if (action.type === "ignore") counts.add("counter", action.count_as);
    }
  }
  return counts;
}

/**
 * The webhook targets the readable actions name, each once. Not among the counts: a target is never restored, so losing
 * the reference to one is no loss for a later version.
 */
export function webhookTargets(always: unknown, choices: unknown): string[] {
  const lists = [always, ...(Array.isArray(choices) ? choices : []).map((choice: unknown) => isRecord(choice) ? choice.actions : null)];
  return [...new Set(lists.flatMap((actions): unknown[] => Array.isArray(actions) ? actions : [])
    .flatMap((action) => isRecord(action) && action.type === "webhook" && typeof action.target_id === "string"
      ? [action.target_id] : []))];
}

/**
 * The media one layer of an alert uses: `own` is its `media_id`, `listed` the entries of its media list. Nothing for a
 * layer that shows no medium. Every count of media goes through here, so all of them agree.
 */
export function layerMedia(layer: Record<string, unknown>): { own: unknown; listed: unknown[] } {
  if (showsNoMedia(layer)) return { own: undefined, listed: [] };
  const list = isRecord(layer.media_list) && Array.isArray(layer.media_list.ids) ? layer.media_list.ids as unknown[] : [];
  return { own: layer.media_id, listed: list };
}

/**
 * The media of an alert document from sound, layers and media list. Null if the document or its list of layers is
 * unreadable. A single unreadable layer is skipped.
 */
export function alertReferences(doc: unknown): ReferenceCounts | null {
  if (!isRecord(doc) || !Array.isArray(doc.layers)) return null;
  const counts = new Counts();
  counts.add("media", doc.sound_media_id);
  for (const layer of doc.layers as unknown[]) {
    if (!isRecord(layer)) continue;
    const { own, listed } = layerMedia(layer);
    for (const id of listed) counts.add("media", id);
    // With a list, `media_id` only repeats one of its entries and changes with their order.
    if (!listed.includes(own)) counts.add("media", own);
  }
  return counts;
}

/**
 * The media of a widget, each once; none for a kind that shows no media. Settings or items that are unreadable are
 * skipped. The settings may still have their `v`.
 */
export function widgetMedia(kind: string, settings: unknown): number[] {
  if (kind !== "text_image" || !isRecord(settings) || !Array.isArray(settings.items)) return [];
  return [...new Set((settings.items as unknown[]).flatMap((item) =>
    isRecord(item) && Number.isSafeInteger(item.media_id) ? [item.media_id as number] : []))];
}

/** Whether any target is referenced less often than before. An unreadable state counts as a loss. */
export function losesReferences(before: ReferenceCounts | null, after: ReferenceCounts | null): boolean {
  if (before === null || after === null) return true;
  for (const [kind, ids] of before) {
    for (const [id, count] of ids) if ((after.get(kind)?.get(id) ?? 0) < count) return true;
  }
  return false;
}
