import { ALLOWED_MEDIA_TYPES, MEDIA_RESERVATION_TTL_MS, mediaKind, persistMediaMetadata,
  storeMediaUpload, type StoredUpload } from "../media";
import { sessionEpochOf } from "../channel-request";
import type { ChangeActor } from "../shared/changes";
import { MAX_CHANNEL_MEDIA_BYTES } from "../shared/media-limits";
import { validateMediaTrim } from "../shared/media-trim";
import { AuthorizationError, confirmActor } from "./changes/authorize";
import { changeElement } from "./changes/element";
import type { ChangeContext } from "./changes/context";
import { apiError, apiJson, isTwitchId } from "./helpers";
import { readMediaUsage } from "./media-usage";

/** `reason` of the history entry. The old file is gone, so there is nothing to bring back. */
export const MEDIA_FILE_REASON = "media_file";
/** The same, if the trim was given up for the new file. */
export const MEDIA_FILE_UNTRIMMED_REASON = "media_file_untrimmed";
/** How long `GET /media` waits for R2 before it answers without saying which files are missing. */
const LIST_WAIT_MS = 2_000;

const ownPrefix = (channelId: string): string => `c/${channelId}/media/`;

/**
 * The keys among `keys` without a file in R2, or null if R2 fails or takes too long: the media list must not depend on
 * it. Only own files of the channel can be told; everything else counts as there. Read the rows first and list
 * afterwards: a file is stored before its row, so no new upload looks missing.
 */
export async function missingMediaKeys(bucket: R2Bucket, channelId: string | null, keys: readonly string[],
  waitMs = LIST_WAIT_MS): Promise<Set<string> | null> {
  const prefix = channelId ? ownPrefix(channelId) : null;
  const missing = new Set(prefix ? keys.filter((key) => key.startsWith(prefix)) : []);
  if (!prefix || missing.size === 0) return missing;
  const list = async (): Promise<Set<string>> => {
    let cursor: string | undefined;
    for (;;) {
      const page = await bucket.list({ prefix, ...(cursor === undefined ? {} : { cursor }) });
      for (const object of page.objects) missing.delete(object.key);
      if (!page.truncated) return missing;
      cursor = page.cursor;
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([list(), new Promise<null>((resolve) => { timer = setTimeout(resolve, waitMs, null); })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Played events keep their scene with the address of the file, for a replay or a reconnect; they get the new one. The
 * key is a UUID in it, so nothing else can match. A trim that was given up no longer cuts them either.
 */
function moveStoredScenes(sql: SqlStorage, oldKey: string, newKey: string, dropTrim: boolean): void {
  const [old, next] = [encodeURIComponent(oldKey), encodeURIComponent(newKey)];
  sql.exec(`UPDATE event SET render = ${dropTrim ? "json_remove(replace(render, ?1, ?2), '$.trim')" : "replace(render, ?1, ?2)"}
    WHERE instr(render, ?1) > 0`, old, next);
}

interface MediaRow {
  [column: string]: SqlStorageValue;
  r2_key: string; kind: StoredUpload["kind"]; bytes: number; trim_start_ms: number | null; trim_end_ms: number | null;
  pending_deletion: number;
}

interface FileReplacement {
  env: Env;
  changes: ChangeContext;
  channelId: string | null;
  directoryChannelId: string;
  id: number;
  actor: ChangeActor;
  request: Request;
  usedBy: () => unknown[];
}

/**
 * `POST /media/<id>/file`: a new file for a medium whose file is gone. Id, name, trim and every use stay. The new file
 * gets a new key, so no cache can ever answer with other content.
 */
export async function replaceMediaFile(input: FileReplacement): Promise<Response> {
  const { env, changes, channelId, id, actor, request } = input;
  if (!channelId || !isTwitchId(channelId)) return apiError("channel_unavailable", 503);
  const readRow = (): MediaRow | undefined => changes.sql.exec<MediaRow>(
    "SELECT r2_key, kind, bytes, trim_start_ms, trim_end_ms, pending_deletion FROM media WHERE id = ?", id).toArray()[0];
  const row = readRow();
  if (!row) return apiError("media_not_found", 404);
  if (row.r2_key.startsWith("default/")) return apiError("system_media_protected", 403);
  if (row.pending_deletion === 1) return apiError("media_delete_pending", 409);
  // Asked for this one file: nothing is replaced unless R2 says that it is not there.
  if (await env.MEDIA.head(row.r2_key) !== null) return apiError("media_file_present", 409);
  const dropTrim = request.headers.get("x-aw-drop-trim") === "1";
  const type = (request.headers.get("content-type") ?? "").split(";", 1)[0]!.trim().toLowerCase();
  const mime = type === "audio/x-wav" ? "audio/wav" : type;
  if ((ALLOWED_MEDIA_TYPES as readonly string[]).includes(mime) && mediaKind(mime) !== row.kind) {
    return apiError("media_kind_mismatch", 400);
  }

  const reservationId = crypto.randomUUID();
  const release = (): void => {
    changes.sql.exec("DELETE FROM media_upload_reservation WHERE reservation_id = ?", reservationId);
  };
  try {
    const result = await storeMediaUpload(request, env, channelId, (bytes) => {
      let isReserved = false;
      changes.transaction(() => {
        const now = Date.now();
        changes.sql.exec("DELETE FROM media_upload_reservation WHERE created_at < ?", now - MEDIA_RESERVATION_TTL_MS);
        // The old file's bytes are freed by this upload, and the number of media stays.
        const reserved = changes.sql.exec<{ bytes: number }>(
          "SELECT COALESCE(SUM(bytes), 0) AS bytes FROM media_upload_reservation").one().bytes;
        const growth = Math.max(0, bytes - row.bytes);
        if (growth > 0 && readMediaUsage(changes.sql, now).bytes + reserved + growth > MAX_CHANNEL_MEDIA_BYTES) return;
        changes.sql.exec("INSERT INTO media_upload_reservation (reservation_id, bytes, created_at) VALUES (?, ?, ?)",
          reservationId, growth, now);
        isReserved = true;
      });
      return isReserved;
    });
    if (!result.ok) return apiError(result.error, result.status);
    const { media } = result;
    const discard = async (response: Response): Promise<Response> => {
      await env.MEDIA.delete(media.key);
      return response;
    };
    let confirmed: ChangeActor;
    try {
      // The last `await` before the transaction: nothing can take the role away unnoticed.
      confirmed = await confirmActor(env, input.directoryChannelId, actor, sessionEpochOf(request),
        ["owner", "manager", "admin"]);
    } catch (error) {
      if (error instanceof AuthorizationError) return await discard(apiError(error.code, error.status));
      await env.MEDIA.delete(media.key);
      throw error;
    }
    // Deleted, or replaced by someone else, while the file was coming in.
    const current = readRow();
    if (!current || current.pending_deletion === 1 || current.r2_key !== row.r2_key) {
      return await discard(apiError("media_changed", 409));
    }
    // A clip must not reach past the new file; without a known length that cannot be told.
    const trimmed = current.trim_start_ms !== null || current.trim_end_ms !== null;
    if (trimmed && !dropTrim && (media.durationMs === null || validateMediaTrim(current, { kind: current.kind,
      duration_ms: media.durationMs }).length > 0)) return await discard(apiError("trim_exceeds_file", 409));
    const persisted = await persistMediaMetadata(media, env.MEDIA, () => {
      changes.transaction(() => changeElement(changes,
        { kind: "media", key: String(id), actor: confirmed, now: Date.now(),
          reason: trimmed && dropTrim ? MEDIA_FILE_UNTRIMMED_REASON : MEDIA_FILE_REASON }, () => {
          // An upload stores no width and height either.
          changes.sql.exec(`UPDATE media SET r2_key = ?, mime = ?, bytes = ?, duration_ms = ?, width = NULL, height = NULL
            WHERE id = ?`, media.key, media.mime, media.bytes, media.durationMs, id);
          if (dropTrim) changes.sql.exec("UPDATE media SET trim_start_ms = NULL, trim_end_ms = NULL WHERE id = ?", id);
          moveStoredScenes(changes.sql, row.r2_key, media.key, trimmed && dropTrim);
          release();
        }));
    });
    if (!persisted) return apiError("media_metadata_failed", 500);
    // The file is missing; should it turn up again, nothing refers to it any more.
    try { await env.MEDIA.delete(row.r2_key); }
    catch { /* The medium is replaced; an unused key is all that stays. */ }
    const { r2_key: key, ...updated } = changes.sql.exec<{ id: number; r2_key: string; kind: string; mime: string;
      bytes: number; duration_ms: number | null; name: string; created_at: number; trim_start_ms: number | null;
      trim_end_ms: number | null }>(
      `SELECT id, r2_key, kind, mime, bytes, duration_ms, name, created_at, trim_start_ms, trim_end_ms
       FROM media WHERE id = ?`, id).one();
    return apiJson({ ...updated, url: `/media/${encodeURIComponent(key)}`, used_by: input.usedBy() });
  } finally {
    release();
  }
}
