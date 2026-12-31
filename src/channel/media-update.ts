import { hasControlCharacters } from "./helpers";
import type { MediaLoudness } from "../shared/loudness";
import { isMediaVolume, normalizeMediaVolume } from "../shared/media-volume";
import { publicMedia, type LoudnessRow } from "./media-loudness";
import { normalizeMediaTrim, validateMediaTrim, type MediaTrimInput } from "../shared/media-trim";

/** A media row as the API shows it after an update. */
export type MediaRecordJson = {
  id: number;
  name: string;
  kind: string;
  bytes: number;
  duration_ms: number | null;
  trim_start_ms: number | null;
  trim_end_ms: number | null;
  volume: number | null;
  loudness: MediaLoudness | null;
};

export interface MediaFieldError { field: string; code: string }

export type MediaUpdateResult =
  | { ok: true; media: MediaRecordJson; trimChanged: boolean }
  | { ok: false; status: 404; error: "media_not_found" }
  | { ok: false; status: 400; fields: MediaFieldError[] };

const ALLOWED_KEYS = new Set(["name", "trim_start_ms", "trim_end_ms", "volume"]);
const MEDIA_COLUMNS = "id, name, kind, bytes, duration_ms, trim_start_ms, trim_end_ms, volume, r2_key, loudness";

/**
 * `PATCH /media/:id`: renames and/or sets the trim or the volume of one video. Everything is checked before anything is
 * written; all of it goes in one statement, and what the body does not name stays. `trimChanged` tells the caller whether
 * the stored trim differs from before. The trim fields only come together: both `null` clears the trim.
 */
export function updateMediaRecord(sql: SqlStorage, id: number, body: Record<string, unknown>): MediaUpdateResult {
  const unknown = Object.keys(body).find((key) => !ALLOWED_KEYS.has(key));
  if (unknown) return invalid([{ field: unknown, code: "unknown_key" }]);

  const errors: MediaFieldError[] = [];
  const hasStart = "trim_start_ms" in body;
  const hasEnd = "trim_end_ms" in body;
  const hasTrim = hasStart || hasEnd;
  const hasName = "name" in body;
  const hasVolume = "volume" in body;

  let name: string | null = null;
  if (hasName || !hasTrim && !hasVolume) {
    const candidate = typeof body.name === "string" ? body.name.trim() : "";
    if (!candidate || candidate.length > 120 || hasControlCharacters(candidate)) errors.push({ field: "name", code: "name" });
    else name = candidate;
  }

  let trim: MediaTrimInput | null = null;
  if (hasTrim) {
    const edges: Array<[keyof MediaTrimInput, boolean]> = [["trim_start_ms", hasStart], ["trim_end_ms", hasEnd]];
    for (const [field, present] of edges) {
      if (!present) errors.push({ field, code: "required" });
      else if (body[field] !== null && !Number.isSafeInteger(body[field])) errors.push({ field, code: "range" });
    }
    if (errors.every((error) => error.field !== "trim_start_ms" && error.field !== "trim_end_ms")) {
      trim = { trim_start_ms: body.trim_start_ms as number | null, trim_end_ms: body.trim_end_ms as number | null };
    }
  }
  if (hasVolume && !isMediaVolume(body.volume)) errors.push({ field: "volume", code: "range" });
  if (errors.length > 0) return invalid(errors);

  const row = sql.exec<Omit<MediaRecordJson, "loudness"> & LoudnessRow & { [column: string]: SqlStorageValue }>(
    `SELECT ${MEDIA_COLUMNS} FROM media WHERE id = ? AND pending_deletion = 0`, id).toArray()[0];
  if (!row) return { ok: false, status: 404, error: "media_not_found" };
  if (hasVolume && row.kind !== "video") return invalid([{ field: "volume", code: "not_video" }]);

  let stored: MediaTrimInput | null = null;
  if (trim) {
    const trimErrors = validateMediaTrim(trim, row);
    if (trimErrors.length > 0) return invalid(trimErrors);
    stored = normalizeMediaTrim(trim, row);
  }

  const next = { name: name ?? row.name, trim_start_ms: stored ? stored.trim_start_ms : row.trim_start_ms,
    trim_end_ms: stored ? stored.trim_end_ms : row.trim_end_ms,
    volume: hasVolume ? normalizeMediaVolume(body.volume as number | null) : row.volume };
  sql.exec("UPDATE media SET name = ?, trim_start_ms = ?, trim_end_ms = ?, volume = ? WHERE id = ?",
    next.name, next.trim_start_ms, next.trim_end_ms, next.volume, id);
  return {
    ok: true,
    media: publicMedia({ ...row, ...next }),
    trimChanged: next.trim_start_ms !== row.trim_start_ms || next.trim_end_ms !== row.trim_end_ms
  };
}

function invalid(fields: MediaFieldError[]): MediaUpdateResult {
  return { ok: false, status: 400, fields };
}
