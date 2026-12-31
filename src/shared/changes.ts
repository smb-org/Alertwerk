/** How long an entry of the change history stays. */
export const CHANGE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** How long a deleted medium stays in the trash. */
export const MEDIA_TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** Upper limit for the stored states of one channel. */
export const CHANGE_STATE_LIMIT_BYTES = 100 * 1024 * 1024;
/** How many entries one restore may cover. */
export const RESTORE_ENTRY_LIMIT = 200;

// All codes are stored as text without CHECK, so a new one needs no new schema.

export type ChangeActorKind = "user" | "admin_token" | "system" | "unknown";

/** Role of a person when the change was made; `admin` is a super admin. */
export type ChangeActorRole = "owner" | "manager" | "admin";

/** Who made a change, as known at that moment. Only a `user` has id, login and role. */
export type ChangeActor = { kind: ChangeActorKind; id: string | null; login: string | null; role: ChangeActorRole | null };

/**
 * `reset` and `set_value` only concern counters: taking back a reset adds the old value to what was counted since, taking
 * back a set value must not.
 */
export type ChangeAction = "create" | "update" | "delete" | "restore" | "reorder" | "reset" | "set_value" | "rotate" |
  "purge" | "suspend" | "resume" | "authorize" | "migrate" | "import";

export type ChangeElementKind = "alert" | "rule" | "rule_order" | "list" | "list_members" | "counter" | "widget" | "settings" |
  "topfi_secret" | "media" | "webhook_target" | "link" | "channel" | "oauth" | "migration" | "member" |
  "overlay";

/** Why an entry exists besides a normal change: a write the Worker took back, or a restore. */
export type ChangeOrigin = "rollback" | "restore";

/** A medium in the trash, as `GET /media/trash` lists it. */
export interface TrashedMedia {
  id: number;
  name: string;
  kind: string;
  bytes: number;
  /** Of the whole file; a trimmed video plays only its clip. */
  duration_ms: number | null;
  trim_start_ms: number | null;
  trim_end_ms: number | null;
  volume?: number | null;
  trashed_at: number;
  /** When it is deleted for good. */
  expires_at: number;
  /** Who deleted it; `unknown` if a version that ran after a rollback did. */
  actor: ChangeActor;
}

/** Entries per page of `GET /changes` and elements per page of `GET /changes/<seq>`, without and with `limit`. */
export const CHANGE_PAGE_SIZE = 50;
export const CHANGE_PAGE_LIMIT = 100;
/** How many elements of one entry the list names; `element_count` says how many there are. */
export const CHANGE_LIST_ELEMENTS = 5;
/** How many items of one array in a `summary` the list carries. */
export const CHANGE_SUMMARY_ITEMS = 20;
/** A page of details ends with the element that takes it over this size, so it can be shorter than `limit`. */
export const CHANGE_DETAIL_BYTES = 2 * 1024 * 1024;

export interface ChangeListElement {
  kind: ChangeElementKind;
  key: string;
  name: string;
  summary: Record<string, unknown>;
  /**
   * Only if the list cut arrays of `summary`: how many items of each are left out. `GET /changes/<seq>` has them all.
   */
  summary_omitted?: Record<string, number>;
}

/** Codes may be unknown to this version: show them in a general way. */
export interface ChangeListEntry {
  seq: number;
  at: number;
  /** Of an entry that put a medium into the trash: when the medium is deleted for good. Else when the entry goes. */
  expires_at: number;
  actor: ChangeActor;
  action: ChangeAction;
  origin: ChangeOrigin | null;
  reason: string | null;
  /** At most `CHANGE_LIST_ELEMENTS`, and none at all for some entries. */
  elements: ChangeListElement[];
  element_count: number;
  /**
   * Only a cheap hint: there is a stored state, or the medium is still in the trash. It does not say that restoring works
   * or would change anything; only the plan of a restore checks that.
   */
  restorable: boolean;
  /** A state that was stored is gone, to make room for newer ones. */
  state_lost: boolean;
}

/** Somebody who changed something, for the filter `actor=<kind>:<id>` (without an id only `<kind>`). */
export type ChangePerson = Pick<ChangeActor, "kind" | "id" | "login">;

export interface ChangeListResponse {
  /** Newest first: by `at`, then `seq`. */
  entries: ChangeListEntry[];
  /** For `cursor`; null on the last page. */
  next_cursor: string | null;
  /** How many entries `deleted=1` lists over all pages, whatever `kind` is asked for. */
  deleted_count: number;
  /** Entries that match the filters, on all pages. */
  total: number;
  /** Everyone in the history, whatever is filtered. */
  people: ChangePerson[];
}

/** A member of a list in a state: user id, login, display name, time added. */
export type ChangeListMember = [userId: string, login: string, displayName: string, addedAt: number];

/**
 * The content of an element at one moment: its columns, with JSON columns parsed. What cannot be parsed stays text, be it
 * one column or the whole state. Some members of a list have `user_ids`, whom the change was about, and `members`, who of
 * them was on the list.
 */
export type ChangeState = Record<string, unknown> | string;

export interface ChangeDetailElement extends Omit<ChangeListElement, "summary_omitted"> {
  /** Of this element within the history. */
  id: number;
  /** What a rule or an alert pointed to before, with the names of then; null if not stored. Older ones have no names. */
  refs: unknown;
  /** Null for a new element, for an entry that keeps no state, and if the state is gone (`available` is false). */
  before: ChangeState | null;
  /**
   * Null for a deleted element, for an entry that keeps no state, and if the state is unknown (`available` is false): it
   * is only given if it is proven to be the outcome of this change. A counter has `value` only if the entry tells it.
   */
  after: ChangeState | null;
  /** False if `before` or `after` should have a state but it is not known any more. */
  available: boolean;
}

export interface ChangeDetailResponse extends Omit<ChangeListEntry, "elements"> {
  /** One page of them, in the order they were written. */
  elements: ChangeDetailElement[];
  /** How many of `element_count` follow after this page; `?cursor=<next_cursor>` gets them. */
  remaining_elements: number;
  next_cursor: string | null;
}

/** Upper limit for the body of a restore, with thousands of excluded elements of an import. */
export const RESTORE_REQUEST_BYTES = 512 * 1024;
/** How many elements the plan of a restore names, and how many kept ones of each import. */
export const RESTORE_PLAN_ELEMENTS = 500;
export const RESTORE_PLAN_KEPT = 100;
/** The list of related rules ends with the one that takes it over this size. */
export const RESTORE_PLAN_RELATED_BYTES = 2 * 1024 * 1024;

/**
 * What to do with a rule that is connected to the selection. `insert` puts removed variants back and keeps all other work,
 * `replace` brings back the whole state before the removal, `skip` leaves the rule as it is.
 */
export type RestoreRuleMode = "insert" | "replace" | "skip";

/** One stored version of a variant: the entry that removed it, and its place in the rule right before. */
export interface RestoreVersionKey { seq: number; index: number }

/** Body of `POST /changes/restore/plan`. */
export interface RestoreRequest {
  /** 1 to `RESTORE_ENTRY_LIMIT` entries. */
  seqs: number[];
  /** Elements of these entries that stay as they are. They are not fetched because something else needs them, either. */
  exclude?: Array<{ seq: number; kind: string; key: string }>;
  /** Decisions about the rules in `related`. Without one the preselection counts. */
  rules?: Array<{ record_id: string; mode: RestoreRuleMode; versions?: RestoreVersionKey[] }>;
  /**
   * Imports among `seqs` of which everything goes that they created, as long as nobody changed it since and nothing that
   * stays needs it. Selected later changes of it are taken back with it. What is in `exclude` stays.
   */
  remove_imported?: Array<{ seq: number }>;
}

/** Something an import created that stays although the import is taken back. */
export interface KeptImport {
  kind: ChangeElementKind;
  name: string;
  /** `in_use`: a rule that stays or comes back needs it, or it is „Sonst“ and the old one does not come back. */
  reason: "changed" | "in_use";
}

/** What `remove_imported` does with one import. */
export interface ImportRemoval {
  seq: number;
  /** How many elements go. */
  removable: number;
  /** At most `RESTORE_PLAN_KEPT`. */
  kept: KeptImport[];
  /** Only if `kept` was cut: how many more there are. */
  kept_omitted?: number;
}

export type RestoreStatus = "full" | "limited" | "impossible";

export type RestoreIssueCode =
  /** Comes back under `new_name`. */
  | "name_taken"
  /** What it pointed to is gone for good or excluded. `name` is missing if nobody knows it any more. */
  | "alert_missing" | "list_missing" | "webhook_missing" | "media_missing" | "counter_missing"
  /** There is only room for `free` of them. Nothing can be applied until the selection fits. */
  | "limit_reached"
  /** The event type has another rule „Sonst“ by now. */
  | "fallback_exists"
  | "state_lost" | "old_format" | "corrupt"
  /** A rule for chat without a slot comes back switched off; „Sonst“ for chat cannot, because it is always on. */
  | "chat_slot_full"
  /** The placement comes back, the switch stays off. */
  | "topfi_not_configured"
  /** The scene Topfi was in is gone, so it stays in the one of today. */
  | "overlay_missing"
  /**
   * The address of a web page is in no state. `address_kept`: it was changed, and the one of today stays. `address_missing`:
   * the widget comes back without one.
   */
  | "address_kept" | "address_missing"
  /** The history only tells that it happened, for example that something was created or a secret was set. */
  | "not_restorable" | "trim_exceeds_file";

export interface RestoreIssue { code: RestoreIssueCode; name?: string; free?: number }

/** `at` is null if the change was made without an entry. */
export interface RestoreLastChange { actor: ChangeActor; at: number | null }

export interface RestoreElement {
  kind: ChangeElementKind;
  key: string;
  name: string;
  new_name?: string;
  status: RestoreStatus;
  /** Codes may be unknown to this version. None if `status` is `full`. */
  issues: RestoreIssue[];
  /** Somebody changed it since: this is the last change that would be lost. */
  overwrites?: RestoreLastChange;
  /** Not selected, but something selected needs it. */
  required?: true;
  /**
   * It goes: a rule „Sonst“ that a selected restore had put back, and that is unchanged. The one which that restore removed
   * comes back in its place. Everything else in a plan comes back.
   */
  removed?: true;
  source_seqs: number[];
}

/** A removed variant that can be put back. Several with the same `variant` are versions of it: only one can be chosen. */
export interface RelatedVariant extends RestoreVersionKey {
  variant: number;
  weight_pct: number;
  /** As stored. Its ids can mean something else by now, so use `alert_name`. */
  actions: unknown[];
  alert_name: string;
  actor: ChangeActor;
  at: number;
  /** Is put back by the current decision. */
  selected: boolean;
}

/** A variant of the rule as it would be afterwards. A weight can be 0 by rounding. */
export interface RelatedChoice {
  weight_pct: number;
  /** The weight today; null for a variant that is not in the rule of today. */
  previous_weight_pct: number | null;
  /** With the ids that are valid afterwards. */
  actions: unknown[];
}

/** A rule for which there is something to decide or that lost variants with one of the selected alerts. */
export interface RelatedRule {
  record_id: string;
  name: string;
  /** `deleted`: it is gone and its deletion is not selected. */
  state: "unchanged" | "changed" | "deleted";
  /** Who changed or deleted it since. */
  last_change?: RestoreLastChange;
  /** False only for `skip`. */
  selected: boolean;
  modes: RestoreRuleMode[];
  /** The decision that counts, preselected or from the request; null if there must be one first. */
  mode: RestoreRuleMode | null;
  variants: RelatedVariant[];
  /** All variants afterwards; null as long as something has to be decided, for `skip`, and if it is not possible. */
  choices: RelatedChoice[] | null;
}

/** Answer of `POST /changes/restore/plan`. */
export interface RestorePlan {
  /** Changes with the selection, the result and the affected elements, but not with the running value of a counter. */
  plan_id: string;
  /** At most `RESTORE_PLAN_ELEMENTS`. If it has to be cut, those with something to tell come before those that are just `full`. */
  elements: RestoreElement[];
  /** Only if `elements` was cut: how many more there are. */
  elements_omitted?: number;
  /** Cut at `RESTORE_PLAN_RELATED_BYTES`. Rules without a decision come first then, so that every one can get its turn. */
  related: RelatedRule[];
  /** Only if `related` was cut: how many more there are. */
  related_omitted?: number;
  /** One for each of `remove_imported`. */
  imported: ImportRemoval[];
  /** Of all elements, also those left out. */
  counts: { full: number; limited: number; impossible: number };
  /** A rule needs a `mode`, or a variant one of its versions. */
  needs_choice: boolean;
  /** False while a choice is open or a limit is exceeded, and if there is nothing to change. */
  applicable: boolean;
  /** At least one rule for chat is only active once the channel has got its slot. */
  needs_chat_slot: boolean;
}

/** Body of `POST /changes/restore`: the request that was checked, and the plan the user has seen. */
export type RestoreApplyRequest = RestoreRequest & { plan_id: string };

/** A rule for chat that came back. `pending`: it goes on by itself once the channel has its slot. */
export interface RestoreChatRule {
  record_id: string;
  name: string;
  state: "active" | "pending" | "off";
  /**
   * Why it is `off`: all slots are taken or the channel is not active, the channel got none in time, or a list is gone that it
   * needs. None if it was off before, or if somebody changed or deleted the rule while it waited.
   */
  reason?: "chat_slot_full" | "chat_slot_missing" | "list_missing";
}

/** Answer of `POST /changes/restore`. */
export interface RestoreResponse {
  /** The new entry, which can be restored itself. */
  seq: number;
  /** How many elements were changed. What already was as selected is not among them. */
  restored: number;
  chat_rules: RestoreChatRule[];
}

/** 409 of `POST /changes/restore`; nothing was changed. `plan` is the one of now, null if an entry has expired since. */
export interface RestorePlanChanged { error: "plan_changed"; plan: RestorePlan | null }

/**
 * 409 of `POST /changes/restore`; nothing was changed. These events still need something imported that would go, or Topfi
 * where it is, although it would move to another scene.
 */
export interface RestoreInUse { error: "in_use"; used_by: EventUse[] }

/** An event that waits or plays. `id` is its `seq`, `name` its status. */
export interface EventUse { kind: "event"; id: number; name: string }

/**
 * Whether the channel can have active rules for chat: `committed` it has its slot, `available` it could get one, `full`
 * all are taken, `inactive` the channel itself is not active.
 */
export type ChatSlotState = "committed" | "available" | "full" | "inactive";
