import type { ChangeElementKind } from "../../shared/changes";
import { isRecord, parseJson } from "../helpers";
import type { ChangeContext } from "./context";
import { canonicalJson, contentPrint } from "./print";
import { alertReferences, ruleReferences, type ReferenceCounts, type ReferenceKind } from "./references";

type SqlContext = Pick<ChangeContext, "sql">;

/** A referenced record when the state was read. `record_id` is null if there was none with this id. */
export interface RecordReference { id: number; record_id: string | null }

/**
 * What a rule or an alert pointed to. Ids can be assigned again later, `record_id` cannot. `unreadable` means nobody
 * can tell everything it pointed to, which is not the same as pointing to nothing. A rule with readable variants still
 * names what is known beside it.
 */
export type ElementRefs =
  | { unreadable?: true; alerts: RecordReference[]; lists: RecordReference[]; counters: string[] }
  | { media: number[] }
  | { unreadable: true };

/** The content of an element at one moment. */
export interface ElementState {
  key: string;
  name: string;
  /** All columns as stored; JSON columns stay text, so a broken one is kept as it is. Lists also have `members`. */
  row: Record<string, unknown>;
  print: string;
  /** Null for kinds that point to nothing. */
  refs: ElementRefs | null;
}

/** A member of a list in a stored state: user id, login, display name, time added. */
export type StoredListMember = [userId: string, login: string, displayName: string, addedAt: number];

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
  media: { table: "media", keyColumn: "id", nameColumn: "name", omitted: ["r2_key"], json: [] }
};

/**
 * Columns that say when, where or in which revision a record is, not what it contains. A content column added later may
 * enter the print only if it differs from its default, so that prints stored before stay valid.
 */
const NOT_CONTENT = ["id", "position", "revision", "updated_at", "created_at", "trashed_at",
  "activation_state", "activation_revision", "activation_operation"];

/**
 * The current state of an alert, a rule, a list with its members, a counter or a medium; null if it does not exist. The
 * key is the `record_id`, the name of a counter or the id of a medium. Read it before anything it points to is deleted.
 */
export function readElementState(ctx: SqlContext, kind: ChangeElementKind, key: string): ElementState | null {
  const source = RECORD_KINDS[kind];
  if (!source) throw new TypeError(`no_record_kind:${kind}`);
  const stored = ctx.sql.exec(`SELECT * FROM ${source.table} WHERE ${source.keyColumn} = ?`, key).toArray()[0];
  if (!stored) return null;
  const row: Record<string, unknown> = Object.fromEntries(
    Object.entries(stored).filter(([column]) => !source.omitted.includes(column)));
  const content: Record<string, unknown> = Object.fromEntries(Object.entries(row)
    .filter(([column]) => !NOT_CONTENT.includes(column) && !(kind === "counter" && column === "value"))
    .map(([column, value]) => [column, source.json.includes(column) ? readableJson(value) : value]));
  if (kind === "list") {
    const members = ctx.sql.exec<{ user_id: string; login: string; display_name: string; added_at: number }>(
      "SELECT user_id, login, display_name, added_at FROM list_member WHERE list_id = ? ORDER BY user_id", Number(row.id)
    ).toArray().map((member): StoredListMember => [member.user_id, member.login, member.display_name, member.added_at]);
    row.members = members;
    content.members = members.map(([userId, login, displayName]) => [userId, login, displayName]);
  }
  return { key, name: String(row[source.nameColumn]), row, print: contentPrint(content), refs: elementRefs(ctx, kind, row) };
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

/** Broken JSON is content too, but must not look like the string it could be mistaken for. */
function readableJson(value: unknown): unknown {
  try { return JSON.parse(String(value)) as unknown; } catch { return { unreadable: value }; }
}

function elementRefs(ctx: SqlContext, kind: ChangeElementKind, row: Record<string, unknown>): ElementRefs | null {
  if (kind !== "rule" && kind !== "alert") return null;
  const json = (column: string): unknown => parseJson(String(row[column]));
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
    counters: [...(counts.get("counter")?.keys() ?? [])].map(String)
  };
}

function numericTargets(counts: ReferenceCounts, kind: ReferenceKind): number[] {
  return [...(counts.get(kind)?.keys() ?? [])].filter((id): id is number => typeof id === "number");
}

function withRecordIds(ctx: SqlContext, table: "alert" | "user_list", ids: number[]): RecordReference[] {
  if (ids.length === 0) return [];
  // One parameter for all ids: a query takes at most 100.
  const found = new Map(ctx.sql.exec<{ id: number; record_id: string }>(
    `SELECT id, record_id FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids)
  ).toArray().map((record) => [record.id, record.record_id]));
  return [...new Set(ids)].map((id) => ({ id, record_id: found.get(id) ?? null }));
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
