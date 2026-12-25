export const MAX_CHANNEL_MEDIA_COUNT = 100;
export const MAX_CHANNEL_MEDIA_BYTES = 500 * 1024 * 1024;

/** What `GET /media` reports about the quota of a channel. Shared default media never count. */
export interface MediaUsage {
  count: number;
  bytes: number;
  /** Part of `count` that is being deleted for good: it still takes space but is missing from the media list. */
  deleting: number;
  /** Part of `count` and `bytes` that is in the trash: missing from the media list, but it can be restored. */
  trashed: { count: number; bytes: number };
  max_count: number;
  max_bytes: number;
}
