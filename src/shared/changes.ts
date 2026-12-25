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
