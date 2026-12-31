import { LOUDNESS_STATES, LUFS_MAX, LUFS_MIN, type LoudnessState, type MediaLoudness } from "../shared/loudness";
import { isRecord, parseJson } from "./helpers";
import type { MediaFieldError } from "./media-update";

/**
 * The column `media.loudness`: what a browser measured, and for which file and trim. It is derived, so it counts only while
 * all three still fit the row; no write has to clear it. It is no part of the history and never reaches the overlay.
 */
export interface LoudnessRow {
  loudness: string | null;
  r2_key: string;
  trim_start_ms: number | null;
  trim_end_ms: number | null;
}

/** The measurement of a row as the API shows it, never with the key of the file; `null` if there is none that counts. */
export function currentLoudness(row: LoudnessRow): MediaLoudness | null {
  const stored = row.loudness === null ? null : parseJson(row.loudness);
  if (!isRecord(stored) || stored.r2_key !== row.r2_key || stored.trim_start_ms !== row.trim_start_ms ||
      stored.trim_end_ms !== row.trim_end_ms) return null;
  if (stored.state === "ok") return typeof stored.lufs === "number" ? { state: "ok", lufs: stored.lufs } : null;
  return stored.state === "silent" || stored.state === "unreadable" ? { state: stored.state, lufs: null } : null;
}

/** A media row with `loudness` as stored and the key, turned into what the API may show: no key, the measurement judged. */
export function publicMedia<T extends LoudnessRow>(row: T): Omit<T, "loudness" | "r2_key"> & { loudness: MediaLoudness | null } {
  const shown: Partial<LoudnessRow> & Omit<T, "loudness" | "r2_key"> = { ...row };
  delete shown.r2_key;
  return { ...shown, loudness: currentLoudness(row) };
}

export type LoudnessResult =
  | { ok: true; id: number; loudness: MediaLoudness | null }
  | { ok: false; status: 400; fields: MediaFieldError[] }
  | { ok: false; status: 404; error: "media_not_found" }
  | { ok: false; status: 409; error: "media_changed" };

const KEYS = new Set(["state", "lufs", "url", "trim_start_ms", "trim_end_ms"]);

/** The address of a medium as `GET /media` names it. */
export const mediaUrl = (key: string): string => `/media/${encodeURIComponent(key)}`;

/**
 * `PUT /media/:id/loudness`. The body names what was measured and for which `url` and trim. Compare and write run without
 * an `await` in between. `unreadable` never replaces an `ok` that counts; the answer then names that one. The server
 * cannot check a value, a wrong one only leads to a wrong suggestion.
 */
export function storeLoudness(sql: SqlStorage, id: number, body: Record<string, unknown>): LoudnessResult {
  const unknown = Object.keys(body).find((key) => !KEYS.has(key));
  if (unknown) return invalid(unknown, "unknown_key");
  const state = body.state;
  if (!LOUDNESS_STATES.includes(state as LoudnessState)) return invalid("state", "state");
  if (state === "ok") {
    const lufs = body.lufs;
    if (typeof lufs !== "number" || !Number.isFinite(lufs) || lufs < LUFS_MIN || lufs > LUFS_MAX) return invalid("lufs", "range");
  } else if ("lufs" in body) return invalid("lufs", "not_allowed");
  if (typeof body.url !== "string") return invalid("url", "required");
  for (const field of ["trim_start_ms", "trim_end_ms"] as const) {
    if (!(field in body)) return invalid(field, "required");
    if (body[field] !== null && !Number.isSafeInteger(body[field])) return invalid(field, "range");
  }

  const row = sql.exec<LoudnessRow & { [column: string]: SqlStorageValue; kind: string }>(
    "SELECT kind, loudness, r2_key, trim_start_ms, trim_end_ms FROM media WHERE id = ? AND pending_deletion = 0", id)
    .toArray()[0];
  if (!row) return { ok: false, status: 404, error: "media_not_found" };
  if (row.kind !== "video") return invalid("state", "not_video");
  if (body.url !== mediaUrl(row.r2_key) || body.trim_start_ms !== row.trim_start_ms || body.trim_end_ms !== row.trim_end_ms) {
    return { ok: false, status: 409, error: "media_changed" };
  }

  const current = currentLoudness(row);
  if (state === "unreadable" && current?.state === "ok") return { ok: true, id, loudness: current };
  const next = JSON.stringify({ state, ...(state === "ok" ? { lufs: body.lufs } : {}), r2_key: row.r2_key,
    trim_start_ms: row.trim_start_ms, trim_end_ms: row.trim_end_ms });
  sql.exec("UPDATE media SET loudness = ? WHERE id = ?", next, id);
  return { ok: true, id, loudness: currentLoudness({ ...row, loudness: next }) };
}

function invalid(field: string, code: string): LoudnessResult {
  return { ok: false, status: 400, fields: [{ field, code }] };
}
