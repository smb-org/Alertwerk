import type { ChangeElementKind } from "../../shared/changes";
import { MAIN_OVERLAY } from "../constants";
import { isRecord, parseJson } from "../helpers";
import { isAlertPlaceList, withMainPlace } from "../overlays/alert-places";
import { SCHEMA_VERSION } from "../schema";
import { alertReferences, ruleReferences } from "./references";
import { statePrint } from "./state";

/** The first version that stores states. */
const FIRST_STATE_VERSION = 17;

/** A stored state as `ElementState.row` has it: JSON columns stay text. */
export type StateRow = Record<string, unknown>;

type JsonColumns = Partial<Record<ChangeElementKind, readonly string[]>>;

/** Those of the version that first stored the kind: 18 for widgets, `FIRST_STATE_VERSION` for all others. */
const JSON_COLUMNS: JsonColumns = { alert: ["doc"], rule: ["conditions", "always_actions", "choices"],
  widget: ["settings"] };

/**
 * What a migration to `version` changed in the stored form of an element. `upgrade` gets every kind and returns the ones it
 * does not concern as they are, or null if a state cannot be converted. The JSON columns it gets can be parsed. New ones
 * are named in `jsonColumns`: only states from `version` on must have them.
 */
export interface StateUpgrade {
  version: number;
  jsonColumns?: JsonColumns;
  upgrade(kind: ChangeElementKind, row: StateRow): StateRow | null;
}

/** Since then an alert is in the first scene only if its places say so; before, it was unless they switched it off there. */
const MAIN_PLACE_VERSION = 22;

/** A state that names no places at all, from before the scenes, still names none. */
function nameMainPlace(row: StateRow): StateRow {
  // A damaged list stays as it is, for `hasForm` to refuse.
  return isAlertPlaceList(row.places) ? { ...row, places: withMainPlace(row.places) } : row;
}

/**
 * A stored state as it is, except that an alert names the first scene as it does today. Without that, one from before
 * version 22 would look like that of an alert which is not there. Everything else has to stay, so that the print is still
 * that of its time.
 */
export function readableState(kind: ChangeElementKind, row: StateRow, version: number | null): StateRow {
  return kind === "alert" && version !== null && version < MAIN_PLACE_VERSION ? nameMainPlace(row) : row;
}

/** `statePrint` of a stored state, to compare with a stored `after_print` of its time. */
export function storedPrint(kind: ChangeElementKind, row: StateRow, version: number | null): string {
  return statePrint(kind, readableState(kind, row, version));
}

/**
 * One step for every migration after version 17 that changes a stored form, a new column included, in ascending order.
 * `tests/fixtures/changes` has an example of every version. The actions in `change_element.removed` have no version of
 * their own: a step that changes actions of rules has to be applied to them too.
 */
const STATE_UPGRADES: readonly StateUpgrade[] = [
  // Videos got their own volume; before, every one played unchanged.
  { version: 20, upgrade: (kind, row) => kind === "media" ? { ...row, volume: null } : row },
  { version: MAIN_PLACE_VERSION, upgrade: (kind, row) => kind === "alert" ? nameMainPlace(row) : row }
];

export type UpgradedState = { ok: true; state: StateRow } | { ok: false; reason: "old_format" | "corrupt" };

/**
 * Brings the text of a stored state (`change_element.before`) to the current version. `corrupt` means that it or one of
 * its JSON columns is missing or cannot be read, or that it lacks what the kind needs. `old_format` means that this version does not
 * know the format: no step leads here, or the state is from a later version and was kept over a rollback.
 *
 * Whether the content is allowed today, and whether what it points to exists, is not checked here.
 */
export function upgradeState(kind: ChangeElementKind, state: string, fromVersion: number,
  target: { version: number; steps: readonly StateUpgrade[] } = { version: SCHEMA_VERSION, steps: STATE_UPGRADES }): UpgradedState {
  if (!Number.isInteger(fromVersion) || fromVersion < FIRST_STATE_VERSION || fromVersion > target.version) {
    return { ok: false, reason: "old_format" };
  }
  const stored = parseJson(state);
  const columns = [JSON_COLUMNS, ...target.steps.filter((step) => step.version <= fromVersion).map((step) => step.jsonColumns)]
    .flatMap((added) => added?.[kind] ?? []);
  if (!isRecord(stored) || !hasReadableJson(stored, columns)) return { ok: false, reason: "corrupt" };
  let row: StateRow | null = stored;
  for (const step of target.steps) {
    if (step.version <= fromVersion) continue;
    row = step.upgrade(kind, row);
    if (row === null) return { ok: false, reason: "old_format" };
  }
  if (!hasForm(kind, row)) return { ok: false, reason: fromVersion < target.version ? "old_format" : "corrupt" };
  return { ok: true, state: row };
}

function hasReadableJson(row: StateRow, columns: readonly string[]): boolean {
  return columns.every((column) => typeof row[column] === "string" && parseJson(row[column]) !== null);
}

/** Whether everything is there without which the element could not be written again. */
function hasForm(kind: ChangeElementKind, row: StateRow): boolean {
  const texts = (...columns: string[]): boolean => columns.every((column) => typeof row[column] === "string");
  const numbers = (...columns: string[]): boolean => columns.every((column) => Number.isSafeInteger(row[column]));
  const optional = (type: "string" | "number", ...columns: string[]): boolean =>
    columns.every((column) => row[column] === null || typeof row[column] === type);
  const json = (column: string): unknown => parseJson(row[column] as string);
  switch (kind) {
    case "alert":
      return texts("record_id", "name", "doc") && numbers("id", "revision") && alertReferences(json("doc")) !== null &&
        (row.places === undefined || isAlertPlaceList(row.places)); // Missing in older states.
    case "rule":
      return texts("record_id", "event_type", "name", "cooldown_scope", "conditions", "always_actions", "choices") &&
        numbers("id", "position", "enabled", "cooldown_s", "priority", "is_fallback", "is_legacy_fallback", "include_gifts", "revision") &&
        optional("string", "text_override") && optional("number", "tts_user_text") &&
        ruleReferences({ conditions: json("conditions"), always_actions: json("always_actions"), choices: json("choices") }) !== null;
    case "rule_order":
      return isTextList(row.record_ids);
    case "list":
      return texts("record_id", "name") && numbers("id", "system", "revision") && isMemberList(row.members);
    case "list_members":
      return isTextList(row.user_ids) && isMemberList(row.members);
    case "counter":
      return texts("name", "label") && numbers("value") && optional("number", "goal");
    case "widget":
      return texts("record_id", "kind", "name", "settings") && numbers("id", "revision") && isPlaceList(row.places);
    case "overlay":
      // Of the first scene there is only the name.
      return texts("record_id", "name") && (row.record_id === MAIN_OVERLAY || numbers("id", "w", "h", "revision"));
    case "media":
      return texts("name", "kind") && numbers("id") && optional("number", "trim_start_ms", "trim_end_ms", "volume");
    case "settings":
      // `readSettings` keeps a broken setting like this. No group has a setting with this name.
      return !Object.hasOwn(row, "unreadable") && (row.overlay === undefined || typeof row.overlay === "string");
    default:
      return false; // Nothing of the other kinds is ever stored or restored.
  }
}

function isTextList(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** See `StoredWidgetPlace`. */
function isPlaceList(value: unknown): boolean {
  return Array.isArray(value) && value.every((place: unknown) => Array.isArray(place) && place.length === 4 &&
    typeof place[0] === "string" && place.slice(1).every((number) => Number.isFinite(number)));
}

/** See `StoredListMember`. */
function isMemberList(value: unknown): boolean {
  return Array.isArray(value) && value.every((member: unknown) => Array.isArray(member) && member.length === 4 &&
    isTextList(member.slice(0, 3)) && Number.isSafeInteger(member[3]));
}
