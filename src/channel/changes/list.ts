import {
  CHANGE_DETAIL_BYTES, CHANGE_LIST_ELEMENTS, CHANGE_PAGE_LIMIT, CHANGE_PAGE_SIZE, CHANGE_SUMMARY_ITEMS,
  MEDIA_TRASH_RETENTION_MS, type ChangeActor, type ChangeDetailElement, type ChangeDetailResponse, type ChangeElementKind,
  type ChangeListElement, type ChangeListEntry, type ChangeListResponse, type ChangeListMember, type ChangeState
} from "../../shared/changes";
import { isRecord, parseJson } from "../helpers";
import type { ChangeContext } from "./context";
import { listFilter, listPeople } from "./list-filter";
import { readSettings } from "./settings";
import { isInMain } from "../overlays/alert-places";
import { readElementState, readMembersState, statePrint, type StoredListMember } from "./state";
import { readableState } from "./upgrade";

// Reading the history. Nothing here writes, and whatever has expired is left out although it may still be stored.

type ReadContext = Pick<ChangeContext, "sql" | "readKv">;

/** Where a record of a kind lives, for the kinds whose records can be missing and have a key that is never read twice. */
const RECORDS = [["alert", "SELECT record_id FROM alert"], ["rule", "SELECT record_id FROM rule"],
  ["list", "SELECT record_id FROM user_list"], ["counter", "SELECT name FROM counter"],
  ["widget", "SELECT record_id FROM widget"], ["overlay", "SELECT record_id FROM overlay"]] as const;

/** Kinds of which a stored state can be applied again. Media have their own rule. */
const RESTORABLE: readonly ChangeElementKind[] = ["alert", "rule", "rule_order", "list", "list_members", "counter", "overlay",
  "widget", "settings"];

const KINDS: readonly string[] = [...RESTORABLE, "media", "topfi_secret", "webhook_target", "link", "channel", "oauth",
  "migration", "member"];

/** Kinds of which `readElementState` can tell what there is today. */
const READABLE: readonly string[] = ["alert", "rule", "rule_order", "list", "counter", "widget", "overlay", "settings", "media"];

const JSON_COLUMNS: Record<string, readonly string[]> = { alert: ["doc"], rule: ["conditions", "always_actions", "choices"],
  widget: ["settings"] };

const MEDIA_OPERATION = /^media-trash:([0-9]+):([0-9]+)$/u;

interface EntryRow {
  [column: string]: SqlStorageValue;
  seq: number;
  at: number;
  expires_at: number;
  actor_kind: string;
  actor_id: string | null;
  actor_login: string | null;
  actor_role: string | null;
  action: string;
  origin: string | null;
  reason: string | null;
  operation_id: string | null;
}

interface ElementRow {
  [column: string]: SqlStorageValue;
  id: number;
  element_kind: string;
  element_key: string;
  element_name: string;
  summary: string;
}

const ENTRY_COLUMNS = "seq, at, expires_at, actor_kind, actor_id, actor_login, actor_role, action, origin, reason, operation_id";

/** `GET /changes`. */
export function listChanges(ctx: ReadContext, params: URLSearchParams, now: number): Response {
  const query = readQuery(params, ["kind", "deleted", "cursor", "limit", "actor", "since", "q"]);
  const filter = listFilter(ctx, params);
  const kind = params.get("kind");
  const deleted = params.get("deleted");
  const cursor = params.get("cursor");
  const position = cursor === null ? null : /^([0-9]{1,15}):([0-9]{1,15})$/u.exec(cursor);
  if (!query || !filter || (kind !== null && !KINDS.includes(kind)) || (deleted !== null && deleted !== "0" && deleted !== "1") ||
      (cursor !== null && !position)) return invalidQuery();

  const missing = deletedEntries(ctx, now);
  const conditions = ["expires_at > ?", ...filter.conditions];
  const bindings: SqlStorageValue[] = [now, ...filter.bindings];
  if (deleted === "1") {
    const seqs = [...missing].filter(([, kinds]) => kind === null || kinds.has(kind)).map(([seq]) => seq);
    // One parameter for all of them: a query takes at most 100.
    conditions.push("seq IN (SELECT value FROM json_each(?))");
    bindings.push(JSON.stringify(seqs));
  } else if (kind !== null) {
    conditions.push("EXISTS (SELECT 1 FROM change_element WHERE change_element.seq = change_entry.seq AND element_kind = ?)");
    bindings.push(kind);
  }
  // Without the cursor: how many entries match, whatever page this is.
  const matching = ctx.sql.exec<{ count: number }>(
    `SELECT COUNT(*) AS count FROM change_entry WHERE ${conditions.join(" AND ")}`, ...bindings).one().count;
  if (position) {
    conditions.push("(at, seq) < (?, ?)");
    bindings.push(Number(position[1]), Number(position[2]));
  }
  const rows = ctx.sql.exec<EntryRow>(
    `SELECT ${ENTRY_COLUMNS} FROM change_entry WHERE ${conditions.join(" AND ")} ORDER BY at DESC, seq DESC LIMIT ?`,
    ...bindings, query.limit + 1).toArray();
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return answer({
    entries: page.map((entry) => listEntry(ctx, entry, now)),
    next_cursor: rows.length > page.length && last ? `${String(last.at)}:${String(last.seq)}` : null,
    deleted_count: missing.size, total: matching, people: listPeople(ctx, now)
  } satisfies ChangeListResponse);
}

/** `GET /changes/<seq>`. */
export function readChange(ctx: ReadContext, seq: number, params: URLSearchParams, now: number): Response {
  const query = readQuery(params, ["cursor", "limit"]);
  const cursor = params.get("cursor");
  if (!query || (cursor !== null && !/^[0-9]{1,15}$/u.test(cursor))) return invalidQuery();
  const entry = ctx.sql.exec<EntryRow>(`SELECT ${ENTRY_COLUMNS} FROM change_entry WHERE seq = ? AND expires_at > ?`,
    seq, now).toArray()[0];
  if (!entry) return failure("change_not_found", 404);

  const after = Number(cursor ?? 0);
  const rows = ctx.sql.exec<ElementRow>(
    `SELECT id, element_kind, element_key, element_name, summary FROM change_element
     WHERE seq = ? AND id > ? ORDER BY id LIMIT ?`, seq, after, query.limit).toArray();
  const elements: ChangeDetailElement[] = [];
  let size = 0;
  for (const row of rows) {
    const element = detailElement(ctx, entry, row);
    elements.push(element);
    size += JSON.stringify(element).length;
    if (size >= CHANGE_DETAIL_BYTES) break;
  }
  const lastId = elements.at(-1)?.id ?? after;
  const remaining = ctx.sql.exec<{ count: number }>(
    "SELECT COUNT(*) AS count FROM change_element WHERE seq = ? AND id > ?", seq, lastId).one().count;
  return answer({ ...listEntry(ctx, entry, now), elements, remaining_elements: remaining,
    next_cursor: remaining > 0 ? String(lastId) : null } satisfies ChangeDetailResponse);
}

/** Null if there is an unknown parameter or `limit` is not from 1 to the most a page takes. */
function readQuery(params: URLSearchParams, allowed: readonly string[]): { limit: number } | null {
  if ([...params.keys()].some((key) => !allowed.includes(key))) return null;
  const limit = params.get("limit");
  if (limit === null) return { limit: CHANGE_PAGE_SIZE };
  return /^[1-9][0-9]{0,2}$/u.test(limit) && Number(limit) <= CHANGE_PAGE_LIMIT ? { limit: Number(limit) } : null;
}

function listEntry(ctx: ReadContext, entry: EntryRow, now: number): ChangeListEntry {
  // No column that is stored behind `before` is read, so no state is loaded.
  const elements = ctx.sql.exec<ElementRow>(
    `SELECT id, element_kind, element_key, element_name, summary FROM change_element WHERE seq = ? ORDER BY id LIMIT ?`,
    entry.seq, CHANGE_LIST_ELEMENTS).toArray();
  const counted = ctx.sql.exec<{ count: number; lost: number | null }>(
    `SELECT COUNT(*) AS count, MAX(state_version IS NOT NULL AND before IS NULL) AS lost
     FROM change_element WHERE seq = ?`, entry.seq).one();
  const trashedAt = trashedByEntry(ctx, entry);
  return {
    seq: entry.seq, at: entry.at,
    expires_at: trashedAt === null ? entry.expires_at : trashedAt + MEDIA_TRASH_RETENTION_MS,
    actor: { kind: entry.actor_kind, id: entry.actor_id, login: entry.actor_login, role: entry.actor_role } as ChangeActor,
    action: entry.action as ChangeListEntry["action"], origin: entry.origin as ChangeListEntry["origin"], reason: entry.reason,
    elements: elements.map(listElement), element_count: counted.count,
    restorable: isRestorable(ctx, entry, now), state_lost: counted.lost === 1
  };
}

function listElement(row: ElementRow): ChangeListElement {
  const omitted: Record<string, number> = {};
  const summary = Object.fromEntries(Object.entries(readSummary(row.summary)).map(([key, value]) => {
    if (!Array.isArray(value) || value.length <= CHANGE_SUMMARY_ITEMS) return [key, value];
    omitted[key] = value.length - CHANGE_SUMMARY_ITEMS;
    return [key, (value as unknown[]).slice(0, CHANGE_SUMMARY_ITEMS)];
  }));
  return { kind: row.element_kind as ChangeElementKind, key: row.element_key, name: row.element_name, summary,
    ...(Object.keys(omitted).length > 0 ? { summary_omitted: omitted } : {}) };
}

function readSummary(text: string): Record<string, unknown> {
  const summary = parseJson(text);
  return isRecord(summary) ? summary : {};
}

/**
 * Since when the medium of this entry is in the trash because of it; null for other entries, and if the medium has been
 * restored, deleted again or deleted for good since.
 */
function trashedByEntry(ctx: ReadContext, entry: EntryRow): number | null {
  const trash = MEDIA_OPERATION.exec(entry.operation_id ?? "");
  if (!trash) return null;
  return ctx.sql.exec("SELECT 1 FROM media WHERE id = ? AND trashed_at = ?", Number(trash[1]), Number(trash[2]))
    .toArray().length > 0 ? Number(trash[2]) : null;
}

/** See `ChangeListEntry.restorable`. */
function isRestorable(ctx: ReadContext, entry: EntryRow, now: number): boolean {
  // Only a copied scene is created with states of others. It stays, and so does what is in it.
  if (entry.action === "create") return false;
  // A replaced file: the old one was gone, so there is no way back.
  if (entry.origin === "rollback" || entry.reason?.startsWith("media_file")) return false;
  const trashedSince = now - MEDIA_TRASH_RETENTION_MS;
  // Also without a state: media deleted during a rollback.
  if (MEDIA_OPERATION.test(entry.operation_id ?? "")) return (trashedByEntry(ctx, entry) ?? 0) > trashedSince;
  const hasState = ctx.sql.exec(
    `SELECT 1 FROM change_element WHERE seq = ? AND element_kind IN (SELECT value FROM json_each(?)) AND before IS NOT NULL
     LIMIT 1`, entry.seq, JSON.stringify(RESTORABLE)).toArray().length > 0;
  // An older version of a medium can be applied while its file is there.
  return hasState || ctx.sql.exec(
    `SELECT 1 FROM change_element AS element JOIN media ON media.id = CAST(element.element_key AS INTEGER)
     WHERE element.seq = ? AND element.element_kind = 'media' AND element.before IS NOT NULL
       AND (media.pending_deletion = 0 OR media.trashed_at > ?) LIMIT 1`, entry.seq, trashedSince).toArray().length > 0;
}

/**
 * The entries that deleted something which is still missing and has a stored state or is in the trash, each with the kinds
 * of what is missing. For every element only its newest deletion counts. It looks up what is missing instead of looking
 * through the states, except for the members of lists.
 *
 * Its cost, paid by every page of the list for `deleted_count`: the index rows of all alerts, rules, lists, counters,
 * widgets and scenes in the history, one row per missing one, the media, every removal of members with its `summary`, also by the restore of
 * a whole list, its `before` if `summary` does not name the ids, and all members of each list such a removal is from.
 */
function deletedEntries(ctx: ReadContext, now: number): Map<number, Set<string>> {
  const found = new Map<number, Set<string>>();
  const add = (seq: number, kind: string): void => {
    found.set(seq, (found.get(seq) ?? new Set()).add(kind));
  };
  for (const [kind, records] of RECORDS) {
    // The newest row of a record that is gone is its deletion. A rejected creation that was taken back has no state.
    for (const { seq } of ctx.sql.exec<{ seq: number }>(
      `SELECT DISTINCT latest.seq AS seq FROM (
         SELECT element_key, MAX(seq) AS seq FROM change_element WHERE element_kind = ? AND element_key NOT IN (${records})
         GROUP BY element_key) AS latest
       JOIN change_element AS element
         ON element.element_kind = ? AND element.element_key = latest.element_key AND element.seq = latest.seq
       JOIN change_entry AS entry ON entry.seq = latest.seq
       WHERE element.state_version IS NOT NULL AND element.before IS NOT NULL AND element.after_print IS NULL
         AND entry.expires_at > ?`,
      kind, kind, now)) add(seq, kind);
  }
  for (const { seq } of ctx.sql.exec<{ seq: number }>(
    `SELECT entry.seq AS seq FROM media
     JOIN change_entry AS entry ON entry.operation_id = 'media-trash:' || media.id || ':' || media.trashed_at
     WHERE media.trashed_at > ? AND entry.expires_at > ?`, now - MEDIA_TRASH_RETENTION_MS, now)) add(seq, "media");
  for (const seq of removedMembers(ctx, now)) add(seq, "list_members");
  return found;
}

/**
 * Entries that removed somebody who is still not on the list; for every person only the newest removal. `summary` names the
 * removed by login, which can change or pass to somebody else, so their ids come from `before`: the one place where
 * the list reads states. A restore of a whole list names the ids itself (`removed_ids`), so its `before` is not read.
 */
function removedMembers(ctx: ReadContext, now: number): Set<number> {
  const found = new Set<number>();
  const seen = new Set<string>();
  const present = new Map<string, Set<string>>();
  // Row by row, so only one state is in memory. A broken `summary` must not fail the query.
  for (const row of ctx.sql.exec<{ seq: number; list: string; list_id: number; summary: string; before: string | null }>(
    `SELECT element.seq AS seq, element.element_key AS list, user_list.id AS list_id, element.summary AS summary,
       CASE WHEN json_type(element.summary, '$.removed_ids') = 'array' THEN NULL ELSE element.before END AS before
     FROM change_element AS element
     JOIN change_entry AS entry ON entry.seq = element.seq
     JOIN user_list ON user_list.record_id = element.element_key
     WHERE element.element_kind IN ('list', 'list_members') AND element.before IS NOT NULL AND entry.expires_at > ?
       AND CASE WHEN json_valid(element.summary) THEN json_type(element.summary, '$.removed') END = 'array'
     ORDER BY element.seq DESC`, now)) {
    const removed = removedIds(readSummary(row.summary), row.before);
    let members = present.get(row.list);
    if (!members) {
      members = new Set(ctx.sql.exec<{ user_id: string }>("SELECT user_id FROM list_member WHERE list_id = ?", row.list_id)
        .toArray().map((member) => member.user_id));
      present.set(row.list, members);
    }
    for (const userId of removed) {
      const person = `${row.list}\n${userId}`;
      if (seen.has(person)) continue;
      seen.add(person);
      if (!members.has(userId)) found.add(row.seq);
    }
  }
  return found;
}

function removedIds(summary: Record<string, unknown>, before: string | null): string[] {
  if (Array.isArray(summary.removed_ids)) return summary.removed_ids.map(String);
  const state = parseJson(before);
  if (!isRecord(state) || !Array.isArray(state.members)) return [];
  const logins = new Set(summary.removed as unknown[]);
  return (state.members as StoredListMember[]).filter(([, login]) => logins.has(login)).map(([id]) => id);
}

/** A state and whether it is known; a known state can be that there is nothing. */
interface Known { state: ChangeState | null; known: boolean }

const UNKNOWN: Known = { state: null, known: false };
const NOTHING: Known = { state: null, known: true };

function detailElement(ctx: ReadContext, entry: EntryRow, row: ElementRow): ChangeDetailElement {
  const stored = ctx.sql.exec<{ refs: string | null; state_version: number | null; before: string | null;
    after_print: string | null }>(
    "SELECT refs, state_version, before, after_print FROM change_element WHERE id = ?", row.id).one();
  const kind = row.element_kind;
  const isLost = stored.state_version !== null && stored.before === null;
  const before = stored.before === null ? null : publicState(kind, stored.before, stored.state_version);
  // Without a print there is nothing afterwards: a deletion, or an entry that only names the element.
  const after = stored.after_print === null ? NOTHING : stateAfter(ctx, entry, row, before, stored.after_print);
  return {
    id: row.id, kind: kind as ChangeElementKind, key: row.element_key, name: row.element_name,
    summary: readSummary(row.summary), refs: parseJson(stored.refs), before, after: after.state,
    // A rollback keeps no state although there was one.
    available: !isLost && after.known && !(entry.origin === "rollback" && stored.state_version === null)
  };
}

/** A stored state as it is answered: what cannot be parsed stays text. */
function publicState(kind: string, text: string, version: number | null): ChangeState {
  const row = parseJson(text);
  return isRecord(row) ? publicRow(kind, readableState(kind as ChangeElementKind, row, version)) : text;
}

/** With JSON columns parsed. `in_main: false` says that an alert is not in the first scene, as in `summary.fields`. */
function publicRow(kind: string, row: Record<string, unknown>): Record<string, unknown> {
  const columns = JSON_COLUMNS[kind] ?? [];
  const parsed = Object.fromEntries(Object.entries(row).map(([column, value]) => {
    if (!columns.includes(column) || typeof value !== "string") return [column, value];
    try { return [column, JSON.parse(value) as unknown]; } catch { return [column, value]; }
  }));
  return kind === "alert" && Array.isArray(row.places) && !isInMain(row.places) ? { ...parsed, in_main: false } : parsed;
}

/**
 * The state before the next change of the element, or else what there is today, but only if it has the content that was
 * recorded as the outcome: changes without an entry, of another kind (members of a list, a new rule for an order) or with
 * a removed entry would otherwise be shown as part of this one.
 */
function stateAfter(ctx: ReadContext, entry: EntryRow, element: ElementRow, before: ChangeState | null,
  print: string): Known {
  const { element_kind: kind, element_key: key } = element;
  const { seq } = entry;
  if (kind === "list_members") return membersAfter(ctx, seq, key, before, print);
  const proven = (stored: unknown, version: number | null): Known => {
    if (!isRecord(stored)) return UNKNOWN;
    const row = readableState(kind as ChangeElementKind, stored, version);
    try {
      if (statePrint(kind as ChangeElementKind, row) !== print) return UNKNOWN;
    } catch { return UNKNOWN; }
    const state = publicRow(kind, row);
    // The value of a counter is no part of the print and moves with events: only what the entry itself tells.
    if (kind === "counter") {
      const value = entry.action === "reset" ? 0 : readSummary(element.summary).value;
      delete state.value;
      if (typeof value === "number") state.value = value;
    }
    return { state, known: true };
  };
  // Entries that only name the element, with neither a state nor a print, changed nothing of it.
  const next = ctx.sql.exec<{ state_version: number | null; before: string | null }>(
    `SELECT element.state_version, element.before FROM change_element AS element
     JOIN change_entry AS entry ON entry.seq = element.seq
     WHERE element.element_kind = ? AND element.element_key = ? AND element.seq > ?
       AND (element.state_version IS NOT NULL OR element.after_print IS NOT NULL OR entry.origin = 'rollback')
     ORDER BY element.seq LIMIT 1`, kind, key, seq).toArray()[0];
  if (next) return proven(parseJson(next.before), next.state_version);
  if (!READABLE.includes(kind) || (kind === "settings" && readSettings(ctx, key) === null)) return UNKNOWN;
  return proven(readElementState(ctx, kind as ChangeElementKind, key)?.row, null);
}

/**
 * The same for some members of a list: every person from the next change that names them, or from the next state of the
 * whole list, or else from the list today.
 */
function membersAfter(ctx: ReadContext, seq: number, listRecordId: string, before: ChangeState | null,
  print: string): Known {
  if (!isRecord(before) || !Array.isArray(before.user_ids)) return UNKNOWN;
  const userIds = before.user_ids as string[];
  const open = new Set(userIds);
  const members: ChangeListMember[] = [];
  const take = (state: Record<string, unknown>, covered: Iterable<string>): void => {
    const listed = new Map((Array.isArray(state.members) ? state.members as ChangeListMember[] : [])
      .map((member) => [member[0], member]));
    for (const id of [...covered]) {
      if (!open.delete(id)) continue;
      const member = listed.get(id);
      if (member) members.push(member);
    }
  };
  for (const next of ctx.sql.exec<{ element_kind: string; state_version: number | null; before: string | null }>(
    `SELECT element_kind, state_version, before FROM change_element
     WHERE element_kind IN ('list', 'list_members') AND element_key = ? AND seq > ? ORDER BY seq`, listRecordId, seq)) {
    if (next.state_version === null) continue;
    const state = parseJson(next.before);
    if (!isRecord(state)) {
      // Whom a lost change of members was about is not known; a lost state of the list only says less.
      if (next.element_kind === "list_members") return UNKNOWN;
      continue;
    }
    take(state, next.element_kind === "list" ? open : Array.isArray(state.user_ids) ? state.user_ids as string[] : []);
    if (open.size === 0) break;
  }
  if (open.size > 0) {
    const current = readMembersState(ctx, listRecordId, [...open]);
    if (!current) return UNKNOWN;
    take(current.row, open);
  }
  members.sort((left, right) => left[0] < right[0] ? -1 : 1);
  const state = { user_ids: userIds, members };
  return statePrint("list_members", state) === print ? { state, known: true } : UNKNOWN;
}

function answer(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function failure(error: string, status: number): Response {
  return answer({ error }, status);
}

function invalidQuery(): Response {
  return failure("invalid_changes_query", 400);
}
