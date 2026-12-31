/**
 * Loudness of videos (#313, `docs/designs/videolautheit.md`): the stored form, what the API shows of it and the comparison
 * with the other videos of the channel. The dashboard measures and compares, the server only stores; the overlay never
 * reads any of it.
 */

export const LOUDNESS_STATES = ["ok", "silent", "unreadable"] as const;
export type LoudnessState = typeof LOUDNESS_STATES[number];

/** Range of a measured value the server takes, in LUFS. */
export const LUFS_MIN = -70;
export const LUFS_MAX = 10;

/** `loudness` of a medium as the API shows it; `null` means never measured. `lufs` is `null` unless the state is `ok`. */
export type MediaLoudness = { state: "ok"; lufs: number } | { state: "silent" | "unreadable"; lufs: null };

/** A video is „deutlich lauter“ from this far above the reference. */
export const TOO_LOUD_LU = 3;
/** Fewer videos than this give no reference. */
export const REFERENCE_MIN_VIDEOS = 3;
/** Against rounding errors of the logarithms. */
const EPSILON = 1e-9;

/** What the comparison needs from a medium of the library. */
export interface ComparedMedia {
  kind: string;
  volume?: number | null;
  loudness?: MediaLoudness | null;
  /** Left out if R2 could not be asked; the medium then counts as there. */
  file_missing?: boolean;
}

/** How loud a video sounds with its volume; `volume` 0..1, not 0. */
function heard(lufs: number, volume: number): number {
  return lufs + 20 * Math.log10(volume);
}

/**
 * The reference: the lower median of what is heard of all measured videos with a file that are not muted; `null` below
 * three of them. The lower one, so applying a suggestion never moves it.
 */
export function loudnessReference(media: readonly ComparedMedia[]): number | null {
  const values = media.flatMap((item) => {
    const volume = item.volume ?? 1;
    return item.kind === "video" && item.loudness?.state === "ok" && !item.file_missing && volume > 0
      ? [heard(item.loudness.lufs, volume)] : [];
  }).sort((a, b) => a - b);
  return values.length < REFERENCE_MIN_VIDEOS ? null : values[(values.length - 1) >> 1]!;
}

export interface LoudnessVerdict {
  tooLoud: boolean;
  /** Volume in whole percent to suggest; `null` if not too loud or no lower value exists. */
  suggestedPercent: number | null;
}

/** Judges one measured video at this volume (0..1) against the reference. */
export function judgeLoudness(lufs: number, volume: number, reference: number): LoudnessVerdict {
  if (volume <= 0 || heard(lufs, volume) - reference < TOO_LOUD_LU - EPSILON) return { tooLoud: false, suggestedPercent: null };
  // Rounded up: the video stays at or above the reference, so the median does not move.
  const percent = Math.min(100, Math.max(1, Math.ceil(100 * 10 ** ((reference - lufs) / 20) - EPSILON)));
  return { tooLoud: true, suggestedPercent: percent < Math.round(volume * 100) ? percent : null };
}

/** Whether this video of the library is „deutlich lauter“ with its stored volume. */
export function isTooLoud(item: ComparedMedia, reference: number | null): boolean {
  return reference !== null && item.kind === "video" && !item.file_missing && item.loudness?.state === "ok" &&
    judgeLoudness(item.loudness.lufs, item.volume ?? 1, reference).tooLoud;
}
