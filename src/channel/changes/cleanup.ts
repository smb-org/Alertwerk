import { MEDIA_TRASH_RETENTION_MS } from "../../shared/changes";
import { deleteMediaObject } from "../../media";
import { CLEANUP_INTERVAL_MS, MAIN_OVERLAY, R2_CLEANUP_DURATION_MS } from "../constants";
import { isRecord, parseJson } from "../helpers";
import { systemActor } from "./actor";
import { SCHEMA_VERSION } from "../schema";
import { forgetMediaDue, storedSchemaVersion, type ChangeContext } from "./context";
import { recordNamed } from "./element";
import { recording, releaseStates } from "./record";

/**
 * `{ at, ids }`: media whose final deletion failed or was interrupted, and when it is tried again. The ids are in the order
 * of their last attempt, the longest ago first.
 */
const PURGE_RETRY_KEY = "change_purge_retry_at";
/** When removing expired entries is tried again after an error. */
const TRIM_RETRY_KEY = "change_trim_retry_at";
/** One import can have thousands of elements and 100 MB, so a tick is also limited by what it really deletes. */
const TRIM_ELEMENT_LIMIT = 2_000;
const TRIM_BYTE_LIMIT = 8 * 1024 * 1024;

/**
 * Before the migration there are no tables, and `nextWake` can already run then. After a rollback from a later version
 * nothing is deleted for good, because only that version knows what it still needs.
 */
export function canCleanUp(ctx: ChangeContext): boolean {
  return storedSchemaVersion(ctx) === SCHEMA_VERSION;
}

type Bucket = { delete(key: string): Promise<unknown> };

/** The entry about the final deletion of a medium. Who writes it first, a person or the cleanup, is the only one. */
export function purgeOperationId(id: number): string {
  return `media-purge:${String(id)}`;
}

/**
 * Removes expired entries with their elements, the oldest first, and returns how many entries are gone. If an entry has
 * too many elements for one run, it loses only some of them and goes itself with the last. Nobody misses them: expired
 * entries are neither shown nor extended any more. What only these entries could bring back of the scenes goes with them.
 */
export function trimChanges(ctx: ChangeContext, now: number, limit = 500): number {
  let removed = 0;
  ctx.transaction(() => {
    let elements = 0;
    let deletedBytes = 0;
    let stateBytes = 0;
    let guardedBytes = 0;
    const isFull = (): boolean => elements >= TRIM_ELEMENT_LIMIT || deletedBytes >= TRIM_BYTE_LIMIT;
    let hasDeleted = false;
    const expired = ctx.sql.exec<{ seq: number }>(
      "SELECT seq FROM change_entry WHERE expires_at <= ? ORDER BY expires_at, seq LIMIT ?", now, limit).toArray();
    for (const { seq } of expired) {
      let last: number | null = null;
      let isComplete = true;
      // Only sizes, never the states. Row by row, because SQLite passes over a state to reach what is stored behind it.
      for (const element of ctx.sql.exec<{ id: number; state_bytes: number; guarded: number; text_length: number }>(
        `SELECT id, state_bytes, guarded, LENGTH(summary) + COALESCE(LENGTH(refs), 0) AS text_length FROM change_element WHERE seq = ? ORDER BY id`, seq)) {
        if (isFull()) { isComplete = false; break; }
        last = element.id;
        elements += 1;
        deletedBytes += element.state_bytes + element.text_length;
        stateBytes += element.state_bytes;
        if (element.guarded === 1) guardedBytes += element.state_bytes;
      }
      if (last !== null) {
        ctx.sql.exec("DELETE FROM change_element WHERE seq = ? AND id <= ?", seq, last);
        hasDeleted = true;
      }
      if (!isComplete) break;
      ctx.sql.exec("DELETE FROM change_entry WHERE seq = ?", seq);
      removed += 1;
    }
    releaseStates(ctx, stateBytes, guardedBytes);
    if (hasDeleted) removeDormantPlaces(ctx);
  });
  return removed;
}

/**
 * Places in deleted scenes and of deleted alerts count for nobody, until they are brought back. So a place goes once the
 * history knows neither the missing scene nor the alert or widget any more. Any earlier, its missing place would look like a
 * change somebody made. Only asks the index of the elements, never a state.
 */
function removeDormantPlaces({ sql }: ChangeContext): void {
  const isGone = (place: string): string => `${place}.overlay <> '${MAIN_OVERLAY}' AND
    NOT EXISTS (SELECT 1 FROM overlay AS scene WHERE scene.record_id = ${place}.overlay)`;
  const isForgotten = (kind: string, key: string): string =>
    `NOT EXISTS (SELECT 1 FROM change_element WHERE element_kind = '${kind}' AND element_key = ${key})`;
  sql.exec(`DELETE FROM overlay_alert AS place WHERE ${isForgotten("alert", "place.alert_record_id")} AND
    CASE WHEN ${isGone("place")} THEN ${isForgotten("overlay", "place.overlay")}
      ELSE NOT EXISTS (SELECT 1 FROM alert WHERE record_id = place.alert_record_id) END`);
  sql.exec(`DELETE FROM widget_place AS place WHERE ${isGone("place")} AND ${isForgotten("overlay", "place.overlay")} AND
    ${isForgotten("widget", "(SELECT record_id FROM widget WHERE id = place.widget_id)")}`);
}

/** `trimChanges` for the alarm: an error is logged and tried again after an hour, so it can neither stop nor repeat the tick. */
export function trimDueChanges(ctx: ChangeContext, now: number): void {
  if (!canCleanUp(ctx) || readTime(ctx, TRIM_RETRY_KEY) > now) return;
  try { recording(() => trimChanges(ctx, now)); }
  catch { ctx.writeKv(TRIM_RETRY_KEY, String(now + CLEANUP_INTERVAL_MS)); }
}

/**
 * Finally deletes media whose time in the trash is over, and finishes what was begun. First `trashed_at` is cleared and the
 * entry written, from then on the medium cannot be restored; then the file goes, then the row. Without the entry nothing is
 * deleted. Every step can be repeated. What fails is tried again every hour, and so is what an interruption leaves behind:
 * that is noted before R2 is asked.
 */
export async function purgeDueMedia(ctx: ChangeContext, bucket: Bucket, now: number, limit = 5,
  deadlineAt = Date.now() + R2_CLEANUP_DURATION_MS): Promise<void> {
  const before = readPurgeRetry(ctx);
  const failed = new Set(before.ids);
  const attempted = new Set<number>();
  const retryAt = now + CLEANUP_INTERVAL_MS;
  let hasFailed = false;
  try {
    while (attempted.size < limit && Date.now() < deadlineAt) {
      // Read again for every file: during the last one a medium may have been restored or emptied by hand.
      const medium = pendingMedia(ctx, before).find((candidate) => candidate.dueAt <= now && !attempted.has(candidate.id));
      if (!medium) break;
      attempted.add(medium.id);
      // To the end, so that media which fail every time take turns with the others.
      failed.delete(medium.id);
      failed.add(medium.id);
      writePurgeRetry(ctx, retryAt, failed);
      try {
        await purgeMedium(ctx, { delete: (key) => settleBefore(bucket.delete(key), deadlineAt) }, medium, now);
        failed.delete(medium.id);
      } catch (error) {
        hasFailed = true;
        // Without the message: it may name the key of the file.
        console.error(`media_purge_failed: ${error instanceof Error ? error.name : "unknown"}`);
      }
    }
    if (attempted.size > 0) writePurgeRetry(ctx, hasFailed ? retryAt : before.at, failed);
  } finally { forgetMediaDue(ctx); }
}

/** Whether `purgeDueMedia` has something to do. */
export function isMediaPurgeDue(ctx: ChangeContext, now: number): boolean {
  if (!canCleanUp(ctx)) return false;
  const dueAt = mediaDueAt(ctx);
  return dueAt !== null && dueAt <= now;
}

/**
 * When the cleanup has to run next, possibly in the past; null if nothing will ever be due. While files are being deleted
 * (`isPurging`), the end of that run plans again. Until then an alarm for media could do nothing and would only repeat.
 */
export function nextChangeDueAt(ctx: ChangeContext, now: number, isPurging = false): number | null {
  if (!canCleanUp(ctx)) return null;
  const expiresAt = ctx.sql.exec<{ at: number | null }>("SELECT MIN(expires_at) AS at FROM change_entry").one().at;
  const candidates = expiresAt === null ? [] : [Math.max(expiresAt, readTime(ctx, TRIM_RETRY_KEY))];
  const dueAt = mediaDueAt(ctx);
  if (dueAt !== null) candidates.push(isPurging ? Math.max(dueAt, now + CLEANUP_INTERVAL_MS) : dueAt);
  return candidates.length === 0 ? null : Math.min(...candidates);
}

/** Kept in memory, because every alert asks several times and there is no index for it. */
function mediaDueAt(ctx: ChangeContext): number | null {
  if (ctx.mediaDue?.at !== undefined) return ctx.mediaDue.at;
  const times = pendingMedia(ctx, readPurgeRetry(ctx)).map((medium) => medium.dueAt);
  const dueAt = times.length === 0 ? null : Math.min(...times);
  if (ctx.mediaDue) ctx.mediaDue.at = dueAt;
  return dueAt;
}

interface PendingMedium { id: number; r2_key: string; name: string; trashed_at: number | null; dueAt: number }

/**
 * All media in the trash or being deleted, in the order of their deletion, begun ones first. Failed ones come last, in the
 * order of their last attempt, so that no number of bad files keeps the others waiting. After an error the trash waits as
 * a whole, but what was emptied by hand since then is due at once. Starter media belong to all channels and are never
 * deleted.
 */
function pendingMedia(ctx: ChangeContext, retry: PurgeRetry): PendingMedium[] {
  const attempts = new Map([...retry.ids].map((id, index) => [id, index]));
  const attempt = (medium: { id: number }): number => attempts.get(medium.id) ?? -1;
  return ctx.sql.exec<{ id: number; r2_key: string; name: string; trashed_at: number | null }>(
    `SELECT id, r2_key, name, trashed_at FROM media WHERE pending_deletion = 1 AND r2_key NOT LIKE 'default/%'`).toArray()
    .map((medium) => {
      const dueAt = medium.trashed_at === null ? 0 : medium.trashed_at + MEDIA_TRASH_RETENTION_MS;
      const waits = medium.trashed_at !== null || retry.ids.has(medium.id);
      return { ...medium, dueAt: waits ? Math.max(dueAt, retry.at) : dueAt };
    })
    .sort((left, right) => attempt(left) - attempt(right) ||
      (left.trashed_at ?? 0) - (right.trashed_at ?? 0) || left.id - right.id);
}

async function purgeMedium(ctx: ChangeContext, bucket: Bucket, medium: PendingMedium, now: number): Promise<void> {
  await deleteMediaObject(medium.r2_key, bucket,
    () => { ctx.sql.exec("DELETE FROM media WHERE id = ? AND pending_deletion = 1 AND trashed_at IS NULL", medium.id); },
    () => {
      ctx.transaction(() => {
        ctx.sql.exec("UPDATE media SET trashed_at = NULL WHERE id = ?", medium.id);
        recordPurge(ctx, medium, medium.trashed_at === null ? "deletion_resumed" : "trash_expired", now);
      });
    });
}

/** Keeps no state, so a full history cannot refuse it. */
function recordPurge(ctx: ChangeContext, medium: PendingMedium, reason: string, now: number): void {
  const operationId = purgeOperationId(medium.id);
  const isRecorded = recording(() =>
    ctx.sql.exec("SELECT 1 FROM change_entry WHERE operation_id = ?", operationId).toArray().length > 0);
  if (!isRecorded) recordNamed(ctx, { kind: "media", key: String(medium.id), name: medium.name, action: "purge",
    actor: systemActor, reason, operationId, now });
}

/** R2 cannot be cancelled. If it answers after all, the file is gone, and deleting it again does no harm. */
export async function settleBefore<T>(work: Promise<T>, deadlineAt: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { reject(new DOMException("r2_delete_timeout", "TimeoutError")); }, Math.max(1, deadlineAt - Date.now()));
  });
  try { return await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
}

interface PurgeRetry { at: number; ids: ReadonlySet<number> }

function readPurgeRetry(ctx: ChangeContext): PurgeRetry {
  const stored = parseJson(ctx.readKv(PURGE_RETRY_KEY));
  return isRecord(stored) && Number.isSafeInteger(stored.at) && Array.isArray(stored.ids)
    ? { at: stored.at as number, ids: new Set(stored.ids as number[]) } : { at: 0, ids: new Set() };
}

function writePurgeRetry(ctx: ChangeContext, at: number, ids: ReadonlySet<number>): void {
  ctx.writeKv(PURGE_RETRY_KEY, ids.size === 0 ? "null" : JSON.stringify({ at, ids: [...ids] }));
}

function readTime(ctx: ChangeContext, key: string): number {
  return Number(ctx.readKv(key)) || 0;
}
