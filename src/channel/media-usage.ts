import { MEDIA_TRASH_RETENTION_MS } from "../shared/changes";
import { MAX_CHANNEL_MEDIA_BYTES, MAX_CHANNEL_MEDIA_COUNT, type MediaUsage } from "../shared/media-limits";

/**
 * The only place that counts media against the quota, for the upload check and for display. Media in the trash or marked
 * for deletion count until their file is gone. What is past its time in the trash is no longer listed there and only waits
 * for the cleanup, so it is `deleting`. Reservations of running uploads are not part of it, the upload check adds them.
 */
export function readMediaUsage(sql: SqlStorage, now: number): MediaUsage {
  const { trashed_count, trashed_bytes, ...used } = sql.exec<{ count: number; bytes: number; deleting: number;
    trashed_count: number; trashed_bytes: number }>(
    `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes,
       COUNT(CASE WHEN pending_deletion = 1 AND (trashed_at IS NULL OR trashed_at <= ?1) THEN 1 END) AS deleting,
       COUNT(CASE WHEN trashed_at > ?1 THEN 1 END) AS trashed_count,
       COALESCE(SUM(CASE WHEN trashed_at > ?1 THEN bytes END), 0) AS trashed_bytes
     FROM media WHERE r2_key NOT LIKE 'default/%'`, now - MEDIA_TRASH_RETENTION_MS).one();
  return { ...used, trashed: { count: trashed_count, bytes: trashed_bytes }, max_count: MAX_CHANNEL_MEDIA_COUNT, max_bytes: MAX_CHANNEL_MEDIA_BYTES };
}
