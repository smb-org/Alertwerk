import type { ChangeActor, ChangeElementKind, RestoreIssueCode, RestoreLastChange, RestoreRequest, RestoreRuleMode,
  RestoreVersionKey } from "../../shared/changes";
import { RESTORE_ENTRY_LIMIT } from "../../shared/changes";
import { isRecord, parseJson } from "../helpers";
import type { ChangeContext } from "./context";
import { statePrint } from "./state";
import { upgradeState, type StateRow } from "./upgrade";

// What a restore needs to know of the history. Nothing here writes, and what has expired is not found.

/** `now` decides what has expired. */
export interface HistoryContext extends Pick<ChangeContext, "sql" | "readKv"> { now: number }

/** One element of an entry without its state, which can be large and is read by `storedState` only when it is needed. */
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
  removed: unknown;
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
  if (!isRecord(value) || !hasOnly(value, ["seqs", "exclude", "rules"]) || !Array.isArray(value.seqs)) return null;
  const { seqs, exclude = [], rules = [] } = value;
  if (seqs.length < 1 || seqs.length > RESTORE_ENTRY_LIMIT || !seqs.every(isSeq)) return null;
  if (!Array.isArray(exclude) || exclude.length > EXCLUDE_LIMIT || !Array.isArray(rules) || rules.length > RULE_LIMIT) return null;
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
      versions: versions.map(({ seq, index }) => ({ seq, index })).sort(order) })).sort(order)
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

function readElements(ctx: HistoryContext, condition: string, ...bindings: SqlStorageValue[]): HistoryElement[] {
  return ctx.sql.exec<{ id: number; seq: number; at: number; actor_kind: string; actor_id: string | null;
    actor_login: string | null; actor_role: string | null; action: string; element_kind: string; element_key: string;
    element_name: string; summary: string; refs: string | null; removed: string | null; state_version: number | null;
    has_state: number; after_print: string | null; source_seq: number | null }>(
    `SELECT element.id, element.seq, entry.at, entry.actor_kind, entry.actor_id, entry.actor_login, entry.actor_role,
       entry.action, element.element_kind, element.element_key, element.element_name, element.summary, element.refs,
       element.removed, element.state_version, element.before IS NOT NULL AS has_state, element.after_print,
       element.source_seq
     FROM change_element AS element JOIN change_entry AS entry ON entry.seq = element.seq
     WHERE entry.expires_at > ? AND ${condition} ORDER BY element.seq, element.id`, ctx.now, ...bindings
  ).toArray().map((row) => {
    const summary = parseJson(row.summary);
    return {
      id: row.id, seq: row.seq, at: row.at, action: row.action, kind: row.element_kind, key: row.element_key,
      actor: { kind: row.actor_kind, id: row.actor_id, login: row.actor_login, role: row.actor_role } as ChangeActor,
      name: row.element_name, summary: isRecord(summary) ? summary : {}, refs: parseJson(row.refs),
      removed: parseJson(row.removed), stateVersion: row.state_version, hasState: row.has_state === 1,
      afterPrint: row.after_print, sourceSeq: row.source_seq
    };
  });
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
    if (index > 0) {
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
