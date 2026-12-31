import { CHANGE_RETENTION_MS, MEDIA_TRASH_RETENTION_MS, type ChangeActor, type TrashedMedia } from "../../shared/changes";
import { forgetMediaDue, type ChangeContext } from "./context";
import { recordNamed } from "./element";
import { recording } from "./record";

/** Who deleted a medium while an older version ran is not known. */
const UNKNOWN_ACTOR: ChangeActor = { kind: "unknown", id: null, login: null, role: null };

/** Hides a medium everywhere and keeps its file; a medium already marked stays as it is. Needs `forgetMediaDue` afterwards. */
export function trashMedia(ctx: ChangeContext, id: number, now: number): void {
  ctx.sql.exec("UPDATE media SET pending_deletion = 1, trashed_at = ? WHERE id = ? AND pending_deletion = 0", now, id);
}

/**
 * Takes a medium out of the trash and returns whether it was there. One whose time there is over cannot be taken out any
 * more: it is no longer listed and only waits for the cleanup. Needs `forgetMediaDue` afterwards.
 */
export function restoreMedia(ctx: Pick<ChangeContext, "sql">, id: number, now: number): boolean {
  return ctx.sql.exec(`UPDATE media SET pending_deletion = 0, trashed_at = NULL WHERE id = ? AND trashed_at > ? RETURNING id`,
    id, now - MEDIA_TRASH_RETENTION_MS).toArray().length > 0;
}

/** What is in the trash, the last deleted first, each with the person of its entry. */
export function listTrash(ctx: Pick<ChangeContext, "sql">, now: number): TrashedMedia[] {
  return ctx.sql.exec<{ id: number; name: string; kind: string; bytes: number; duration_ms: number | null;
    trim_start_ms: number | null; trim_end_ms: number | null; volume: number | null; trashed_at: number }>(
    `SELECT id, name, kind, bytes, duration_ms, trim_start_ms, trim_end_ms, volume, trashed_at FROM media WHERE trashed_at > ? ORDER BY trashed_at DESC, id DESC`,
    now - MEDIA_TRASH_RETENTION_MS).toArray().map((medium) => ({
    ...medium,
    expires_at: medium.trashed_at + MEDIA_TRASH_RETENTION_MS,
    actor: ctx.sql.exec<{ kind: ChangeActor["kind"]; id: string | null; login: string | null; role: ChangeActor["role"] }>(
      `SELECT actor_kind AS kind, actor_id AS id, actor_login AS login, actor_role AS role FROM change_entry
       WHERE operation_id = ?`, trashOperationId(medium.id, medium.trashed_at)).toArray()[0] ?? UNKNOWN_ACTOR
  }));
}

/** The file of a medium that is listed in the trash, or null. Only the preview of the trash may deliver it. */
export function trashedMediaKey(ctx: Pick<ChangeContext, "sql">, id: number, now: number): string | null {
  return ctx.sql.exec<{ r2_key: string }>("SELECT r2_key FROM media WHERE id = ? AND trashed_at > ?",
    id, now - MEDIA_TRASH_RETENTION_MS).toArray()[0]?.r2_key ?? null;
}

/** One deletion of one medium has one entry, whoever writes it. */
export function trashOperationId(id: number, trashedAt: number): string {
  return `media-trash:${String(id)}:${String(trashedAt)}`;
}

/**
 * Writes the missing entries for media in the trash: a version that ran after a rollback deleted them without one. Their
 * state before is unknown, so none is stored and the limit of the history is not asked. A deletion so old that its entry
 * would have expired gets none. Returns how many were written. Never throws, because it runs at every start of the object;
 * what fails is logged and tried again at the next one.
 */
export function recordFallbackTrash(ctx: ChangeContext, now: number): number {
  let recorded = 0;
  try {
    const trashed = recording(() => ctx.sql.exec<{ id: number; name: string; trashed_at: number }>(
      "SELECT id, name, trashed_at FROM media WHERE trashed_at > ? ORDER BY trashed_at, id", now - CHANGE_RETENTION_MS)
      .toArray());
    for (const medium of trashed) {
      const operationId = trashOperationId(medium.id, medium.trashed_at);
      let missing = false;
      try {
        ctx.transaction(() => recording(() => {
          missing = ctx.sql.exec("SELECT 1 FROM change_entry WHERE operation_id = ?", operationId).toArray().length === 0;
          if (missing) recordNamed(ctx, { kind: "media", key: String(medium.id), name: medium.name, action: "delete",
            actor: UNKNOWN_ACTOR, reason: "fallback", operationId, now: medium.trashed_at });
        }));
        if (missing) recorded += 1;
      } catch { /* Logged by `recording`. The others may still succeed. */ }
    }
  } catch { /* Logged by `recording`. */ }
  forgetMediaDue(ctx);
  return recorded;
}

/**
 * Whether a file may still be delivered. An own file needs a row that is not being deleted; starter assets and TTS clips
 * have none. Reads `pending_deletion`, which exists on every schema version, unlike `trashed_at`.
 */
export function isServableMedia(ctx: Pick<ChangeContext, "sql">, key: string): boolean {
  return !key.startsWith("c/") ||
    ctx.sql.exec("SELECT 1 FROM media WHERE r2_key = ? AND pending_deletion = 0", key).toArray().length > 0;
}
