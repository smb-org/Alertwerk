import type { StoredAlertPlace } from "../overlays/alert-places";
import type { StoredListMember, StoredWidgetPlace } from "./state";

/**
 * What applying a plan has to write, in this order. `source_seq` is the entry whose state comes back, for
 * `change_element.source_seq`. Everything is final: ids, names, references and weights are used as they are.
 *
 * Not in here, because it depends on the moment of writing: `revision`, `updated_at`, the activation of a chat rule and the
 * new address of a scene, which is a secret besides.
 *
 * `doc`, `columns`, `upsert` and `remove` can be large, and together larger than the memory of the object. So they may be
 * read from the history each time they are asked for: take each one once, right before it is written.
 */
export type RestoreStep = RemoveStep | MediaStep | CounterStep | OverlayStep | WidgetStep | ListStep | ListMembersStep | AlertStep | RuleStep | RuleOrderStep |
  SettingsStep;

interface Step { key: string; source_seq: number }

/**
 * Deletes something an import created. `source_seq` is that import, `source_seqs` are all entries that are taken back with
 * it. All of these steps come first, so that names, ids and places are free, and rules before what they point to.
 */
export interface RemoveStep extends Step { kind: "remove"; element_kind: ImportedKind; source_seqs: number[] }

/** Of these an import creates new ones. */
export type ImportedKind = "rule" | "alert" | "list" | "counter" | "widget";

/** `untrash` takes it out of the trash, `values` are written if they are not null. */
export interface MediaStep extends Step {
  kind: "media";
  id: number;
  untrash: boolean;
  values: { name: string; trim_start_ms: number | null; trim_end_ms: number | null; volume: number | null } | null;
}

/**
 * How the value of a counter comes about when the step is applied: `set` replaces it, `add` adds to the value of that
 * moment, so nothing that is counted between plan and applying is lost. A counter that does not exist always has `set`.
 */
export type CounterValue = { set: number } | { add: number };

/**
 * `insert` also takes the name out of `counter_name_tombstones`. The entry has to name what it takes back: in `summary`
 * `source_seqs` and `value`, the value right after. Without that nobody can tell that a reset was taken back already, and it
 * would be added twice. `source_seqs` are only the entries that this step takes back, unlike those of the plan: a selected
 * reset that an earlier restore took back is not among them, or it would still count as taken back without that restore.
 */
export interface CounterStep extends Step {
  kind: "counter";
  op: "insert" | "update";
  label: string;
  goal: number | null;
  value: CounterValue;
  source_seqs: number[];
}

/** Members: `upsert` are written with all their values, `remove` are taken off by user id. An `insert` has no `remove`. */
export interface MemberChanges { upsert: StoredListMember[]; remove: string[] }

export interface ListStep extends Step, MemberChanges { kind: "list"; op: "insert" | "update"; id: number; name: string }

/** Only members change; `user_ids` are all people it is about. The list exists. */
export interface ListMembersStep extends Step, MemberChanges { kind: "list_members"; id: number; user_ids: string[] }

/**
 * `places` are all rows of the alert in `overlay_alert`; null leaves those there are, because the state does not tell. An
 * `insert` is in the first scene then, unless a row that was left says otherwise.
 */
export interface AlertStep extends Step {
  kind: "alert";
  op: "insert" | "update";
  id: number;
  name: string;
  doc: string;
  places: StoredAlertPlace[] | null;
}

/** Of the first scene (`main`) there is only the name, so `id` and `size` are null and it is always an `update`. */
export interface OverlayStep extends Step {
  kind: "overlay";
  op: "insert" | "update";
  id: number | null;
  name: string;
  size: { w: number; h: number } | null;
}

/** `settings` is the text for the column, `places` are all places of the widget. */
export interface WidgetStep extends Step {
  kind: "widget";
  op: "insert" | "update";
  id: number;
  name: string;
  widget_kind: string;
  settings: string;
  places: StoredWidgetPlace[];
}

/** The columns of a rule that are content, as they are stored. */
export interface RuleColumns {
  event_type: string;
  enabled: number;
  name: string;
  conditions: string;
  text_override: string | null;
  cooldown_s: number;
  cooldown_scope: string;
  priority: number;
  is_fallback: number;
  is_legacy_fallback: number;
  include_gifts: number;
  always_actions: string;
  choices: string;
  needs_remote: number;
  tts_user_text: number | null;
}

/**
 * The place of a new rule is in the `rule_order` step of its event type. With `needs_chat_slot` the rule is only allowed to
 * be on once the channel has its slot, although `columns.enabled` is 1.
 */
export interface RuleStep extends Step { kind: "rule"; op: "insert" | "update"; id: number; columns: RuleColumns; needs_chat_slot: boolean }

/**
 * All rules of an event type (`key`) from the first to the last, new ones included. The position is the index.
 * `source_seq` is null if the order only follows from new rules: then it is no element of the entry.
 */
export interface RuleOrderStep { kind: "rule_order"; key: string; source_seq: number | null; record_ids: string[] }

/**
 * The whole content of a group, as `readSettings` gives it, for Topfi with the scene it is in afterwards. A setting that is
 * missing in `values` was never saved.
 */
export interface SettingsStep extends Step { kind: "settings"; values: Record<string, unknown> }

/** Scenes come before whatever is in them. */
const ORDER: ReadonlyArray<RestoreStep["kind"]> =
  ["remove", "media", "list", "list_members", "counter", "overlay", "widget", "alert", "rule", "rule_order", "settings"];

const REMOVAL_ORDER: readonly ImportedKind[] = ["rule", "alert", "list", "counter", "widget"];

/** Sets a property that is read each time by `read`, or right now if its source can get lost until then. */
export function setContent<T>(step: T, name: keyof T & string, isKept: boolean, read: () => unknown): void {
  Object.defineProperty(step, name, { enumerable: true, configurable: true, ...(isKept ? { get: read } : { value: read() }) });
}

/** Topfi is the last of the settings, because its place is stored for the size of the scene. */
export function inOrder(steps: readonly RestoreStep[]): RestoreStep[] {
  const isTopfi = (step: RestoreStep): number => Number(step.kind === "settings" && step.key === "topfi");
  const removal = (step: RestoreStep): number => step.kind === "remove" ? REMOVAL_ORDER.indexOf(step.element_kind) : 0;
  return [...steps].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || removal(a) - removal(b) || isTopfi(a) - isTopfi(b));
}
