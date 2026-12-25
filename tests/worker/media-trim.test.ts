import { describe, expect, it } from "vitest";
import {
  clipLength, clipTimeSeconds, effectiveDurationMs, fileLength, mediaTrim, normalizeMediaTrim, validateMediaTrim,
  MEDIA_DURATION_CAP_MS, MEDIA_TRIM_MAX_MS, MEDIA_TRIM_MIN_MS
} from "../../src/shared/media-trim";
import type { MediaTrimInput, TrimSource } from "../../src/shared/media-trim";

const known = (duration_ms: number, trim_start_ms: number | null = null, trim_end_ms: number | null = null): TrimSource =>
  ({ kind: "video", duration_ms, trim_start_ms, trim_end_ms });
/** A file of 60 s or more: the upload stores 60 000, the real end of the file is unknown. */
const capped = (trim_start_ms: number | null = null, trim_end_ms: number | null = null): TrimSource =>
  ({ kind: "video", duration_ms: MEDIA_DURATION_CAP_MS, trim_start_ms, trim_end_ms });
const unknown = (trim_start_ms: number | null = null, trim_end_ms: number | null = null): TrimSource =>
  ({ kind: "video", duration_ms: null, trim_start_ms, trim_end_ms });
const trim = (trim_start_ms: number | null, trim_end_ms: number | null): MediaTrimInput => ({ trim_start_ms, trim_end_ms });

describe("media trim contract", () => {
  it("keeps the agreed limits", () => {
    expect(MEDIA_TRIM_MIN_MS).toBe(1_000);
    expect(MEDIA_TRIM_MAX_MS).toBe(3_600_000);
    expect(MEDIA_DURATION_CAP_MS).toBe(60_000);
  });

  it("reads the file length in three states", () => {
    expect(fileLength(known(18_000))).toEqual({ state: "known", ms: 18_000 });
    expect(fileLength(known(59_999))).toEqual({ state: "known", ms: 59_999 });
    expect(fileLength(known(60_000))).toEqual({ state: "capped" });
    expect(fileLength(known(75_000))).toEqual({ state: "capped" });
    expect(fileLength(unknown())).toEqual({ state: "unknown" });
    expect(fileLength(known(0))).toEqual({ state: "unknown" });
    expect(fileLength(known(-5))).toEqual({ state: "unknown" });
    expect(fileLength({ kind: "video" })).toEqual({ state: "unknown" });
  });

  it("reads the trim of a video only", () => {
    expect(mediaTrim(known(18_000))).toBeNull();
    expect(mediaTrim(known(18_000, 0, null))).toBeNull();
    expect(mediaTrim(known(18_000, 2_000, null))).toEqual({ start_ms: 2_000, end_ms: null });
    expect(mediaTrim(known(18_000, null, 8_000))).toEqual({ start_ms: 0, end_ms: 8_000 });
    expect(mediaTrim(known(18_000, 2_000, 8_000))).toEqual({ start_ms: 2_000, end_ms: 8_000 });
    expect(mediaTrim({ kind: "image", duration_ms: 6_000, trim_start_ms: 2_000, trim_end_ms: 4_000 })).toBeNull();
    expect(mediaTrim({ kind: "audio", duration_ms: 6_000, trim_start_ms: 2_000, trim_end_ms: 4_000 })).toBeNull();
  });

  it("counts the clip instead of the file", () => {
    const cases: Array<[string, TrimSource, ReturnType<typeof clipLength>]> = [
      ["untrimmed, known", known(18_000), { state: "exact", ms: 18_000 }],
      ["untrimmed, capped", capped(), { state: "at_least", ms: 60_000 }],
      ["untrimmed, unknown", unknown(), { state: "unknown" }],
      ["image with trim values", { kind: "image", duration_ms: 6_000, trim_start_ms: 1_000, trim_end_ms: 3_000 },
        { state: "exact", ms: 6_000 }],
      ["image without length", { kind: "image", duration_ms: null, trim_start_ms: 1_000, trim_end_ms: 3_000 },
        { state: "unknown" }],
      ["end, known", known(18_000, 2_000, 8_000), { state: "exact", ms: 6_000 }],
      ["end only, known", known(18_000, null, 8_000), { state: "exact", ms: 8_000 }],
      ["end inside the cap, capped", capped(10_000, 50_000), { state: "exact", ms: 40_000 }],
      ["end at the cap, capped", capped(10_000, 60_000), { state: "exact", ms: 50_000 }],
      ["end beyond the cap, capped", capped(10_000, 75_000), { state: "at_most", ms: 65_000 }],
      ["end, unknown", unknown(2_000, 10_000), { state: "at_most", ms: 8_000 }],
      ["end only, unknown", unknown(null, 10_000), { state: "at_most", ms: 10_000 }],
      ["start only, known", known(18_000, 2_000, null), { state: "exact", ms: 16_000 }],
      ["start only, capped", capped(2_000, null), { state: "unknown" }],
      ["start only, unknown", unknown(2_000, null), { state: "unknown" }]
    ];
    for (const [name, media, expected] of cases) {
      expect(clipLength(media), name).toEqual(expected);
      expect(effectiveDurationMs(media), name).toBe(expected.state === "unknown" ? null : expected.ms);
    }
  });

  it("keeps the upload cap apart from the end of the file", () => {
    expect(validateMediaTrim(trim(10_000, 75_000), capped())).toEqual([]);
    expect(clipLength(capped(10_000, 75_000))).toEqual({ state: "at_most", ms: 65_000 });
    expect(validateMediaTrim(trim(70_000, 80_000), capped())).toEqual([]);
    expect(validateMediaTrim(trim(null, 75_000), known(18_000))).toEqual([{ field: "trim_end_ms", code: "range" }]);
    expect(normalizeMediaTrim(trim(null, 60_000), capped())).toEqual(trim(null, 60_000));
  });

  it("requires an end where the file length is not known", () => {
    expect(validateMediaTrim(trim(45_000, null), capped())).toEqual([{ field: "trim_end_ms", code: "end_required" }]);
    expect(validateMediaTrim(trim(45_000, null), unknown())).toEqual([{ field: "trim_end_ms", code: "end_required" }]);
    expect(validateMediaTrim(trim(2_000, null), known(18_000))).toEqual([]);
    expect(validateMediaTrim(trim(0, null), capped())).toEqual([]);
    expect(validateMediaTrim(trim(null, null), unknown())).toEqual([]);
  });

  it("validates the effective range", () => {
    const media = known(18_000);
    expect(validateMediaTrim(trim(null, 0), media)).toEqual([{ field: "trim_end_ms", code: "order" }]);
    expect(validateMediaTrim(trim(null, 500), media)).toEqual([{ field: "trim_end_ms", code: "too_short" }]);
    expect(validateMediaTrim(trim(2_000, 2_900), media)).toEqual([{ field: "trim_end_ms", code: "too_short" }]);
    expect(validateMediaTrim(trim(2_000, 3_000), media)).toEqual([]);
    expect(validateMediaTrim(trim(5_000, 5_000), media)).toEqual([{ field: "trim_end_ms", code: "order" }]);
    expect(validateMediaTrim(trim(5_000, 4_000), media)).toEqual([{ field: "trim_end_ms", code: "order" }]);
    expect(validateMediaTrim(trim(17_500, null), media)).toEqual([{ field: "trim_start_ms", code: "too_short" }]);
    expect(validateMediaTrim(trim(17_000, null), media)).toEqual([]);
    expect(validateMediaTrim(trim(18_000, null), media)).toEqual([{ field: "trim_start_ms", code: "range" }]);
    expect(validateMediaTrim(trim(2_000, 18_000), media)).toEqual([]);
    expect(validateMediaTrim(trim(-1, null), media)).toEqual([{ field: "trim_start_ms", code: "range" }]);
    expect(validateMediaTrim(trim(null, -1), media)).toEqual([{ field: "trim_end_ms", code: "range" }]);
    expect(validateMediaTrim(trim(MEDIA_TRIM_MAX_MS + 1, null), unknown()))
      .toEqual([{ field: "trim_start_ms", code: "range" }]);
    expect(validateMediaTrim(trim(null, MEDIA_TRIM_MAX_MS + 1), unknown()))
      .toEqual([{ field: "trim_end_ms", code: "range" }]);
    expect(validateMediaTrim(trim(null, MEDIA_TRIM_MAX_MS), unknown())).toEqual([]);
    expect(validateMediaTrim(trim(-1, MEDIA_TRIM_MAX_MS + 1), unknown())).toEqual([
      { field: "trim_start_ms", code: "range" }, { field: "trim_end_ms", code: "range" }
    ]);
    // An invalid start says nothing about the end: no order or length errors against it.
    expect(validateMediaTrim(trim(20_000, 3_000), media)).toEqual([{ field: "trim_start_ms", code: "range" }]);
    expect(validateMediaTrim(trim(null, null), known(500))).toEqual([]);
  });

  it("checks against a real end of the file that the caller knows", () => {
    // The dialog reads the end of a 90-s file from the video; the stored length only says "at least 60 s".
    expect(validateMediaTrim(trim(null, 95_000), capped(), 90_000)).toEqual([{ field: "trim_end_ms", code: "range" }]);
    expect(validateMediaTrim(trim(95_000, null), capped(), 90_000)).toEqual([{ field: "trim_start_ms", code: "range" }]);
    expect(validateMediaTrim(trim(70_000, 80_000), capped(), 90_000)).toEqual([]);
    expect(validateMediaTrim(trim(45_000, null), capped(), 90_000)).toEqual([]);
    expect(validateMediaTrim(trim(89_500, null), unknown(), 90_000)).toEqual([{ field: "trim_start_ms", code: "too_short" }]);
    // Without a usable value the stored length decides as before.
    expect(validateMediaTrim(trim(45_000, null), capped(), null)).toEqual([{ field: "trim_end_ms", code: "end_required" }]);
    expect(validateMediaTrim(trim(45_000, null), capped(), Number.POSITIVE_INFINITY))
      .toEqual([{ field: "trim_end_ms", code: "end_required" }]);
  });

  it("rejects a trim on anything but a video", () => {
    const image: TrimSource = { kind: "image", duration_ms: 6_000 };
    expect(validateMediaTrim(trim(2_000, null), image)).toEqual([{ field: "trim_start_ms", code: "not_video" }]);
    expect(validateMediaTrim(trim(2_000, 1_000), image)).toEqual([{ field: "trim_start_ms", code: "not_video" }]);
    expect(validateMediaTrim(trim(null, 3_000), image)).toEqual([{ field: "trim_start_ms", code: "not_video" }]);
    expect(validateMediaTrim(trim(null, null), image)).toEqual([]);
    expect(validateMediaTrim(trim(2_000, null), { kind: "audio", duration_ms: 6_000 }))
      .toEqual([{ field: "trim_start_ms", code: "not_video" }]);
  });

  it("normalizes empty edges", () => {
    const media = known(18_000);
    expect(normalizeMediaTrim(trim(0, 8_000), media)).toEqual(trim(null, 8_000));
    expect(normalizeMediaTrim(trim(2_000, 18_000), media)).toEqual(trim(2_000, null));
    expect(normalizeMediaTrim(trim(0, 18_000), media)).toEqual(trim(null, null));
    expect(normalizeMediaTrim(trim(null, null), media)).toEqual(trim(null, null));
    expect(normalizeMediaTrim(trim(2_000, 8_000), media)).toEqual(trim(2_000, 8_000));
    expect(normalizeMediaTrim(trim(0, 10_000), unknown())).toEqual(trim(null, 10_000));
    expect(normalizeMediaTrim(trim(10_000, 60_000), capped())).toEqual(trim(10_000, 60_000));
  });

  it("maps scene time to video time", () => {
    expect(clipTimeSeconds(null, 1_500, false, null)).toBe(1.5);
    // Mit bekanntem Dateiende zählen Wiederholung und Halten am Ende auch ohne Zuschnitt.
    expect(clipTimeSeconds(null, 1_500, true, 1_000)).toBe(0.5);
    expect(clipTimeSeconds(null, 1_500, false, 1_000)).toBe(1);
    expect(clipTimeSeconds(null, 5_000, true, 3_000)).toBe(2);
    expect(clipTimeSeconds(null, 1_500, true, null)).toBe(1.5);
    expect(clipTimeSeconds(null, -200, false, null)).toBe(0);

    const closed = { start_ms: 2_000, end_ms: 8_000 };
    expect(clipTimeSeconds(closed, 0, false, null)).toBe(2);
    expect(clipTimeSeconds(closed, -500, false, null)).toBe(2);
    expect(clipTimeSeconds(closed, 7_000, false, null)).toBe(8);
    expect(clipTimeSeconds(closed, 7_000, true, null)).toBe(3);
    expect(clipTimeSeconds(closed, 6_000, true, null)).toBe(2);

    const open = { start_ms: 2_000, end_ms: null };
    expect(clipTimeSeconds(open, 30_000, false, 10_000)).toBe(10);
    const looped = clipTimeSeconds(open, 30_000, true, 10_000);
    expect(looped).toBeGreaterThanOrEqual(2);
    expect(looped).toBeLessThanOrEqual(10);
    expect(looped).toBe(8);
    expect(clipTimeSeconds(open, 30_000, false, null)).toBe(32);
    expect(clipTimeSeconds(open, 30_000, true, null)).toBe(32);

    const beyond = { start_ms: 2_000, end_ms: 20_000 };
    expect(clipTimeSeconds(beyond, 30_000, false, 10_000)).toBe(10);
    expect(clipTimeSeconds(beyond, 30_000, true, 10_000)).toBe(looped);
    expect(clipTimeSeconds(beyond, 30_000, false, null)).toBe(20);
  });
});
