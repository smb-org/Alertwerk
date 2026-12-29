import type { ChangeElementKind } from "../../shared/changes";
import { MAIN_OVERLAY } from "../constants";
import { parseJson } from "../helpers";
import type { ChangeContext } from "./context";
import { elementChange, membersChange } from "./element";
import { recording, type ElementChange } from "./record";
import { CONFIG_ROUTE_GROUPS, type SettingsGroup } from "./settings";
import { pickMembersState, readElementState, type ElementState, type StoredListMember } from "./state";

/** The kinds of which an import deletes every record and creates new ones, with where their keys are. */
const REPLACED = [["rule", "SELECT record_id AS key FROM rule ORDER BY event_type, position, id"],
  ["alert", "SELECT record_id AS key FROM alert ORDER BY id"],
  ["list", "SELECT record_id AS key FROM user_list WHERE system = 0 ORDER BY id"],
  ["widget", "SELECT record_id AS key FROM widget ORDER BY id"]] as const;
const SYSTEM_LISTS = "SELECT record_id AS key FROM user_list WHERE system = 1 ORDER BY id";
const COUNTERS = "SELECT name AS key FROM counter ORDER BY name";
/** Without the first scene, which has no record and always exists. */
const OVERLAYS = "SELECT record_id AS key FROM overlay ORDER BY id";

/** The settings an import can change; Topfi is not among them. */
const IMPORTED_SETTINGS: readonly SettingsGroup[] = [...CONFIG_ROUTE_GROUPS, "voice"];

/**
 * All elements of an import, whose writes are made by `replace` on the way: first every record it deletes, with its state,
 * then what it changed in place (members of the blocklist, counters, settings) with its scenes, changed or created, then
 * every other record it created. A created one has only its print. All states are protected. An imported counter has its new
 * value in `summary`, and `was_reserved` if its name was reserved for a deleted counter; `replace` lifts that.
 *
 * The states of the deleted records are given away one by one, because together they can be nearly as large as the memory
 * of the object. So use the result once, and only for `recordChange` within the transaction of the import. Errors of
 * `replace` pass through unchanged.
 */
export function* importElements(ctx: ChangeContext, replace: () => void): Generator<ElementChange, void, undefined> {
  const keys = (query: string): string[] =>
    recording(() => ctx.sql.exec<{ key: string }>(query).toArray().map((row) => row.key));
  const read = (kind: ChangeElementKind, key: string): ElementState | null => recording(() => readElementState(ctx, kind, key));
  const readAll = (kind: ChangeElementKind, all: readonly string[]): Map<string, ElementState | null> =>
    new Map(all.map((key) => [key, read(kind, key)]));

  // Everything is read before `replace` deletes anything: a rule without its alerts no longer tells which they were.
  for (const [kind, query] of REPLACED) {
    for (const key of keys(query)) yield change(kind, key, read(kind, key), null);
  }
  const lists = readAll("list", keys(SYSTEM_LISTS));
  const counters = readAll("counter", keys(COUNTERS));
  const settings = readAll("settings", IMPORTED_SETTINGS);
  const overlays = readAll("overlay", [MAIN_OVERLAY, ...keys(OVERLAYS)]);
  const reserved = recording(() => {
    const names = parseJson(ctx.readKv("counter_name_tombstones"));
    return new Set<unknown>(Array.isArray(names) ? names : []);
  });

  replace();

  for (const [key, before] of lists) {
    const after = read("list", key);
    const element = recording(() => before && after ? changedMembers(before, after) : null);
    if (element) yield element;
  }
  for (const key of new Set([...counters.keys(), ...keys(COUNTERS)])) {
    const [before, after] = [counters.get(key) ?? null, read("counter", key)];
    if (before && after && before.print === after.print && before.row.value === after.row.value) continue;
    const element = change("counter", key, before, after);
    yield after ? { ...element, summary: { ...element.summary, value: after.row.value,
      ...(reserved.has(key) ? { was_reserved: true } : {}) } } : element;
  }
  for (const [key, before] of settings) {
    const after = read("settings", key);
    if (before?.print !== after?.print) yield change("settings", key, before, after);
  }
  for (const key of [MAIN_OVERLAY, ...keys(OVERLAYS)]) {
    const [before, after] = [overlays.get(key) ?? null, read("overlay", key)];
    if (before?.print !== after?.print) yield change("overlay", key, before, after);
  }
  for (const [kind, query] of REPLACED) {
    for (const key of keys(query)) yield change(kind, key, null, read(kind, key));
  }
}

/**
 * At least so many bytes will the states of the deleted records take: their texts without names of columns and escapes.
 * Never more than they really take, so a refusal because of it is always right.
 */
export function minimumImportBytes(ctx: Pick<ChangeContext, "sql">): number {
  const bytes = (...columns: string[]): string =>
    columns.map((column) => `COALESCE(LENGTH(CAST(${column} AS BLOB)), 0)`).join(" + ");
  return recording(() => ctx.sql.exec<{ bytes: number }>(
    `SELECT (SELECT COALESCE(SUM(${bytes("name", "doc")}), 0) FROM alert)
       + (SELECT COALESCE(SUM(${bytes("name", "conditions", "always_actions", "choices", "text_override")}), 0) FROM rule)
       + (SELECT COALESCE(SUM(${bytes("user_id", "login", "display_name", "added_at")}), 0) FROM list_member
          WHERE list_id IN (SELECT id FROM user_list WHERE system = 0)) AS bytes`).one().bytes);
}

function change(kind: ChangeElementKind, key: string, before: ElementState | null, after: ElementState | null): ElementChange {
  return { ...recording(() => elementChange(kind, key, before, after)), guarded: true };
}

/** Only the people who were added, removed or got other names; null if there are none. */
function changedMembers(before: ElementState, after: ElementState): ElementChange | null {
  const people = (list: ElementState): Map<string, string> => new Map((list.row.members as StoredListMember[])
    .map(([id, login, displayName]) => [id, JSON.stringify([login, displayName])]));
  const [old, now] = [people(before), people(after)];
  const changed = [...new Set([...old.keys(), ...now.keys()])].filter((id) => old.get(id) !== now.get(id));
  if (changed.length === 0) return null;
  return { ...membersChange(before.key, pickMembersState(before, changed), pickMembersState(after, changed)), guarded: true };
}
