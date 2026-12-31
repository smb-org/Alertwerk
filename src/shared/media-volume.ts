/**
 * Volume of one video, 0..1 like `doc.volume`, stored at the media row. `null` (or missing) means unchanged, that is 1.
 * The overlay multiplies it with the volume of the alert; sound and voice keep that of the alert. The file never changes.
 */

export function isMediaVolume(value: unknown): value is number | null {
  return value === null || typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

/** Stored form: an unchanged volume has exactly one, `null`. */
export function normalizeMediaVolume(volume: number | null): number | null {
  return volume === 1 ? null : volume;
}

/** Mark of a quieter video for cards and lists, e.g. „50 % Lautstärke“ or „stumm“; `null` for an unchanged one. */
export function mediaVolumeLabel(volume: number | null | undefined): string | null {
  if (volume === null || volume === undefined || volume === 1) return null;
  return volume === 0 ? "stumm" : `${String(Math.round(volume * 100))} % Lautstärke`;
}
