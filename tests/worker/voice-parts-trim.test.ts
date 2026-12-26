import { describe, expect, it } from "vitest";
import { composeAlertScene, readSceneMedia, type AlertScene, type AlertSceneInput } from "../../src/channel/scene-media";
import { resolveScene } from "../../src/shared/compose";
import { exactVisual } from "../../src/shared/media-list";
import { clipLength, mediaTrim, type ClipLength, type MediaTrim } from "../../src/shared/media-trim";
import { applySceneTrim, parseSceneTrim, sceneTrimFromScene, type SceneTrim } from "../../src/shared/scene-trim";
import type { AlertDocument, CompositionLayer, ResolvedScene, VideoLayer } from "../../src/shared/types";

const TRIMMED = 1, LATER = 2;
const rows = new Map([
  /** 12 s, Ausschnitt 2–8 s. */
  [TRIMMED, { r2_key: "parts/trimmed", kind: "video" as const, duration_ms: 12_000, trim_start_ms: 2_000, trim_end_ms: 8_000 }],
  /** Ohne gespeicherte Länge: erst der Ausschnitt nennt eine, und sie ist länger als die Mindestdauer. */
  [LATER, { r2_key: "parts/later", kind: "video" as const, duration_ms: null, trim_start_ms: 0, trim_end_ms: 8_000 }]
]);

const exact: AlertDocument["duration"] = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
const inexact: AlertDocument["duration"] = { mode: "media", min_ms: 4_000, max_ms: 15_000 };

const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const base = { x: 0, y: 0, w: 50, h: 50, z: 0, opacity: 1, enter: none, exit: none, states: ["normal" as const] };
const title: CompositionLayer = { ...base, id: "title", type: "text", name: "title", text: "{name}", role: null,
  font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center",
  valign: "middle", max_lines: 2, bg: null };
/** Zeigt neben dem Video, ob ein Anker den Zuschnitt übersteht. */
const lateTitle: CompositionLayer = { ...title, start: "after_voice" };
const video = (mediaId: number): VideoLayer =>
  ({ ...base, id: "clip", type: "video", name: "clip", media_id: mediaId, audio: false, loop: false, fit: "cover" });

const voice: NonNullable<AlertSceneInput["voice"]> = { last_at: "after",
  parts: [{ url: "/media/announcement.mp3", ms: 8_000, at: "after" }] };
const event = { type: "channel.raid" as const, placeholders: { name: "Mira" }, avatarUrl: null, blocked: false };
const canvas = { w: 1920, h: 1080 };

const sql = { exec: (_query: string, id: number) => ({ toArray: () => [rows.get(id)] }) } as unknown as SqlStorage;
const document = (mediaId: number, duration: AlertDocument["duration"], text: CompositionLayer = title): AlertDocument => ({ v: 2, volume: 1,
  sound_media_id: null, ai: { enabled: false, prompt: "" }, duration, layers: [text, video(mediaId)],
  tts: { enabled: true, provider: "google", voice: "v", read_user_text: true, order: { announcement: "after", message: "after" } } });

/** Ohne drittes Argument der Startfall: erst das Video, dann die Stimme. */
function compose(mediaId = TRIMMED, duration = exact, text: CompositionLayer = title): AlertScene {
  const doc = document(mediaId, duration, text);
  return composeAlertScene({ storedDoc: doc, doc, choice: null, lengthState: "normal", event, canvas, ttsUrl: null, ttsMs: 0,
    voice, textOverride: null, aiText: null }, readSceneMedia(sql, doc, "token"));
}

/** Die zugeschnittene Fassung direkt aufgelöst, ohne den Umweg über den Eintrag. */
function direct(mediaId: number, duration: AlertDocument["duration"], text: CompositionLayer = title): ResolvedScene {
  const doc = document(mediaId, duration, text);
  const media = readSceneMedia(sql, doc, "token");
  const row = rows.get(mediaId)!;
  const clip = clipLength(row);
  const clips = new Map<number, ClipLength>([[mediaId, clip]]);
  const visual = exactVisual(doc, null, "normal", clips);
  return resolveScene(doc, "normal", event, { canvas, mediaUrls: media.urls, availableMediaIds: media.available, voice,
    mediaDurations: new Map(clip.state === "unknown" ? [] : [[mediaId, clip.ms]]), clipLengths: clips,
    mediaTrims: new Map<number, MediaTrim>([[mediaId, mediaTrim(row)!]]), ...(visual ? { visualMs: visual.ms } : {}) });
}

const durations: Array<[string, AlertDocument["duration"]]> = [["genaue Dauer", exact], ["ohne genaue Dauer", inexact]];

describe("parts of speech with a trim", () => {
  it("stores the plan of the trimmed version and the earlier of both starts", () => {
    const { scene, trim } = compose();
    expect(scene.voice_order!.plan.first_ms).toBe(12_000);
    expect(trim!.voice_plan!.first_ms).toBe(6_000);
    expect(scene.tts!.start_ms).toBe(6_000);
    const applied = applySceneTrim(scene, trim!);
    expect(applied.tts).toEqual({ url: "/media/announcement.mp3", start_ms: 6_000, ms: 8_000 });
    expect(applied.voice_order).toEqual({ parts: scene.voice_order!.parts, plan: trim!.voice_plan });
    // Die gespeicherte Szene bleibt ungeschnitten.
    expect(scene.voice_order!.plan.first_ms).toBe(12_000);
  });

  it("keeps the untrimmed start when the trimmed one is later", () => {
    const { scene, trim } = compose(LATER, inexact);
    expect(scene.voice_order!.plan.first_ms).toBe(4_000);
    expect(trim!.voice_plan!.first_ms).toBe(8_000);
    expect(scene.tts!.start_ms).toBe(4_000);
    expect(applySceneTrim(scene, trim!).tts!.start_ms).toBe(8_000);
  });

  it.each(durations)("fits the part before the end of both versions for an older page: %s", (_name, duration) => {
    const { scene, trim } = compose(TRIMMED, duration);
    const end = scene.tts!.start_ms + scene.tts!.ms;
    for (const version of [scene, trim!]) {
      expect(end).toBeLessThanOrEqual(version.visible_ms);
      if (version.audio_end_ms != null) expect(end).toBeLessThanOrEqual(version.audio_end_ms);
    }
    expect(scene.audio_end_ms !== undefined).toBe(duration === inexact);
  });

  it.each(durations)("gives the directly resolved trimmed scene, also through JSON: %s", (_name, duration) => {
    const { scene, trim } = compose(TRIMMED, duration, lateTitle);
    const expected = direct(TRIMMED, duration, lateTitle);
    const stored = JSON.parse(JSON.stringify({ scene, trim })) as { scene: ResolvedScene; trim: unknown };
    expect(parseSceneTrim(stored.trim)).toEqual(trim);
    expect(applySceneTrim(scene, trim!)).toEqual(expected);
    expect(JSON.parse(JSON.stringify(applySceneTrim(stored.scene, parseSceneTrim(stored.trim)!))))
      .toEqual(JSON.parse(JSON.stringify(expected)));
    expect(expected.layers.find((layer) => layer.id === "title")?.start).toBe("after_voice");
  });

  it("stores no address in the record", () => {
    expect(JSON.stringify(compose().trim)).not.toContain("/media/");
  });

  it("stores no plan for a scene without parts", () => {
    const { scene, deadlineMs } = compose();
    const without: ResolvedScene = { ...direct(TRIMMED, exact) };
    delete without.voice_order;
    expect(sceneTrimFromScene(without, deadlineMs, () => null)).not.toHaveProperty("voice_plan");
    expect(sceneTrimFromScene(scene, deadlineMs, () => null)).toBeNull();
  });

  it("drops the block, start and end for a record without the plan and never mixes", () => {
    const { scene, trim } = compose(TRIMMED, exact, lateTitle);
    const older: SceneTrim = { ...trim! };
    delete older.voice_plan;
    const applied = applySceneTrim(scene, older);
    expect(applied).not.toHaveProperty("voice_order");
    for (const layer of applied.layers) {
      expect(layer).not.toHaveProperty("start");
      expect(layer).not.toHaveProperty("end");
    }
    const plain: ResolvedScene = { ...scene };
    delete plain.voice_order;
    expect(applySceneTrim(plain, trim!)).not.toHaveProperty("voice_order");
  });

  it("ignores the order after the voice in the record of a scene with parts", () => {
    const { scene, trim } = compose();
    const after_voice = { voice_end_ms: 5_000, wait_ms: 2_000, min_visible_ms: 0, rest_ms: 2_000 };
    const older: SceneTrim = { ...trim!, after_voice };
    expect(applySceneTrim(scene, older)).not.toHaveProperty("after_voice");
    delete older.voice_plan;
    expect(applySceneTrim(scene, older)).not.toHaveProperty("after_voice");
    const plain: ResolvedScene = { ...scene };
    delete plain.voice_order;
    expect(applySceneTrim(plain, older).after_voice).toEqual(after_voice);
  });

  it("rejects a record with a broken plan", () => {
    const trim = compose().trim!;
    const plan = trim.voice_plan!;
    const clip = plan.video!;
    const missing: Partial<typeof plan> = { ...plan };
    delete missing.wait_ms;
    for (const broken of [null, "x", [], {}, missing, { ...plan, first_ms: -1 }, { ...plan, sound_wait_ms: 1.5 },
      { ...plan, sound_wait_ms: 4_001 }, { ...plan, first_ms: Number.NaN }, { ...plan, late_ms: Number.POSITIVE_INFINITY },
      { ...plan, video: { ...clip, ends: [{ id: 3, ms: 1, by: "clip" }] } },
      { ...plan, video: { ...clip, ends: [{ id: "clip", ms: Number.NaN, by: "clip" }] } },
      { ...plan, late_ms: "0" }, { ...plan, min_visible_ms: null }, { ...plan, last_at: "later" },
      { ...plan, video: undefined }, { ...plan, video: { ...clip, layers: [] } }, { ...plan, video: { ...clip, layers: [3] } },
      { ...plan, video: { ...clip, ends: [] } }, { ...plan, video: { ...clip, ends: [{ id: "clip", by: "clip" }] } },
      { ...plan, video: { ...clip, ends: [{ id: "clip", ms: -1, by: "clip" }] } },
      { ...plan, video: { ...clip, ends: [{ id: "clip", ms: null, by: "time" }] } },
      { ...plan, video: { ...clip, ends: [{ id: "clip", ms: 1, by: "other" }] } },
      { ...plan, video: { ...clip, ms: -1 } }, { ...plan, video: { ...clip, cap_ms: undefined } }]) {
      expect(parseSceneTrim({ ...trim, voice_plan: broken })).toBeNull();
    }
    const unknownLength = { ...plan, video: { ...clip, ends: [{ id: "clip", ms: null, by: "clip" }] } };
    const withoutVideo = { ...plan, video: null };
    for (const valid of [plan, unknownLength, withoutVideo, { ...plan, sound_wait_ms: 4_000 }]) {
      expect(parseSceneTrim({ ...trim, voice_plan: valid })).toEqual({ ...trim, voice_plan: valid });
    }
  });
});
