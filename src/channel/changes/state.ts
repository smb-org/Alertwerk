import type { ChangeElementKind } from "../../shared/changes";
import { stripInertMedia } from "../../shared/compose";
import { MAIN_OVERLAY } from "../constants";
import { isRecord, parseJson } from "../helpers";
import { effectiveAlertPlaces, isInMain, readAlertPlaces, type StoredAlertPlace } from "../overlays/alert-places";
import { mainOverlayName } from "../overlays/read";
import type { ChangeContext } from "./context";
import { canonicalJson, contentPrint } from "./print";
import { alertReferences, ruleReferences, webhookTargets, widgetMedia, type ReferenceCounts, type ReferenceKind } from "./references";
import { readSettings } from "./settings";

type SqlContext = Pick<ChangeContext, "sql">;
type ReadContext = Pick<ChangeContext, "sql" | "readKv">;

/**
 * A referenced record when the state was read. `record_id` and `name` are null if there was none with this id. The name is
 * kept because the entry of its deletion can expire earlier than this state.
 */
export interface RecordReference { id: number; record_id: string | null; name: string | null }

/** A webhook target, only by name: its address is a secret. */
export interface WebhookReference { id: string; name: string | null }

/**
 * What a rule, an alert or a widget pointed to. Ids can be assigned again later, `record_id` cannot. `unreadable` means nobody
 * can tell everything it pointed to, which is not the same as pointing to nothing. A rule with readable variants still
 * names what is known beside it. Whoever reads stored references has to cope with entries without names and `webhooks`.
 */
export type ElementRefs =
  | { unreadable?: true; alerts: RecordReference[]; lists: RecordReference[]; counters: string[];
    webhooks: WebhookReference[] }
  | { media: number[] }
  | { unreadable: true };

/** The content of an element at one moment. */
export interface ElementState {
  key: string;
  name: string;
  /**
   * All columns as stored; JSON columns stay text, so a broken one is kept as it is. Lists also have `members`, widgets
   * and alerts `places`. The order of the rules of an event type has only `record_ids`, from the first rule to the last.
   * Settings have their keys. The `places` of an alert and the `overlay` of Topfi are missing in older states, see `completeState`.
   * Some members of a list have `user_ids`, whom a change was about, and `members`, who of them was on the list.
   */
  row: Record<string, unknown>;
  print: string;
  /** Null for kinds that point to nothing, and for a widget without media. */
  refs: ElementRefs | null;
}

/** A member of a list in a stored state: user id, login, display name, time added. */
export type StoredListMember = [userId: string, login: string, displayName: string, addedAt: number];

/** The place of a widget in a stored state: overlay, left, top, width in percent of the scene. */
export type StoredWidgetPlace = [overlay: string, x: number, y: number, sw: number];

export type RemovedVariant =
  /** A variant with an alert that is gone or has other actions now; `index` is its place before the change. */
  | { index: number; weight_pct: number; actions: unknown[]; alert_record_ids: string[] }
  /** A fallback alert of a Topfi action, for example at `choices[0].actions[1]`. */
  | { fallback_alert_record_id: string; path: string };

interface RecordKind {
  table: string;
  keyColumn: string;
  nameColumn: string;
  /** Never part of a state. */
  omitted: readonly string[];
  json: readonly string[];
}

const RECORD_KINDS: Partial<Record<ChangeElementKind, RecordKind>> = {
  alert: { table: "alert", keyColumn: "record_id", nameColumn: "name", omitted: ["media_last_id", "media_next_id"], json: ["doc"] },
  rule: { table: "rule", keyColumn: "record_id", nameColumn: "name", omitted: [], json: ["conditions", "always_actions", "choices"] },
  list: { table: "user_list", keyColumn: "record_id", nameColumn: "name", omitted: [], json: [] },
  counter: { table: "counter", keyColumn: "name", nameColumn: "label", omitted: [], json: [] },
  widget: { table: "widget", keyColumn: "record_id", nameColumn: "name", omitted: [], json: ["settings"] },
  // The link id opens the scene, so it is a secret. The first scene has no row, see `readMainOverlay`.
  overlay: { table: "overlay", keyColumn: "record_id", nameColumn: "name", omitted: ["link_id"], json: [] },
  media: { table: "media", keyColumn: "id", nameColumn: "name", omitted: ["r2_key", "loudness"], json: [] }
};

/**
 * Columns that say when, where or in which revision a record is, not what it contains. A content column added later may
 * enter the print only if it differs from its default, so that prints stored before stay valid. The scenes of an alert
 * and of Topfi and the volume of a video do that, see `elementContent`. That an alert is not in the first scene is `in_main`,
 * a key no row has: no state from before version 22 can say so.
 */
const NOT_CONTENT = ["id", "position", "revision", "updated_at", "created_at", "trashed_at",
  "activation_state", "activation_revision", "activation_operation"];

/** Follows from the conditions, so it is no change of its own. */
const DERIVED = ["needs_remote"];

/** Follows from the placement of Topfi and the size of the scene, which is another group of settings. */
const DERIVED_SETTINGS = ["scene_place"];

/**
 * The print of a state that was read before, to compare with a stored `after_print`; `row` as `ElementState.row` holds it.
 * For the raw text of a stored state take `storedPrint`, which knows its version.
 * Throws if the row lacks what its kind needs.
 */
export function statePrint(kind: ChangeElementKind, row: Record<string, unknown>): string {
  return contentPrint(elementContent(kind, row));
}

/**
 * Like `statePrint`, but an alert counts without a `media_id` that does nothing, so a row that lost it on the way equals
 * the state from before. Only to compare two states that were read: stored prints are of the rows as they are.
 */
export function effectivePrint(kind: ChangeElementKind, row: Record<string, unknown>): string {
  const doc = kind === "alert" ? parseJson(String(row.doc)) : null;
  const clean = stripInertMedia(doc);
  return statePrint(kind, clean === doc ? row : { ...row, doc: JSON.stringify(clean) });
}

/**
 * The current state of an alert, a rule, a list with its members, a counter, a widget with its places, a scene, a medium, a
 * group of settings or the order of the rules of an event type; null if it does not exist, but an order, settings and the
 * first scene always do. The key is the `record_id`, `main` for the first scene, the name of a counter, the id of a medium,
 * the `SettingsGroup` or the event type. For some members of a list there is `readMembersState`. Read it before anything it
 * points to is deleted.
 */
export function readElementState(ctx: ReadContext, kind: ChangeElementKind, key: string): ElementState | null {
  if (kind === "rule_order") return readRuleOrder(ctx, key);
  if (kind === "settings") {
    const row = readSettings(ctx, key);
    if (row === null) throw new TypeError("no_settings_group");
    return { key, name: key, row, print: contentPrint(elementContent(kind, row)), refs: null };
  }
  if (kind === "overlay" && key === MAIN_OVERLAY) return readMainOverlay(ctx);
  const source = RECORD_KINDS[kind];
  if (!source) throw new TypeError(`no_record_kind:${kind}`);
  const stored = ctx.sql.exec(`SELECT * FROM ${source.table} WHERE ${source.keyColumn} = ?`, key).toArray()[0];
  if (!stored) return null;
  const row: Record<string, unknown> = Object.fromEntries(
    Object.entries(stored).filter(([column]) => !source.omitted.includes(column)));
  if (kind === "list") row.members = readMembers(ctx, Number(row.id), null);
  if (kind === "widget") row.places = readPlaces(ctx, Number(row.id));
  if (kind === "alert") row.places = readAlertPlaces(ctx, key);
  return { key, name: String(row[source.nameColumn]), row, print: contentPrint(elementContent(kind, row)),
    refs: elementRefs(ctx, kind, row) };
}

/**
 * A stored state from before the scenes, with what it does not tell about them as it is today: bringing it back leaves
 * that alone.
 */
export function completeState(row: Record<string, unknown>, current: Record<string, unknown>): Record<string, unknown> {
  const missing = ["places", "overlay"].filter((name) => !Object.hasOwn(row, name) && Object.hasOwn(current, name));
  return missing.length === 0 ? row : { ...row, ...Object.fromEntries(missing.map((name) => [name, current[name]])) };
}

/** Who of these people is on the list with this `record_id`, and with which values; null if there is no such list. */
export function readMembersState(ctx: SqlContext, listRecordId: string, userIds: readonly string[]): ElementState | null {
  const list = ctx.sql.exec<{ id: number; name: string }>(
    "SELECT id, name FROM user_list WHERE record_id = ?", listRecordId).toArray()[0];
  if (!list) return null;
  return membersState(listRecordId, list.name, userIds, readMembers(ctx, list.id, userIds));
}

/** The same, taken from the state of the whole list. */
export function pickMembersState(list: ElementState, userIds: readonly string[]): ElementState {
  const wanted = new Set(userIds);
  return membersState(list.key, list.name, userIds, (list.row.members as StoredListMember[]).filter(([id]) => wanted.has(id)));
}

function membersState(key: string, name: string, userIds: readonly string[], members: StoredListMember[]): ElementState {
  const row = { user_ids: [...new Set(userIds)].sort(), members };
  return { key, name, row, print: contentPrint(elementContent("list_members", row)), refs: null };
}

/**
 * Codes of the fields with another content: the columns, for an alert `doc.<key>` for each part of its document, or `doc`
 * if one of the two documents is unreadable. A counter's value is not among them.
 */
export function changedFields(kind: ChangeElementKind, before: ElementState, after: ElementState): string[] {
  const [old, now] = [elementContent(kind, before.row), elementContent(kind, after.row)];
  const differences = (a: Record<string, unknown>, b: Record<string, unknown>): string[] =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => canonicalJson(a[key]) !== canonicalJson(b[key]));
  const readable = kind === "alert" && isRecord(parseJson(String(before.row.doc))) && isRecord(parseJson(String(after.row.doc)));
  return differences(old, now).filter((field) => !DERIVED.includes(field)).flatMap((field) => field === "doc" && readable
    ? differences(old.doc as Record<string, unknown>, now.doc as Record<string, unknown>).map((key) => `doc.${key}`)
    : [field]).sort();
}

/**
 * What a rule loses by a change; `after` is null if it is deleted. Every variant counts for itself, also if it plays the
 * same alert as another one. A variant that only has another weight or place is still there. Nothing can be told about a
 * rule whose variants were unreadable before; `recordChange` protects its state for that reason.
 *
 * If one of several variants with the same actions is gone, the weights tell which. Limit: when all weights changed and
 * no other variant shows by how much, the last one is named. If somebody moved the weights by hand at the same time, the
 * wrong one of the variants with the same actions, and so a wrong weight, can be named. The full state before the change
 * is stored either way.
 */
export function ruleRemoved(before: ElementState, after: ElementState | null): RemovedVariant[] {
  const refs = before.refs;
  if (refs === null || !("alerts" in refs)) return [];
  const recordIds = new Map(refs.alerts.map((alert) => [alert.id, alert.record_id]));
  const oldChoices = readChoices(before);
  const newChoices = after ? readChoices(after) : [];
  const scale = weightScale(oldChoices, newChoices);

  const variants = oldChoices.filter((choice) => choice.actions.some((action) => isRecord(action) && action.type === "alert"));
  const goneVariants = unmatched(variants, newChoices, [
    (a, b) => a.print === b.print && Math.abs(a.weight * scale - b.weight) < 1,
    (a, b) => a.print === b.print && a.weight === b.weight,
    (a, b) => a.print === b.print]);
  const goneFallbacks = unmatched(topfiFallbacks(before, oldChoices), after ? topfiFallbacks(after, newChoices) : [], [
    (a, b) => a.target === b.target && a.path === b.path, (a, b) => a.target === b.target]);
  return [
    ...goneVariants.map(({ index, weight, actions }) => ({ index, weight_pct: weight, actions,
      alert_record_ids: [...new Set(actions.flatMap((action) => {
        const recordId = isRecord(action) && action.type === "alert" ? recordIds.get(action.alert_id as number) : null;
        return recordId ? [recordId] : [];
      }))] })),
    ...goneFallbacks.flatMap(({ id, path }) => {
      const recordId = recordIds.get(id as number);
      return recordId ? [{ fallback_alert_record_id: recordId, path }] : [];
    })
  ];
}

/** All members, or only these people. One parameter for all of them: a query takes at most 100. */
function readMembers(ctx: SqlContext, listId: number, userIds: readonly string[] | null): StoredListMember[] {
  return ctx.sql.exec<{ user_id: string; login: string; display_name: string; added_at: number }>(
    `SELECT user_id, login, display_name, added_at FROM list_member WHERE list_id = ?
     ${userIds ? "AND user_id IN (SELECT value FROM json_each(?))" : ""} ORDER BY user_id`,
    listId, ...(userIds ? [JSON.stringify(userIds)] : [])
  ).toArray().map((member) => [member.user_id, member.login, member.display_name, member.added_at]);
}

function readPlaces(ctx: SqlContext, widgetId: number): StoredWidgetPlace[] {
  return ctx.sql.exec<{ overlay: string; x: number; y: number; sw: number }>(
    "SELECT overlay, x, y, sw FROM widget_place WHERE widget_id = ? ORDER BY overlay", widgetId
  ).toArray().map((place) => [place.overlay, place.x, place.y, place.sw]);
}

/** Only the name: the size of the first scene is a setting and has its own entries. */
function readMainOverlay(ctx: ReadContext): ElementState {
  const name = mainOverlayName(ctx);
  const row = { record_id: MAIN_OVERLAY, name };
  return { key: MAIN_OVERLAY, name, row, print: contentPrint(elementContent("overlay", row)), refs: null };
}

function readRuleOrder(ctx: SqlContext, eventType: string): ElementState {
  const row = { record_ids: ctx.sql.exec<{ record_id: string }>(
    "SELECT record_id FROM rule WHERE event_type = ? ORDER BY position, id", eventType).toArray().map((rule) => rule.record_id) };
  return { key: eventType, name: eventType, row, print: contentPrint(row), refs: null };
}

/** What of a stored state counts as content, with JSON columns parsed. */
function elementContent(kind: ChangeElementKind, row: Record<string, unknown>): Record<string, unknown> {
  const json = RECORD_KINDS[kind]?.json ?? [];
  const content = Object.fromEntries(Object.entries(row)
    .filter(([column]) => !NOT_CONTENT.includes(column) && !(kind === "counter" && column === "value") &&
      !(kind === "settings" && DERIVED_SETTINGS.includes(column)) &&
      !(kind === "media" && column === "volume" && row.volume === null))
    .map(([column, value]) => [column, json.includes(column) ? readableJson(value) : value]));
  if (kind === "list" || kind === "list_members") content.members = (row.members as StoredListMember[])
    .map(([userId, login, displayName]) => [userId, login, displayName]);
  if (kind === "alert") {
    const places = effectiveAlertPlaces((row.places ?? []) as StoredAlertPlace[]);
    if (places.length > 0) content.places = places;
    else delete content.places;
    if (Array.isArray(row.places) && !isInMain(row.places)) content.in_main = false;
  }
  if (kind === "settings" && content.overlay === MAIN_OVERLAY) delete content.overlay;
  return content;
}

/** Broken JSON is content too, but must not look like the string it could be mistaken for. */
function readableJson(value: unknown): unknown {
  try { return JSON.parse(String(value)) as unknown; } catch { return { unreadable: value }; }
}

function elementRefs(ctx: ReadContext, kind: ChangeElementKind, row: Record<string, unknown>): ElementRefs | null {
  if (kind !== "rule" && kind !== "alert" && kind !== "widget") return null;
  const json = (column: string): unknown => parseJson(String(row[column]));
  if (kind === "widget") {
    const media = widgetMedia(String(row.kind), json("settings"));
    return media.length > 0 ? { media } : null;
  }
  if (kind === "alert") {
    const counts = alertReferences(json("doc"));
    return counts ? { media: numericTargets(counts, "media") } : { unreadable: true };
  }
  const conditions = json("conditions");
  const always = json("always_actions");
  const choices = json("choices");
  const complete = ruleReferences({ conditions, always_actions: always, choices });
  // Broken conditions or common actions do not hide which alerts the variants play.
  const counts = complete ?? ruleReferences({ choices,
    conditions: isRecord(conditions) && Array.isArray(conditions.all) ? conditions : { all: [] },
    always_actions: Array.isArray(always) ? always : [] });
  if (counts === null) return { unreadable: true };
  return {
    ...(complete ? {} : { unreadable: true as const }),
    alerts: withRecordIds(ctx, "alert", [...numericTargets(counts, "alert"), ...numericTargets(counts, "fallback_alert")]),
    lists: withRecordIds(ctx, "user_list", numericTargets(counts, "list")),
    counters: [...(counts.get("counter")?.keys() ?? [])].map(String),
    webhooks: webhookReferences(ctx, webhookTargets(always, choices))
  };
}

function webhookReferences(ctx: ReadContext, ids: string[]): WebhookReference[] {
  if (ids.length === 0) return [];
  const stored = parseJson(ctx.readKv("webhook_targets"));
  const names = new Map((Array.isArray(stored) ? stored as unknown[] : []).flatMap((target): Array<[unknown, string]> =>
    isRecord(target) && typeof target.name === "string" ? [[target.id, target.name]] : []));
  return ids.map((id) => ({ id, name: names.get(id) ?? null }));
}

function numericTargets(counts: ReferenceCounts, kind: ReferenceKind): number[] {
  return [...(counts.get(kind)?.keys() ?? [])].filter((id): id is number => typeof id === "number");
}

function withRecordIds(ctx: SqlContext, table: "alert" | "user_list", ids: number[]): RecordReference[] {
  if (ids.length === 0) return [];
  // One parameter for all ids: a query takes at most 100.
  const found = new Map(ctx.sql.exec<{ id: number; record_id: string; name: string }>(
    `SELECT id, record_id, name FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids)
  ).toArray().map((record) => [record.id, record]));
  return [...new Set(ids)].map((id) => ({ id, record_id: found.get(id)?.record_id ?? null, name: found.get(id)?.name ?? null }));
}

interface Choice { index: number; weight: number; actions: unknown[]; print: string }

/** What an alert id meant when the state was read: ids can be assigned again. An unknown alert keeps its bare id. */
function alertTarget(state: ElementState): (id: unknown) => unknown {
  const known = new Map(state.refs && "alerts" in state.refs
    ? state.refs.alerts.map((alert) => [alert.id, alert.record_id]) : []);
  return (id) => {
    const recordId = known.get(id as number);
    return recordId ? `record:${recordId}` : id;
  };
}

/** `print` compares the actions of two variants, with each alert by its `record_id`. */
function readChoices(state: ElementState): Choice[] {
  const target = alertTarget(state);
  const comparable = (action: unknown): unknown => !isRecord(action) ? action
    : action.type === "alert" ? { ...action, alert_id: target(action.alert_id) }
      : action.type === "topfi" ? { ...action, fallback_alert_id: target(action.fallback_alert_id) } : action;
  const choices = parseJson(String(state.row.choices));
  return (Array.isArray(choices) ? choices as unknown[] : []).flatMap((choice, index) => {
    if (!isRecord(choice) || !Array.isArray(choice.actions)) return [];
    const actions = choice.actions as unknown[];
    return [{ index, weight: Number(choice.weight_pct), actions, print: canonicalJson(actions.map(comparable)) }];
  });
}

/** By how much the weights of the variants grew that are clearly the same before and after; 1 if there are none. */
function weightScale(before: readonly Choice[], after: readonly Choice[]): number {
  const only = (choices: readonly Choice[], print: string): Choice | null => {
    const same = choices.filter((choice) => choice.print === print);
    return same.length === 1 ? same[0]! : null;
  };
  let old = 0;
  let now = 0;
  for (const choice of before) {
    const partner = only(before, choice.print) && only(after, choice.print);
    if (!partner) continue;
    old += choice.weight;
    now += partner.weight;
  }
  return old > 0 ? now / old : 1;
}

function topfiFallbacks(state: ElementState, choices: Choice[]): Array<{ id: unknown; target: unknown; path: string }> {
  const target = alertTarget(state);
  const always = parseJson(String(state.row.always_actions));
  return [{ path: "always_actions", actions: Array.isArray(always) ? always as unknown[] : [] },
    ...choices.map((choice) => ({ path: `choices[${String(choice.index)}].actions`, actions: choice.actions }))]
    .flatMap(({ path, actions }) => actions.flatMap((action, index) => isRecord(action) && action.type === "topfi"
      ? [{ id: action.fallback_alert_id, target: target(action.fallback_alert_id), path: `${path}[${String(index)}]` }] : []));
}

/** The items of `before` without a partner in `after`. Each partner counts once; the closest match is taken first. */
function unmatched<T>(before: readonly T[], after: readonly T[], matches: ReadonlyArray<(a: T, b: T) => boolean>): T[] {
  let left = [...before];
  const available = [...after];
  for (const match of matches) {
    left = left.filter((item) => {
      const index = available.findIndex((candidate) => match(item, candidate));
      if (index >= 0) available.splice(index, 1);
      return index < 0;
    });
  }
  return left;
}
