import type { ChangeActor, ChangeElementKind, RestoreIssueCode, RestoreLastChange, RestoreRequest, RestoreRuleMode,
  RestoreVersionKey } from "../../shared/changes";
import { CHANGE_RETENTION_MS, RESTORE_ENTRY_LIMIT } from "../../shared/changes";
import { isRecord, parseJson } from "../helpers";
import type { ChangeContext } from "./context";
import { statePrint } from "./state";
import { upgradeState, type StateRow } from "./upgrade";

// What a restore needs to know of the history. Nothing here writes, and what has expired is not found.

/** `now` decides what has expired. */
export interface HistoryContext extends Pick<ChangeContext, "sql" | "readKv"> { now: number }

/**
 * One element of an entry without its state, which can be large and is read by `storedState` only when it is needed.
 * `removed` holds whole variants, so it is read anew every time, too.
 */
export interface HistoryElement {
  id: number;
  seq: number;
  at: number;
  actor: ChangeActor;
  /** May be unknown to this version, like `kind`. */
  action: string;
  kind: string;
  key: string;
  name: string;
  summary: Record<string, unknown>;
  refs: unknown;
  readonly removed: unknown;
  /** Its state stays as long as the entry. Any other one can make room for a new one, even while a restore is written. */
  guarded: boolean;
  /** Null if the entry keeps no state: something new, or only named. */
  stateVersion: number | null;
  /** False with a `stateVersion`: the state is lost. */
  hasState: boolean;
  /** Null for a deletion, and if the element is only named. */
  afterPrint: string | null;
  /** For a restore: the entry whose state came back. */
  sourceSeq: number | null;
}

const EXCLUDE_LIMIT = 5_000;
const RULE_LIMIT = 5_000;
const VERSION_LIMIT = 100;
const MODES: readonly unknown[] = ["insert", "replace", "skip"] satisfies RestoreRuleMode[];

/** The checked request without doubles and in a fixed order; null if it is invalid. */
export function readRestoreRequest(value: unknown): Required<RestoreRequest> | null {
  if (!isRecord(value) || !hasOnly(value, ["seqs", "exclude", "rules", "remove_imported"]) || !Array.isArray(value.seqs)) return null;
  const { seqs, exclude = [], rules = [], remove_imported: imports = [] } = value;
  if (seqs.length < 1 || seqs.length > RESTORE_ENTRY_LIMIT || !seqs.every(isSeq)) return null;
  if (!Array.isArray(exclude) || exclude.length > EXCLUDE_LIMIT || !Array.isArray(rules) || rules.length > RULE_LIMIT) return null;
  const isImport = (item: unknown): item is { seq: number } => isRecord(item) && hasOnly(item, ["seq"]) &&
    (seqs as unknown[]).includes(item.seq);
  if (!Array.isArray(imports) || imports.length > RESTORE_ENTRY_LIMIT || !imports.every(isImport)) return null;
  const isExclusion = (item: unknown): item is { seq: number; kind: string; key: string } => isRecord(item) &&
    hasOnly(item, ["seq", "kind", "key"]) && isSeq(item.seq) && isText(item.kind) && isText(item.key);
  const isDecision = (item: unknown): item is NonNullable<RestoreRequest["rules"]>[number] => isRecord(item) &&
    hasOnly(item, ["record_id", "mode", "versions"]) && isText(item.record_id) && MODES.includes(item.mode) &&
    (item.versions === undefined || Array.isArray(item.versions) && item.versions.length <= VERSION_LIMIT &&
      item.versions.every(isVersionKey));
  if (!exclude.every(isExclusion) || !rules.every(isDecision)) return null;
  if (new Set(rules.map((rule) => rule.record_id)).size !== rules.length) return null;
  const order = (a: unknown, b: unknown): number => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1;
  return {
    seqs: [...new Set(seqs as number[])].sort((a, b) => a - b),
    exclude: exclude.map(({ seq, kind, key }) => ({ seq, kind, key })).sort(order),
    rules: rules.map(({ record_id, mode, versions = [] }) => ({ record_id, mode,
      versions: versions.map(({ seq, index }) => ({ seq, index })).sort(order) })).sort(order),
    remove_imported: [...new Set(imports.map(({ seq }) => seq))].sort((a, b) => a - b).map((seq) => ({ seq }))
  };
}

function hasOnly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function isSeq(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) > 0; }

function isText(value: unknown): value is string { return typeof value === "string" && value.length > 0 && value.length <= 200; }

function isVersionKey(value: unknown): value is RestoreVersionKey {
  return isRecord(value) && hasOnly(value, ["seq", "index"]) && isSeq(value.seq) && Number.isSafeInteger(value.index) &&
    (value.index as number) >= 0;
}

/** Whether all these entries exist and have not expired. */
export function entriesExist(ctx: HistoryContext, seqs: readonly number[]): boolean {
  return ctx.sql.exec<{ count: number }>(
    "SELECT COUNT(*) AS count FROM change_entry WHERE expires_at > ? AND seq IN (SELECT value FROM json_each(?))",
    ctx.now, JSON.stringify(seqs)).one().count === seqs.length;
}

/** Whether all these entries, which exist, are imports. */
export function areImports(ctx: HistoryContext, seqs: readonly number[]): boolean {
  return ctx.sql.exec("SELECT 1 FROM change_entry WHERE action <> 'import' AND seq IN (SELECT value FROM json_each(?)) LIMIT 1",
    JSON.stringify(seqs)).toArray().length === 0;
}

/** Whether an import created the element. It has no state before that. */
export function isCreation(change: HistoryElement): boolean {
  return change.action === "import" && change.stateVersion === null && change.afterPrint !== null;
}

/** Whether taking back this change of a counter adds to its value: a reset, or an import or a restore that names its value. */
export function addsUp(change: HistoryElement): boolean {
  return change.afterPrint !== null && (change.action === "reset" ||
    (change.action !== "set_value" && typeof change.summary.value === "number"));
}

/** What an element of a restore took back. `source_seq` only says whose state came back, so it counts only without `source_seqs`. */
function sourcesOf(change: HistoryElement): unknown[] {
  return Array.isArray(change.summary.source_seqs) ? change.summary.source_seqs as unknown[] : [change.sourceSeq];
}

/**
 * How many restores in force took each change of one counter back, in one pass from the newest on: whoever took a restore
 * back is newer. `known` are all its changes, the oldest first, and `chosen` ones are not in force. A restore that put a set
 * value back replaced whatever came in between, so that counts as taken back too. A source that is gone could have been one.
 */
export function takenBack(known: ReadonlyMap<number, HistoryElement>, chosen: ReadonlySet<number>): Map<number, number> {
  const taken = new Map<number, number>();
  const take = (seq: number): void => { taken.set(seq, (taken.get(seq) ?? 0) + 1); };
  let replaced = Infinity;
  for (const change of [...known.values()].reverse()) {
    if (change.seq > replaced) take(change.seq);
    if (change.action !== "restore" || chosen.has(change.seq) || taken.has(change.seq)) continue;
    for (const seq of sourcesOf(change) as number[]) {
      take(seq);
      if ((known.get(seq)?.action ?? "set_value") === "set_value") replaced = Math.min(replaced, seq);
    }
  }
  return taken;
}

/**
 * Whether the history tells for sure what taking this change back does to the value of its counter. Every restore is newer
 * than what it took back and lives at least as long as any entry, so nothing is missing about a change within that time. An
 * older one was extended, and what became of it can have expired. For a restore everything it goes back to has to be as it
 * left it: `taken` is from `takenBack`, and the `chosen` changes are taken back too and checked on their own.
 */
export function isValueCertain(ctx: HistoryContext, change: HistoryElement, known: ReadonlyMap<number, HistoryElement>,
  chosen: ReadonlySet<number>, taken: ReadonlyMap<number, number>): boolean {
  const open = [{ change, isTaken: true }];
  const seen = new Map<number, boolean>();
  for (const { change: parent, isTaken } of open) {
    if (parent.at + CHANGE_RETENTION_MS <= ctx.now) return false;
    if (parent.action !== "restore") continue;
    for (const seq of sourcesOf(parent) as number[]) {
      const source = known.get(seq);
      if (!source) return false;
      if (chosen.has(seq) || !(addsUp(source) || source.action === "set_value")) continue;
      // A value that was set can be put back again and again.
      if (parent === change && source.action === "set_value") continue;
      if ((taken.get(seq) ?? 0) !== (isTaken ? 0 : 1) || (seen.get(seq) ?? !isTaken) === isTaken) return false;
      if (!seen.has(seq)) open.push({ change: source, isTaken: !isTaken });
      seen.set(seq, !isTaken);
    }
  }
  return true;
}

/**
 * Whether anybody else gave a counter its value after `creation`: created it again, set it or reset it. Its print does not
 * tell, and its key is only its name. `known` are the changes that are taken back, `inForce` is from `importsInForce`. What a
 * restore took back again does not count.
 */
export function hasOtherValue(ctx: HistoryContext, creation: HistoryElement, known: readonly HistoryElement[], inForce: readonly number[]): boolean {
  // Whatever restored it since can have expired.
  if (creation.at + CHANGE_RETENTION_MS <= ctx.now) return true;
  const ids = new Set(known.map((change) => change.id));
  const all = changesSince(ctx, "counter", creation.key, 0);
  const later = all.filter((change) => change.seq > creation.seq && !ids.has(change.id));
  const taken = takenBack(new Map(all.map((change) => [change.seq, change])), new Set(known.map((change) => change.seq)));
  const isUndoing = (change: HistoryElement): boolean => change.action === "restore" &&
    sourcesOf(change).every((seq) => typeof seq === "number" && seq > creation.seq);
  if (later.some((change) => (change.stateVersion === null || change.action === "set_value" || addsUp(change)) &&
    !isUndoing(change) && !taken.has(change.seq))) return true;
  // An import with the same counter leaves no entry for it.
  const last = known.filter(isCreation).at(-1) ?? creation;
  return inForce.some((seq) => seq > last.seq);
}

/**
 * All imports but the selected ones (`seqs`) that no restore took back. A restore did if it removed something the import had
 * created and nothing else of that is left. If that restore is selected or was taken back in turn, the import counts again.
 */
export function importsInForce(ctx: HistoryContext, seqs: readonly number[]): number[] {
  const chosen = new Set(seqs);
  const taken = ctx.sql.exec<{ seq: number; source: number | null; is_removal: number }>(
    `SELECT DISTINCT element.seq, COALESCE(listed.value, element.source_seq) AS source,
       element.state_version IS NOT NULL AND element.after_print IS NULL AS is_removal
     FROM change_entry AS entry JOIN change_element AS element ON element.seq = entry.seq
     LEFT JOIN json_each(element.summary, '$.source_seqs') AS listed
     WHERE entry.action = 'restore' AND entry.expires_at > ?`, ctx.now).toArray().filter((row) => !chosen.has(row.seq));
  const touched = new Set(taken.map((row) => row.source));
  const undone = new Set(taken.filter((row) => row.is_removal === 1 && !touched.has(row.seq)).map((row) => row.source));
  return ctx.sql.exec<{ seq: number }>("SELECT seq FROM change_entry WHERE action = 'import' AND expires_at > ?", ctx.now).toArray()
    .map((row) => row.seq).filter((seq) => !chosen.has(seq) && (!undone.has(seq) || hasCreatedLeft(ctx, seq)));
}

/** Whether something an import created is still there, no matter who changed it since. A counter counts by its name. */
function hasCreatedLeft(ctx: HistoryContext, seq: number): boolean {
  return ctx.sql.exec(
    `SELECT 1 FROM change_element WHERE seq = ? AND state_version IS NULL AND after_print IS NOT NULL AND CASE element_kind
       WHEN 'rule' THEN EXISTS (SELECT 1 FROM rule WHERE record_id = element_key)
       WHEN 'alert' THEN EXISTS (SELECT 1 FROM alert WHERE record_id = element_key)
       WHEN 'list' THEN EXISTS (SELECT 1 FROM user_list WHERE record_id = element_key)
       WHEN 'counter' THEN EXISTS (SELECT 1 FROM counter WHERE name = element_key) ELSE 0 END LIMIT 1`, seq).toArray().length > 0;
}

/** All elements of these entries, the oldest first. */
export function elementsOf(ctx: HistoryContext, seqs: readonly number[]): HistoryElement[] {
  return readElements(ctx, "element.seq IN (SELECT value FROM json_each(?))", JSON.stringify(seqs));
}

/** The changes of one element after an entry, the oldest first, without those that only name it. */
export function changesSince(ctx: HistoryContext, kind: string, key: string, seq: number): HistoryElement[] {
  return readElements(ctx, `element.element_kind = ? AND element.element_key = ? AND element.seq > ?
    AND (element.state_version IS NOT NULL OR element.after_print IS NOT NULL)`, kind, key, seq);
}

/** The deletion of an element that is missing today, if its last entry is one. */
export function latestDeletion(ctx: HistoryContext, kind: ChangeElementKind, key: string): HistoryElement | null {
  const last = readElements(ctx, `element.element_kind = ? AND element.element_key = ? AND element.seq = (
      SELECT MAX(seq) FROM change_element WHERE element_kind = ? AND element_key = ?
        AND (state_version IS NOT NULL OR after_print IS NOT NULL))
    AND (element.state_version IS NOT NULL OR element.after_print IS NOT NULL)`, kind, key, kind, key).at(-1);
  return last && last.stateVersion !== null && last.afterPrint === null ? last : null;
}

/** All rule changes that removed something and all deletions of rules, the oldest first. */
export function ruleLosses(ctx: HistoryContext): HistoryElement[] {
  return readElements(ctx, `element.element_kind = 'rule' AND element.state_version IS NOT NULL
    AND (element.removed IS NOT NULL OR element.after_print IS NULL)`);
}

/** The last name of a medium that may be gone for good. */
export function lastMediaName(ctx: HistoryContext, id: number): string | undefined {
  return ctx.sql.exec<{ name: string }>("SELECT name FROM media WHERE id = ?", id).toArray()[0]?.name ??
    ctx.sql.exec<{ name: string }>(`SELECT element.element_name AS name FROM change_element AS element
      JOIN change_entry AS entry ON entry.seq = element.seq WHERE entry.expires_at > ? AND element.element_kind = 'media'
        AND element.element_key = ? ORDER BY element.seq DESC LIMIT 1`, ctx.now, String(id)).toArray()[0]?.name;
}

type ElementRow = { id: number; seq: number; at: number; actor_kind: string; actor_id: string | null;
  actor_login: string | null; actor_role: string | null; action: string; element_kind: string; element_key: string;
  element_name: string; summary: string; refs: string | null; has_removed: number; state_version: number | null;
  has_state: number; after_print: string | null; guarded: number; source_seq: number | null };

function readElements(ctx: HistoryContext, condition: string, ...bindings: SqlStorageValue[]): HistoryElement[] {
  return ctx.sql.exec<ElementRow>(
    `SELECT element.id, element.seq, entry.at, entry.actor_kind, entry.actor_id, entry.actor_login, entry.actor_role,
       entry.action, element.element_kind, element.element_key, element.element_name, element.summary, element.refs,
       element.removed IS NOT NULL AS has_removed, element.state_version, element.before IS NOT NULL AS has_state,
       element.after_print, element.guarded, element.source_seq
     FROM change_element AS element JOIN change_entry AS entry ON entry.seq = element.seq
     WHERE entry.expires_at > ? AND ${condition} ORDER BY element.seq, element.id`, ctx.now, ...bindings
  ).toArray().map((row) => historyElement(ctx, row));
}

function historyElement(ctx: HistoryContext, row: ElementRow): HistoryElement {
  const { id, has_removed: hasRemoved } = row;
  const summary = parseJson(row.summary);
  return {
    id, seq: row.seq, at: row.at, action: row.action, kind: row.element_kind, key: row.element_key,
    actor: { kind: row.actor_kind, id: row.actor_id, login: row.actor_login, role: row.actor_role } as ChangeActor,
    name: row.element_name, summary: isRecord(summary) ? summary : {}, refs: parseJson(row.refs),
    get removed(): unknown {
      return hasRemoved === 0 ? null : parseJson(ctx.sql.exec<{ removed: string | null }>(
        "SELECT removed FROM change_element WHERE id = ?", id).one().removed);
    },
    guarded: row.guarded === 1, stateVersion: row.state_version, hasState: row.has_state === 1,
    afterPrint: row.after_print, sourceSeq: row.source_seq
  };
}

export type StoredState = { ok: true; row: StateRow } | { ok: false; issue: RestoreIssueCode };

/** The state before a change in the form of today, or why there is none. */
export function storedState(ctx: HistoryContext, element: HistoryElement): StoredState {
  if (element.stateVersion === null) return { ok: false, issue: "not_restorable" };
  const text = element.hasState ? readBefore(ctx, element) : null;
  if (text === null) return { ok: false, issue: "state_lost" };
  const upgraded = upgradeState(element.kind as ChangeElementKind, text, element.stateVersion);
  return upgraded.ok ? { ok: true, row: upgraded.state } : { ok: false, issue: upgraded.reason };
}

/** The print the element had before a change; null if nobody can tell. As stored, so it fits the prints of that time. */
export function printBefore(ctx: HistoryContext, element: HistoryElement): string | null {
  const row = element.hasState ? parseJson(readBefore(ctx, element)) : null;
  if (!isRecord(row)) return null;
  try { return statePrint(element.kind as ChangeElementKind, row); } catch { return null; }
}

function readBefore(ctx: HistoryContext, element: HistoryElement): string | null {
  return ctx.sql.exec<{ before: string | null }>("SELECT before FROM change_element WHERE id = ?", element.id).one().before;
}

/**
 * Whether these changes, the oldest first, follow each other without another one in between and led to the state with
 * `currentPrint` (null: it does not exist). Only then can they be taken back without losing other work.
 */
export function isUntouchedSince(ctx: HistoryContext, changes: readonly HistoryElement[], currentPrint: string | null): boolean {
  let expected = currentPrint;
  for (let index = changes.length - 1; index >= 0; index -= 1) {
    if (changes[index]!.afterPrint !== expected) return false;
    if (index > 0 && isCreation(changes[index]!)) expected = null;
    else if (index > 0) {
      expected = printBefore(ctx, changes[index]!);
      if (expected === null) return false;
    }
  }
  return true;
}

const UNKNOWN_CHANGE: RestoreLastChange = { actor: { kind: "unknown", id: null, login: null, role: null }, at: null };

/** The last change after the oldest of `taken` that is not one of them; unknown if it left no entry. */
export function lastOtherChange(ctx: HistoryContext, taken: readonly HistoryElement[], kinds: readonly string[]): RestoreLastChange {
  const known = new Set(taken.map((element) => element.id));
  const others = kinds.flatMap((kind) => changesSince(ctx, kind, taken[0]!.key, taken[0]!.seq))
    .filter((element) => !known.has(element.id)).sort((a, b) => a.seq - b.seq);
  const last = others.at(-1);
  return last ? { actor: last.actor, at: last.at } : UNKNOWN_CHANGE;
}
