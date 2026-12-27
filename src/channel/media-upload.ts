import { exceedsChannelMediaQuota, MEDIA_RESERVATION_TTL_MS, MEDIA_UPLOAD_MAX_MS, storeMediaUpload,
  type StoredUpload } from "../media";
import { MAX_CHANNEL_MEDIA_BYTES } from "../shared/media-limits";
import type { ChangeContext } from "./changes/context";
import { ChangeLogError } from "./changes/record";
import { apiError } from "./helpers";
import { readMediaUsage } from "./media-usage";

/**
 * The only place that reads or writes `media_upload_reservation`. A reservation names its file: `reservation_id` is the
 * last part of the key in R2 (`mediaUploadKey`). It is there before the put and goes with the row of the medium, so no
 * file is ever without one of the two. `bytes = 0` always means given up. Nothing here deletes a file.
 */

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
 * their time do not count, but they stay: they are all that still names their file.
 */
export function reserveUpload(ctx: ChangeContext, id: string, bytes: number, now: number, replacedBytes?: number): boolean {
  let isReserved = false;
  ctx.transaction(() => {
    const usage = readMediaUsage(ctx.sql, now);
    const reserved = ctx.sql.exec<{ count: number; bytes: number }>(
      `SELECT COUNT(CASE WHEN bytes > 0 THEN 1 END) AS count, COALESCE(SUM(bytes), 0) AS bytes
       FROM media_upload_reservation WHERE created_at > ?`, now - MEDIA_RESERVATION_TTL_MS).one();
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

/** Only while no put has begun: afterwards the reservation is what still names the file. */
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
export async function runUpload({ env, changes, channelId, request, replacedBytes }: UploadInput,
  finish: (media: StoredUpload, save: SaveUpload) => Promise<Response>): Promise<Response> {
  let reservationId: string | null = null;
  let hasPutStarted = false;
  try {
    const result = await storeMediaUpload(request, env, channelId, {
      reserve: (id, bytes, now) => {
        if (!reserveUpload(changes, id, bytes, now, replacedBytes)) return false;
        reservationId = id;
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
