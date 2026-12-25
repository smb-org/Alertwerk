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

export type ChangeAction = "create" | "update" | "delete" | "restore" | "reorder" | "reset" | "rotate" | "purge" |
  "suspend" | "resume" | "authorize" | "migrate" | "import";

export type ChangeElementKind = "alert" | "rule" | "rule_order" | "list" | "list_members" | "counter" | "settings" |
  "topfi_secret" | "media" | "webhook_target" | "link" | "channel" | "oauth" | "migration";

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

export interface ChangeListResponse {
  /** Newest first: by `at`, then `seq`. */
  entries: ChangeListEntry[];
  /** For `cursor`; null on the last page. */
  next_cursor: string | null;
  /** How many entries `deleted=1` lists over all pages, whatever `kind` is asked for. */
  deleted_count: number;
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
