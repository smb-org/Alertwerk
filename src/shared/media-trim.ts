/**
 * Trim of a video: optional start and end within the file, stored at the media row. Shared by the
 * API, the stage and the dashboard; every place that reads `duration_ms` as a time goes through here.
 * The file itself never changes.
 */

/** Shortest clip a trim may leave. */
export const MEDIA_TRIM_MIN_MS = 1_000;
/** Largest value either edge may take. */
export const MEDIA_TRIM_MAX_MS = 3_600_000;
/** The upload stores at most this length; a stored value at or above it is never the end of the file. */
export const MEDIA_DURATION_CAP_MS = 60_000;

/** Effective trim of a video. `end_ms: null` plays to the end of the file. */
export interface MediaTrim {
  start_ms: number;
  end_ms: number | null;
}

/** What the rules need from a media row. `kind` is the stored media kind (`video`, `image`, `audio`). */
export interface TrimSource {
  kind: string;
  duration_ms?: number | null;
  trim_start_ms?: number | null;
  trim_end_ms?: number | null;
}

/** Both trim fields as stored and as sent; `null` means the edge is not set. */
export interface MediaTrimInput {
  trim_start_ms: number | null;
  trim_end_ms: number | null;
}

/**
 * Stored length of a file. `known`: below the upload cap, so it is the end of the file. `capped`: the file
 * is at least as long as the cap, its end is unknown. `unknown`: no usable value.
 */
export type FileLength = { state: "known"; ms: number } | { state: "capped" } | { state: "unknown" };

/**
 * Length that plays. `exact` is certain; `at_least` only for the untrimmed capped file (the value used
 * before trimming existed); `at_most` when the end of the clip may lie beyond the end of the file.
 */
export type ClipLength = { state: "exact" | "at_least" | "at_most"; ms: number } | { state: "unknown" };

export type TrimField = "trim_start_ms" | "trim_end_ms";
export type TrimErrorCode = "range" | "order" | "too_short" | "end_required" | "not_video";

export interface TrimFieldError {
  field: TrimField;
  code: TrimErrorCode;
}

export function fileLength(media: TrimSource): FileLength {
  const ms = media.duration_ms;
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return { state: "unknown" };
  if (ms >= MEDIA_DURATION_CAP_MS) return { state: "capped" };
  return { state: "known", ms };
}

/** Trim of a video, or `null` for other kinds and for a video that plays in full. */
export function mediaTrim(media: TrimSource): MediaTrim | null {
  if (media.kind !== "video") return null;
  const start = media.trim_start_ms ?? 0;
  const end = media.trim_end_ms ?? null;
  if (start === 0 && end === null) return null;
  return { start_ms: start, end_ms: end };
}

export function clipLength(media: TrimSource): ClipLength {
  const file = fileLength(media);
  const trim = mediaTrim(media);
  if (!trim) {
    if (file.state === "known") return { state: "exact", ms: file.ms };
    if (file.state === "capped") return { state: "at_least", ms: MEDIA_DURATION_CAP_MS };
    return { state: "unknown" };
  }
  if (trim.end_ms !== null) {
    if (file.state === "known") return { state: "exact", ms: Math.max(0, Math.min(trim.end_ms, file.ms) - trim.start_ms) };
    const ms = Math.max(0, trim.end_ms - trim.start_ms);
    if (file.state === "capped" && trim.end_ms <= MEDIA_DURATION_CAP_MS) return { state: "exact", ms };
    return { state: "at_most", ms };
  }
  // Start only: the clip runs to the end of the file, which is certain only for a known length (R-OPEN).
  if (file.state === "known") return { state: "exact", ms: Math.max(0, file.ms - trim.start_ms) };
  return { state: "unknown" };
}

/** Length to count with: the `ms` of `clipLength`, `null` when it is unknown. */
export function effectiveDurationMs(media: TrimSource): number | null {
  const clip = clipLength(media);
  return clip.state === "unknown" ? null : clip.ms;
}

/**
 * Checks a trim against the row it is meant for, with the effective edges (an empty start counts as 0).
 * At most one error per field. Expects integers or `null`; type checks happen before. `fileEndMs` is the
 * real end of the file when the caller knows it (the dashboard reads it from the video); it counts as a
 * known length, also above the upload cap. Without it the stored length decides.
 */
export function validateMediaTrim(input: MediaTrimInput, media: TrimSource, fileEndMs?: number | null): TrimFieldError[] {
  const errors: TrimFieldError[] = [];
  const failed = (field: TrimField) => errors.some((error) => error.field === field);
  const add = (field: TrimField, code: TrimErrorCode) => {
    if (!failed(field)) errors.push({ field, code });
  };
  const { trim_start_ms: start, trim_end_ms: end } = input;

  for (const [field, value] of [["trim_start_ms", start], ["trim_end_ms", end]] as const) {
    if (value !== null && (!Number.isInteger(value) || value < 0 || value > MEDIA_TRIM_MAX_MS)) add(field, "range");
  }
  if ((start !== null || end !== null) && media.kind !== "video") {
    add("trim_start_ms", "not_video");
    return errors;
  }

  const file: FileLength = typeof fileEndMs === "number" && Number.isFinite(fileEndMs) && fileEndMs > 0
    ? { state: "known", ms: fileEndMs }
    : fileLength(media);
  if (file.state === "known") {
    if (start !== null && start >= file.ms) add("trim_start_ms", "range");
    if (end !== null && end > file.ms) add("trim_end_ms", "range");
  }
  // The remaining checks compare both edges; against an invalid edge they would only add noise.
  if (errors.length > 0) return errors;

  const effectiveStart = start ?? 0;
  if (end !== null) {
    if (end <= effectiveStart) add("trim_end_ms", "order");
    else if (end - effectiveStart < MEDIA_TRIM_MIN_MS) add("trim_end_ms", "too_short");
  } else if (effectiveStart > 0) {
    if (file.state === "known") {
      if (file.ms - effectiveStart < MEDIA_TRIM_MIN_MS) add("trim_start_ms", "too_short");
    } else {
      add("trim_end_ms", "end_required");
    }
  }
  return errors;
}

/**
 * Stored form of a valid trim: a start of 0 and an end at the known end of the file are no edges.
 * The capped value is never the end of the file and stays.
 */
export function normalizeMediaTrim(input: MediaTrimInput, media: TrimSource): MediaTrimInput {
  const file = fileLength(media);
  return {
    trim_start_ms: input.trim_start_ms === 0 ? null : input.trim_start_ms,
    trim_end_ms: file.state === "known" && input.trim_end_ms === file.ms ? null : input.trim_end_ms
  };
}

/**
 * Video time in seconds for a scene time. `fileEndMs` is the real end of the file (video metadata,
 * else the known length, else `null`). Without a trim exactly the scene time. With a trim the clip
 * ends at the earlier of `end_ms` and `fileEndMs`; with neither it runs on from the start. `loop`
 * repeats only the clip, otherwise the time holds at its end.
 *
 * Self-contained on purpose: it may be copied into the overlay script with `toString()`.
 */
export function clipTimeSeconds(trim: MediaTrim | null, elapsedMs: number, loop: boolean, fileEndMs: number | null): number {
  const elapsed = Math.max(0, elapsedMs);
  if (!trim) return elapsed / 1_000;
  const ends: number[] = [];
  if (trim.end_ms !== null) ends.push(trim.end_ms);
  if (typeof fileEndMs === "number" && Number.isFinite(fileEndMs) && fileEndMs > 0) ends.push(fileEndMs);
  if (ends.length === 0) return (trim.start_ms + elapsed) / 1_000;
  const end = Math.min(...ends);
  const length = end - trim.start_ms;
  if (length <= 0) return trim.start_ms / 1_000;
  if (loop) return (trim.start_ms + (elapsed % length)) / 1_000;
  return Math.min(trim.start_ms + elapsed, end) / 1_000;
}
