import { MAX_CHANNEL_MEDIA_BYTES, MAX_CHANNEL_MEDIA_COUNT, type MediaUsage } from "../shared/media-limits";

/**
 * The only place that counts media against the quota, for the upload check and for display. Media marked for deletion
 * count until their file is gone. Reservations of running uploads are not part of it, the upload check adds them.
 */
export function readMediaUsage(sql: SqlStorage): MediaUsage {
  const used = sql.exec<{ count: number; bytes: number; deleting: number }>(
    `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes, COALESCE(SUM(pending_deletion), 0) AS deleting
     FROM media WHERE r2_key NOT LIKE 'default/%'`).one();
  return { ...used, max_count: MAX_CHANNEL_MEDIA_COUNT, max_bytes: MAX_CHANNEL_MEDIA_BYTES };
}
