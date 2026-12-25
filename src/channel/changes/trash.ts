import { CHANGE_RETENTION_MS, type ChangeActor } from "../../shared/changes";
import { forgetMediaDue, type ChangeContext } from "./context";
import { recordNamed } from "./element";
import { recording } from "./record";

/** Who deleted a medium while an older version ran is not known. */
const UNKNOWN_ACTOR: ChangeActor = { kind: "unknown", id: null, login: null, role: null };

/** Hides a medium everywhere and keeps its file; a medium already marked stays as it is. Needs `forgetMediaDue` afterwards. */
export function trashMedia(ctx: ChangeContext, id: number, now: number): void {
  ctx.sql.exec("UPDATE media SET pending_deletion = 1, trashed_at = ? WHERE id = ? AND pending_deletion = 0", now, id);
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
