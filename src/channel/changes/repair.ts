import type { RestoreIssue } from "../../shared/changes";
import { primaryMediaId, type MediaKind } from "../../shared/media-list";
import { isPersonalMediaCondition, readPersonalMedia, validatePersonalMedia } from "../../shared/personal-media";
import { mapRuleActions } from "../config-transfer";
import { isRecord, parseJson } from "../helpers";
import { statePrint } from "./state";
import type { StateRow } from "./upgrade";

// Takes out of a stored content what points to something that is gone for good.

/** A document without the media that `kindOf` does not know, and which these are, each once. */
export function repairDocument(doc: unknown, kindOf: (id: number) => string | null): { doc: unknown; missing: number[] } {
  const missing = new Set<number>();
  const isMissing = (id: unknown): boolean => {
    if (!Number.isSafeInteger(id) || kindOf(id as number) !== null) return false;
    missing.add(id as number);
    return true;
  };
  if (!isRecord(doc)) return { doc, missing: [] };
  const out = structuredClone(doc);
  if (isMissing(out.sound_media_id)) out.sound_media_id = null;
  if (Array.isArray(out.layers)) out.layers = (out.layers as unknown[]).filter((layer) => {
    if (!isRecord(layer) || (layer.type !== "video" && layer.type !== "image")) return true;
    const listed = isRecord(layer.media_list) && Array.isArray(layer.media_list.ids) ? layer.media_list.ids as unknown[] : null;
    if (!listed) return !isMissing(layer.media_id);
    const left = listed.filter((id) => !isMissing(id)) as number[];
    if (left.length === 0) return false;
    if (left.length === listed.length) return true;
    const kinds = new Map(left.map((id) => [id, kindOf(id) as MediaKind]));
    layer.media_list = { ids: left };
    layer.media_id = primaryMediaId(left, kinds) ?? left[0]!;
    // As in the editor: the type follows the media, and an image has neither sound nor loop.
    if (layer.type === "video" && !left.some((id) => kinds.get(id) === "video")) {
      layer.type = "image";
      delete layer.audio;
      delete layer.loop;
    }
    return true;
  });
  return { doc: out, missing: [...missing] };
}

/** What a rule needs to know of the state there will be afterwards. Null or false: gone for good, or excluded. */
export interface RuleTargets {
  /** The future ids of the records with this `record_id`. What is missing and can come back is fetched by asking. */
  alertId(recordId: string): number | null;
  listId(recordId: string): number | null;
  provideCounter(name: string): boolean;
  counterName(name: string): string | undefined;
  webhookExists(id: string): boolean;
  /** The kind of the medium with this id. */
  provideMedia(id: number): string | null;
}

/** The last known names of what a rule lost, for its issues. */
export interface LostNames {
  /** Knows alerts that the stored references do not name. */
  alert(recordId: string): string | undefined;
  media(id: number): string | undefined;
}

const RECORD = "record:";

/** Actions with each alert by its `record_id`, so those of different times can be compared; null for one nobody knows. */
export function namedActions(actions: readonly unknown[], refs: unknown): unknown[] {
  const ids = new Map(references(refs, "alerts").map((alert) => [alert.id, alert.record_id]));
  const named = (id: unknown): unknown => typeof ids.get(id) === "string" ? `${RECORD}${ids.get(id) as string}` : null;
  return actions.map((action) => !isRecord(action) ? action
    : action.type === "alert" ? { ...action, alert_id: named(action.alert_id) }
      : action.type === "topfi" ? { ...action, fallback_alert_id: named(action.fallback_alert_id) } : action);
}

/** The `record_id` in a field of `namedActions`. */
export function namedRecord(value: unknown): string | null {
  return typeof value === "string" && value.startsWith(RECORD) ? value.slice(RECORD.length) : null;
}

/** The variants of a stored rule with `namedActions`. */
export function namedChoices(row: StateRow, refs: unknown): Array<{ weight_pct: number; actions: unknown[] }> {
  const choices = parseJson(row.choices as string);
  return (Array.isArray(choices) ? choices as unknown[] : []).map((choice) => isRecord(choice)
    ? { weight_pct: choice.weight_pct as number, actions: namedActions(Array.isArray(choice.actions) ? choice.actions : [], refs) }
    : { weight_pct: 0, actions: [] });
}

/** Like `statePrint`, but alerts and lists count by their `record_id`, so it compares rules of different times. */
export function rulePrint(row: StateRow, refs: unknown): string {
  const lists = new Map(references(refs, "lists").map((list) => [list.id, list.record_id]));
  const conditions = parseJson(String(row.conditions));
  const all = isRecord(conditions) && Array.isArray(conditions.all) ? (conditions.all as unknown[]).map((condition) =>
    isRecord(condition) && isRecord(condition.value) && lists.has(condition.value.list_id)
      ? { ...condition, value: { ...condition.value, list_id: lists.get(condition.value.list_id) } } : condition) : null;
  return statePrint("rule", { ...row, choices: JSON.stringify(namedChoices(row, refs)),
    ...(all ? { conditions: JSON.stringify({ ...conditions as Record<string, unknown>, all }) } : {}) });
}

/**
 * The row of a rule with the ids of the state afterwards. `choices` are its variants, as `namedChoices` gives them. An
 * action without its target is left out and its variant stays; without its list a rule is switched off, because without the
 * condition it would match too many. A table of people always stays, even if it is empty, and only loses its missing videos.
 */
export function connectRule(row: StateRow, refs: unknown, choices: ReadonlyArray<{ weight_pct: number; actions: readonly unknown[] }>,
  targets: RuleTargets, names: LostNames): { row: StateRow; issues: RestoreIssue[] } {
  const issues: RestoreIssue[] = [];
  const add = (code: RestoreIssue["code"], name: unknown): void => {
    const issue: RestoreIssue = typeof name === "string" ? { code, name } : { code };
    if (!issues.some((known) => known.code === code && known.name === issue.name)) issues.push(issue);
  };
  const lists = new Map(references(refs, "lists").map((list) => [list.id, list]));
  const webhooks = new Map(references(refs, "webhooks").map((target) => [target.id, target.name]));
  const conditions = parseJson(row.conditions as string) as { all: unknown[] };
  let enabled = row.enabled;
  const all = conditions.all.flatMap((condition) => {
    if (isRecord(condition) && isPersonalMediaCondition(condition)) {
      return [withoutLostVideos(condition, targets, (id) => { add("media_missing", names.media(id)); })];
    }
    if (!isRecord(condition) || (condition.op !== "in_list" && condition.op !== "not_in_list") || !isRecord(condition.value)) {
      return [condition];
    }
    const list = lists.get(condition.value.list_id);
    const id = typeof list?.record_id === "string" ? targets.listId(list.record_id) : null;
    if (id !== null) return [{ ...condition, value: { ...condition.value, list_id: id } }];
    add("list_missing", list?.name);
    enabled = 0;
    return [];
  });
  const rule = { always_actions: namedActions(parseJson(row.always_actions as string) as unknown[], refs) as unknown,
    choices: choices.map(({ weight_pct, actions }) => ({ weight_pct, actions })) as unknown };
  mapRuleActions(rule, (action) => {
    if (action.type === "alert" || action.type === "topfi") {
      const field = action.type === "alert" ? "alert_id" : "fallback_alert_id";
      const recordId = namedRecord(action[field]);
      const id = recordId === null ? null : targets.alertId(recordId);
      if (id !== null) return { ...action, [field]: id };
      add("alert_missing", recordId === null ? undefined : names.alert(recordId) ??
        references(refs, "alerts").find((alert) => alert.record_id === recordId)?.name);
      return null;
    }
    if (action.type === "webhook" && !targets.webhookExists(String(action.target_id))) {
      add("webhook_missing", webhooks.get(action.target_id));
      return null;
    }
    const counter = action.type === "counter" ? action.counter : action.type === "ignore" ? action.count_as : null;
    if (typeof counter !== "string" || targets.provideCounter(counter)) return action;
    add("counter_missing", targets.counterName(counter) ?? counter);
    return action.type === "counter" ? null : { ...action, count_as: null };
  });
  return { issues, row: { ...row, enabled, conditions: JSON.stringify({ ...conditions, all }),
    always_actions: JSON.stringify(rule.always_actions), choices: JSON.stringify(rule.choices) } };
}

/**
 * A table of people without the videos there will not be; `onLost` gets each of them once. A table that is not valid stays
 * as it is, so that the rule is refused and not tidied up.
 */
function withoutLostVideos(condition: Record<string, unknown>, targets: RuleTargets, onLost: (id: number) => void): Record<string, unknown> {
  if (validatePersonalMedia(condition.value, "value") !== null) return condition;
  const people = readPersonalMedia({ all: [condition] });
  const lost = new Set([...new Set(people.flatMap((person) => person.media_ids))].filter((id) => targets.provideMedia(id) !== "video"));
  if (lost.size === 0) return condition;
  lost.forEach(onLost);
  return { ...condition, value: { people: people.map((person) =>
    ({ ...person, media_ids: person.media_ids.filter((id) => !lost.has(id)) })) } };
}

/** Stored references can lack a kind or be unreadable. */
export function references(refs: unknown, kind: "alerts" | "lists" | "webhooks"): Array<Record<string, unknown>> {
  const found = isRecord(refs) ? refs[kind] : null;
  return Array.isArray(found) ? found.filter(isRecord) : [];
}
