import { exceedsChannelMediaQuota, MEDIA_RESERVATION_TTL_MS, MEDIA_UPLOAD_MAX_MS, mediaUploadKey,
  storeMediaUpload, type StoredUpload } from "../media";
import { MAX_CHANNEL_MEDIA_BYTES } from "../shared/media-limits";
import { canCleanUp, settleBefore } from "./changes/cleanup";
import type { ChangeContext } from "./changes/context";
import { ChangeLogError } from "./changes/record";
import { CLEANUP_INTERVAL_MS, R2_CLEANUP_DURATION_MS } from "./constants";
import { apiError, isTwitchId } from "./helpers";
import { readMediaUsage } from "./media-usage";

/**
 * The only place that reads or writes `media_upload_reservation`. A reservation names its file: `reservation_id` is the
 * last part of the key in R2 (`mediaUploadKey`). It is there before the put and goes with the row of the medium, so no
 * file is ever without one of the two. `bytes = 0` always means given up. Only `cleanUpUploads`
 * deletes files, called by the alarm.
 */

/** When leftovers are tried again after an error or an interruption. */
const CLEANUP_RETRY_KEY = "upload_cleanup_retry_at";
/** R2 takes them in one call. */
const CLEANUP_LIMIT = 100;
/** How many uploads may be given up within `MEDIA_RESERVATION_TTL_MS`: their files are in R2 outside the quota. */
const ABANDONED_LIMIT = 10;

/** The reservation is gone, given up or too old, so its file may be deleted at any time and must not get a row. */
export class UploadExpiredError extends Error {
  constructor() {
    super("upload_timeout");
    this.name = "UploadExpiredError";
  }
}

/**
 * Checks the quota and reserves, in one transaction; false if it does not fit. For a new file of an existing medium,
 * `replacedBytes` is the size of the old one: only the growth counts, and the number of media stays. Reservations past
 * their time do not count, but they stay: they are all that still names their file. Too many uploads given up lately are
 * refused as well; older ones do not count there either, so an R2 that deletes nothing never blocks uploads for good.
 */
export function reserveUpload(ctx: ChangeContext, id: string, bytes: number, now: number, replacedBytes?: number): boolean {
  let isReserved = false;
  ctx.transaction(() => {
    const usage = readMediaUsage(ctx.sql, now);
    const reserved = ctx.sql.exec<{ count: number; abandoned: number; bytes: number }>(
      `SELECT COUNT(CASE WHEN bytes > 0 THEN 1 END) AS count, COUNT(CASE WHEN bytes = 0 THEN 1 END) AS abandoned,
         COALESCE(SUM(bytes), 0) AS bytes
       FROM media_upload_reservation WHERE created_at > ?`, now - MEDIA_RESERVATION_TTL_MS).one();
    if (reserved.abandoned >= ABANDONED_LIMIT) return;
    const usedBytes = usage.bytes + reserved.bytes;
    const growth = replacedBytes === undefined ? bytes : Math.max(0, bytes - replacedBytes);
    if (replacedBytes === undefined ? exceedsChannelMediaQuota(usage.count + reserved.count, usedBytes, bytes)
      : growth > 0 && usedBytes + growth > MAX_CHANNEL_MEDIA_BYTES) return;
    // Without growth one byte, because 0 means given up.
    ctx.sql.exec("INSERT INTO media_upload_reservation (reservation_id, bytes, created_at) VALUES (?, ?, ?)",
      id, Math.max(1, growth), now);
    isReserved = true;
  });
  return isReserved;
}

/**
 * Ends the reservation of a stored file. Call it inside the transaction that writes the row of the medium: if it throws,
 * nothing of that may stay. It checks the reservation itself, so any wait before it is fine.
 */
export function commitUpload(ctx: Pick<ChangeContext, "sql">, id: string, now: number): void {
  const isCommitted = ctx.sql.exec(`DELETE FROM media_upload_reservation
    WHERE reservation_id = ? AND bytes > 0 AND created_at > ? RETURNING reservation_id`, id, now - MEDIA_UPLOAD_MAX_MS)
    .toArray().length > 0;
  if (!isCommitted) throw new UploadExpiredError();
}

/** Only while there is no file without a row: before the put or after its deletion. Otherwise only this still names it. */
export function releaseUpload(ctx: Pick<ChangeContext, "sql">, id: string): void {
  ctx.sql.exec("DELETE FROM media_upload_reservation WHERE reservation_id = ?", id);
}

/** The put has begun, but there will be no medium: frees the quota at once and leaves the file to the alarm. */
export function abandonUpload(ctx: Pick<ChangeContext, "sql">, id: string): void {
  ctx.sql.exec("UPDATE media_upload_reservation SET bytes = 0 WHERE reservation_id = ?", id);
}

export interface UploadInput {
  env: Env;
  changes: ChangeContext;
  channelId: string;
  request: Request;
  /** Size of the file that is replaced; leave it out for a new medium. */
  replacedBytes?: number;
  /**
   * Plans the next alarm. Called right after the reservation without an `await` in between, so that both are stored
   * together: from then on the file is cleaned up even if the object dies, and also in a suspended channel.
   */
  wake(): void;
}

/**
 * Writes the row of the medium and its entry with `write` and ends the reservation, in one transaction. Null if all of it
 * is stored, otherwise the answer to the request, and nothing is. A `ChangeLogError` passes through.
 */
export type SaveUpload = (write: () => void) => Response | null;

/**
 * Reserves, stores the file and lets `finish` save it. However this ends, also with an exception, a file that is not saved
 * stays named by its reservation.
 */
export async function runUpload({ env, changes, channelId, request, replacedBytes, wake }: UploadInput,
  finish: (media: StoredUpload, save: SaveUpload) => Promise<Response>): Promise<Response> {
  let reservationId: string | null = null;
  let hasPutStarted = false;
  try {
    const result = await storeMediaUpload(request, env, channelId, {
      reserve: (id, bytes, now) => {
        if (!reserveUpload(changes, id, bytes, now, replacedBytes)) return false;
        reservationId = id;
        wake();
        return true;
      },
      putStarted: () => { hasPutStarted = true; }
    });
    if (!result.ok) return apiError(result.error, result.status);
    return await finish(result.media, (write) => {
      try {
        changes.transaction(() => {
          commitUpload(changes, reservationId!, Date.now());
          write();
        });
        return null;
      } catch (error) {
        if (error instanceof ChangeLogError) throw error;
        return error instanceof UploadExpiredError ? apiError("upload_timeout", 408) : apiError("media_metadata_failed", 500);
      }
    });
  } finally {
    // After a commit there is no reservation any more, and neither of the two does anything.
    if (reservationId !== null) settleUpload(changes, reservationId, hasPutStarted);
  }
}

/** If this fails, the age of the reservation ends the upload, and the answer to the request stays what it is. */
function settleUpload(ctx: ChangeContext, id: string, hasPutStarted: boolean): void {
  try { if (hasPutStarted) abandonUpload(ctx, id); else releaseUpload(ctx, id); }
  catch (error) { console.error(`media_upload_settle_failed: ${error instanceof Error ? error.name : "unknown"}`); }
}

/**
 * When leftovers of uploads have to be cleaned up next, possibly in the past; null if there are none. While files are being
 * deleted (`isPurging`), the end of that run plans again, see `nextChangeDueAt`. Before the next try is allowed, that time
 * is the answer without a look at the table; if nothing is left by then, the alarm finds nothing to do.
 */
export function nextUploadCleanupAt(ctx: ChangeContext, now: number, isPurging = false): number | null {
  if (!canCleanUp(ctx) || channelOf(ctx) === null) return null;
  const planned = (dueAt: number): number => isPurging ? Math.max(dueAt, now + CLEANUP_INTERVAL_MS) : dueAt;
  const retryAt = Number(ctx.readKv(CLEANUP_RETRY_KEY)) || 0;
  if (retryAt > now) return planned(retryAt);
  const oldest = ctx.sql.exec<{ at: number | null }>("SELECT MIN(created_at) AS at FROM media_upload_reservation").one().at;
  return oldest === null ? null : planned(Math.max(oldest + MEDIA_RESERVATION_TTL_MS, retryAt));
}

/** Whether `cleanUpUploads` has something to do. */
export function isUploadCleanupDue(ctx: ChangeContext, now: number): boolean {
  const dueAt = nextUploadCleanupAt(ctx, now);
  return dueAt !== null && dueAt <= now;
}

/**
 * Deletes the files of uploads that never became a medium, the oldest first, and then their reservations. By then no upload
 * can still save its file, see `commitUpload`. A file with a row of a medium stays, whatever state that is in. What fails
 * is tried again every hour, and so is what an interruption leaves behind: that is noted before anything else.
 */
export async function cleanUpUploads(ctx: ChangeContext, bucket: { delete(keys: string[]): Promise<unknown> }, now: number,
  deadlineAt = Date.now() + R2_CLEANUP_DURATION_MS): Promise<void> {
  const channelId = channelOf(ctx);
  if (channelId === null || !isUploadCleanupDue(ctx, now)) return;
  ctx.writeKv(CLEANUP_RETRY_KEY, String(now + CLEANUP_INTERVAL_MS));
  try {
    const leftovers: Array<{ id: string; key: string }> = [];
    ctx.transaction(() => {
      const due = ctx.sql.exec<{ id: string }>(`SELECT reservation_id AS id FROM media_upload_reservation
        WHERE created_at <= ? ORDER BY created_at, reservation_id LIMIT ?`, now - MEDIA_RESERVATION_TTL_MS, CLEANUP_LIMIT).toArray();
      for (const { id } of due) {
        const key = mediaUploadKey(channelId, id);
        if (ctx.sql.exec("SELECT 1 FROM media WHERE r2_key = ?", key).toArray().length > 0) releaseUpload(ctx, id);
        else leftovers.push({ id, key });
      }
    });
    if (leftovers.length > 0) await settleBefore(bucket.delete(leftovers.map(({ key }) => key)), deadlineAt);
    ctx.transaction(() => {
      for (const { id } of leftovers) releaseUpload(ctx, id);
      ctx.writeKv(CLEANUP_RETRY_KEY, "0");
    });
  } catch (error) {
    // Without the message: it may name the key of a file.
    console.error(`upload_cleanup_failed: ${error instanceof Error ? error.name : "unknown"}`);
  }
}

/** Without its channel no file can be named. Every upload needs one, so there is nothing to clean up either. */
function channelOf(ctx: ChangeContext): string | null {
  const channelId = ctx.readKv("channel_id");
  return isTwitchId(channelId) ? channelId : null;
}
