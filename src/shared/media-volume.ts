/**
 * Volume of one video, 0..1 like `doc.volume`, stored at the media row. `null` (or missing) means unchanged, that is 1.
 * The overlay multiplies it with the volume of the alert; sound and voice keep that of the alert. The file never changes.
 */

export function isMediaVolume(value: unknown): value is number | null {
  return value === null || typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * Stored form: whole percents, so slider, preview and overlay have the same value; an unchanged volume has exactly one
 * form, `null`, also one that rounds to 100 %.
 */
export function normalizeMediaVolume(volume: number | null): number | null {
  if (volume === null) return null;
  const rounded = Math.round(volume * 100) / 100;
  return rounded === 1 ? null : rounded;
}

/** Mark of a quieter video for cards and lists, e.g. „50 % Lautstärke“ or „stumm“; `null` for an unchanged one. */
export function mediaVolumeLabel(volume: number | null | undefined): string | null {
  if (volume === null || volume === undefined || volume === 1) return null;
  return volume === 0 ? "stumm" : `${String(Math.round(volume * 100))} % Lautstärke`;
}
