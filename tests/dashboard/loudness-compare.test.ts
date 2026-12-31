import { describe, expect, it } from "vitest";
import {
  isTooLoud, judgeLoudness, loudnessReference, type ComparedMedia, type MediaLoudness
} from "../../src/shared/loudness";

const ok = (lufs: number): MediaLoudness => ({ state: "ok", lufs });
const video = (lufs: number, patch: Partial<ComparedMedia> = {}): ComparedMedia =>
  ({ kind: "video", volume: null, loudness: ok(lufs), ...patch });

describe("loudnessReference", () => {
  it("ist der untere Median, auch bei gerader Anzahl und mit Ausreißer", () => {
    expect(loudnessReference([-24, -22, -20, -19, -12].map((lufs) => video(lufs)))).toBe(-20);
    expect(loudnessReference([-24, -22, -20, -19].map((lufs) => video(lufs)))).toBe(-22);
    expect(loudnessReference([-20, -20, -20, -20, -5].map((lufs) => video(lufs)))).toBe(-20);
  });

  it("rechnet die eingestellte Lautstärke mit", () => {
    expect(loudnessReference([video(-10, { volume: 0.1 }), video(-10, { volume: 0.1 }), video(-10)])).toBeCloseTo(-30, 9);
  });

  it("braucht drei Videos mit Ton, mit Datei und nicht stumm", () => {
    const two = [video(-20), video(-18)];
    expect(loudnessReference(two)).toBeNull();
    expect(loudnessReference([...two, video(-20, { volume: 0 }), video(-20, { file_missing: true }),
      { kind: "video", loudness: { state: "silent", lufs: null } }, { kind: "video", loudness: null },
      { kind: "audio", loudness: ok(-20) }])).toBeNull();
    // R2 could not be asked: the video counts as there.
    expect(loudnessReference([...two, video(-16)])).toBe(-18);
  });
});

describe("judgeLoudness", () => {
  it("schlägt für das Beispiel 40 % vor", () => {
    expect(judgeLoudness(-12, 1, -20)).toEqual({ tooLoud: true, suggestedPercent: 40 });
    expect(judgeLoudness(-19, 1, -20)).toEqual({ tooLoud: false, suggestedPercent: null });
    expect(judgeLoudness(-12, 0.4, -20)).toEqual({ tooLoud: false, suggestedPercent: null });
  });

  it("gilt ab 3 LU", () => {
    expect(judgeLoudness(-17, 1, -20).tooLoud).toBe(true);
    expect(judgeLoudness(-17.1, 1, -20).tooLoud).toBe(false);
  });

  it("nennt zu laut auch dann, wenn kein niedrigerer Prozentwert möglich ist", () => {
    expect(judgeLoudness(-10, 0.02, -49)).toEqual({ tooLoud: true, suggestedPercent: null });
    expect(judgeLoudness(-10, 0.01, -49)).toEqual({ tooLoud: false, suggestedPercent: null });
    expect(judgeLoudness(-10, 0.03, -49)).toEqual({ tooLoud: true, suggestedPercent: 2 });
  });

  it("urteilt nie über ein stummes Video und rundet glatte Werte nicht hoch", () => {
    expect(judgeLoudness(-10, 0, -40).tooLoud).toBe(false);
    expect(judgeLoudness(0, 1, -20).suggestedPercent).toBe(10);
  });

  it("markiert in der Bibliothek nur Videos mit Datei und Wert", () => {
    expect(isTooLoud(video(-10), -20)).toBe(true);
    expect(isTooLoud(video(-10), null)).toBe(false);
    expect(isTooLoud(video(-10, { file_missing: true }), -20)).toBe(false);
    expect(isTooLoud(video(-10, { kind: "audio" }), -20)).toBe(false);
  });

  it("der Maßstab bleibt nach jedem Übernehmen gleich", () => {
    let seed = 7;
    const random = () => (seed = seed * 48_271 % 65_537) / 65_537;
    for (let round = 0; round < 2_000; round++) {
      const library = Array.from({ length: 3 + Math.floor(random() * 10) }, () => video(-40 + Math.round(random() * 350) / 10,
        { volume: random() < 0.5 ? null : Math.max(0.01, Math.round(random() * 100) / 100) }));
      const reference = loudnessReference(library)!;
      for (const item of library) {
        const lufs = (item.loudness as { lufs: number }).lufs;
        const { suggestedPercent } = judgeLoudness(lufs, item.volume ?? 1, reference);
        if (suggestedPercent === null) continue;
        item.volume = suggestedPercent / 100;
        expect(loudnessReference(library), `round ${String(round)}`).toBeCloseTo(reference, 8);
      }
    }
  });
});
