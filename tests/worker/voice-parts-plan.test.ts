import { describe, expect, it } from "vitest";
import { composeAlertScene, readSceneMedia, type AlertScene, type AlertSceneInput } from "../../src/channel/scene-media";
import { resolveEditorScene, type EditorMedia } from "../../src/dashboard/editor/preview";
import { applyMediaChoice, certainLengths, type MediaChoice } from "../../src/shared/media-list";
import { applySceneTrim } from "../../src/shared/scene-trim";
import type {
  AlertDocument, CompositionLayer, ImageLayer, LayerAnimation, ResolvedScene, SceneVoicePart, SceneVoicePlan, VideoLayer,
  VoicePosition
} from "../../src/shared/types";
import { overlayTiming, sceneSpans } from "../../src/shared/voice-order";
import {
  samplePieceSpans, sceneVoiceTimes, sceneWindows, voicePartsTiming, type SceneSampleVoice
} from "../../src/shared/voice-parts-plan";
import {
  voicePartsEnd, voicePartsNext, type VoicePartsEndInput, type VoicePartsState
} from "../../src/shared/voice-parts-run";
import { VOICE_ORDER_TIMES } from "../fixtures/voice-order-times";

const PICTURE = 1, UNKNOWN = 2, MISSING = 3, LOOP_CLIP = 4;
const V3 = 13, V6 = 16, V10 = 20, V20 = 30, S1_5 = 41, S6 = 46, TRIMMED = 62;
const rows = new Map<number, { r2_key: string; kind: "image" | "video" | "audio"; duration_ms: number | null;
  trim_start_ms: number | null; trim_end_ms: number | null }>(([
  [PICTURE, "image", null], [UNKNOWN, "video", null], [LOOP_CLIP, "video", 2_000],
  [V3, "video", 3_000], [V6, "video", 6_000], [V10, "video", 10_000], [V20, "video", 20_000],
  [S1_5, "audio", 1_500], [S6, "audio", 6_000]
] as const).map(([id, kind, duration_ms]) =>
  [id, { r2_key: `parts/${id}`, kind, duration_ms, trim_start_ms: null, trim_end_ms: null }] as const));
rows.set(TRIMMED, { r2_key: "parts/trimmed", kind: "video", duration_ms: 12_000, trim_start_ms: 2_000, trim_end_ms: 8_000 });

const none: LayerAnimation = { type: "none", delay_ms: 0, duration_ms: 0 };
const fade = (ms: number): LayerAnimation => ({ type: "fade", delay_ms: 0, duration_ms: ms });
const base = { x: 0, y: 0, w: 50, h: 50, z: 0, opacity: 1, enter: none, exit: none, states: ["normal" as const] };
const video = (id: string, mediaId: number, patch: Partial<VideoLayer> = {}): VideoLayer =>
  ({ ...base, id, type: "video", name: id, media_id: mediaId, audio: false, loop: false, fit: "cover", ...patch });
const image = (id: string, patch: Partial<ImageLayer> = {}): ImageLayer =>
  ({ ...base, id, type: "image", name: id, media_id: PICTURE, fit: "cover", ...patch });
const text = (id: string, patch: Partial<CompositionLayer> = {}): CompositionLayer => ({ ...base, id, type: "text", name: id,
  text: "{name}", role: null, font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null,
  shadow: null, align: "center", valign: "middle", max_lines: 2, bg: null, ...patch }) as CompositionLayer;
const speaking: CompositionLayer = { ...base, id: "speaking", type: "speaking", name: "speaking", style: "bars",
  color: "#ffffff", exit: fade(3_000) };
const late = { start: "after_voice" as const };
const withVoice = { end: "with_voice" as const };

const exact: AlertDocument["duration"] = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
const inexact: AlertDocument["duration"] = { mode: "media", min_ms: 4_000, max_ms: 15_000 };
const fixed = (ms: number): AlertDocument["duration"] => ({ mode: "fixed", min_ms: ms, max_ms: ms });

const part = (at: VoicePosition, ms: number, name = "a"): SceneVoicePart => ({ url: `/media/${name}.mp3`, ms, at });

interface Setup {
  layers?: CompositionLayer[];
  duration?: AlertDocument["duration"];
  soundId?: number;
  voice?: AlertSceneInput["voice"];
  order?: AlertDocument["tts"]["order"];
  chosen?: number;
  blocked?: boolean;
}

/** Startfall ohne Nachricht, wenn nichts anderes angegeben ist. */
const AFTER = { parts: [part("after", 3_000)], last_at: "after" as const };

function documentOf(setup: Setup): AlertDocument {
  return { v: 2, volume: 1, sound_media_id: setup.soundId ?? null, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "v", read_user_text: true, ...(setup.order ? { order: setup.order } : {}) },
    duration: setup.duration ?? exact, layers: setup.layers ?? [text("title"), video("clip", V10)] };
}

function compose(setup: Setup): AlertScene {
  const storedDoc = documentOf(setup);
  const { layers } = storedDoc;
  const list = layers.find((layer) => "media_list" in layer);
  const choice: MediaChoice | null = list && setup.chosen !== undefined
    ? { layer_id: list.id, media_id: setup.chosen, kind: rows.get(setup.chosen)!.kind as "image" | "video" } : null;
  const doc = applyMediaChoice(storedDoc, choice);
  const sql = { exec: (_query: string, id: number) => ({ toArray: () => rows.has(id) ? [rows.get(id)] : [] }) } as unknown as SqlStorage;
  return composeAlertScene({ storedDoc, doc, choice, lengthState: setup.blocked ? "neutral" : "normal",
    event: { type: "channel.raid", placeholders: { name: "Mira" }, avatarUrl: null, blocked: setup.blocked ?? false },
    canvas: { w: 1920, h: 1080 }, ttsUrl: null, ttsMs: 0, textOverride: null, aiText: null,
    voice: setup.voice === undefined ? AFTER : setup.voice }, readSceneMedia(sql, doc, "token"));
}
const sceneOf = (setup: Setup): ResolvedScene => compose(setup).scene;
const planOf = (setup: Setup): SceneVoicePlan => sceneOf(setup).voice_order!.plan;

/** Spielt einen Plan mit geplanten Enden durch und nennt jede Zeit. */
function run(plan: SceneVoicePlan, parts: SceneVoicePart[]) {
  const state: VoicePartsState = { plan, videoStartedMs: null, videoEndedMs: null,
    parts: parts.map(({ at }) => ({ at, state: "waiting", endedMs: null, heard: false })) };
  const spoken: Array<[number, number]> = [];
  for (let step = 0; step < 10; step += 1) {
    const next = voicePartsNext(state);
    if (plan.video && state.videoStartedMs === null && next.startVideoMs !== null) {
      state.videoStartedMs = next.startVideoMs;
      state.videoEndedMs = next.startVideoMs + plan.video.ms;
    } else if (next.speak) {
      const endedMs = next.speak.atMs + parts[next.speak.index]!.ms;
      state.parts[next.speak.index] = { at: parts[next.speak.index]!.at, state: "done", endedMs, heard: true };
      spoken.push([next.speak.atMs, endedMs]);
    } else return { video: state.videoStartedMs, spoken, anchor: next.anchorMs };
  }
  throw new Error("the order never ends");
}

type Row = [nr: number, announcement: VoicePosition, message: VoicePosition, videoMs: number, spoken: Array<[number, number]>,
  end: number, videoWithout: number, spokenWithout: [number, number], endWithout: number];
/** Tabelle 2.2 in Sekunden. Teile gleicher Stelle sind ein Audio. */
const TABLE = VOICE_ORDER_TIMES.map(({ nr, announcement, message, withMessage, withoutMessage }): Row => {
  const spans = [withMessage.announcement, withMessage.message].sort((a, b) => a[0] - b[0]);
  return [nr, announcement, message, withMessage.video[0], announcement === message ? [[spans[0]![0], spans[1]![1]]] : spans,
    withMessage.end, withoutMessage.video[0], withoutMessage.announcement, withoutMessage.end];
});
const RANK = { before: 0, with: 1, after: 2 };

/** Teile in Abspielreihenfolge und die letzte mögliche Stelle; die Nachricht wird vorgelesen. */
function voiceOf(announcement: VoicePosition, message: VoicePosition, withMessage = true) {
  const last_at = RANK[message] > RANK[announcement] ? message : announcement;
  if (!withMessage) return { parts: [part(announcement, 3_000)], last_at };
  if (announcement === message) return { parts: [part(announcement, 8_000)], last_at };
  const parts = [part(announcement, 3_000), part(message, 5_000, "b")];
  return { parts: RANK[message] < RANK[announcement] ? parts.reverse() : parts, last_at };
}
const seconds = (times: ReturnType<typeof run>) =>
  ({ video: times.video! / 1_000, spoken: times.spoken.map((span) => span.map((ms) => ms / 1_000)) });

describe("voicePartsTiming", () => {
  const doc: AlertDocument = { v: 2, volume: 1, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "v", read_user_text: true }, duration: exact,
    layers: [text("title"), video("clip", V10)] };
  const timing = (voice: ReturnType<typeof voiceOf>) => voicePartsTiming({ doc, choice: null, state: "normal",
    layerIds: new Set(["title", "clip"]), lengths: certainLengths(new Map([[V10, 10_000]])), visualMs: 10_000, exact: true,
    soundMs: 0, voice });

  it.each(TABLE)("plans row %i with a message (%s, %s)", (_nr, announcement, message, videoMs, spoken, end) => {
    const voice = voiceOf(announcement, message);
    const result = timing(voice);
    expect(result.visible_ms).toBe(end * 1_000);
    expect(result.plan.first_ms).toBe(spoken[0]![0] * 1_000);
    expect(seconds(run(result.plan, voice.parts))).toEqual({ video: videoMs, spoken });
  });

  it.each(TABLE)("plans row %i without a message (%s, %s)", (...row) => {
    const [, announcement, message, , , , videoMs, spoken, end] = row;
    const voice = voiceOf(announcement, message, false);
    const result = timing(voice);
    expect(result.visible_ms).toBe(end * 1_000);
    expect(result.plan.first_ms).toBe(spoken[0] * 1_000);
    expect(seconds(run(result.plan, voice.parts))).toEqual({ video: videoMs, spoken: [spoken] });
  });
});

describe("scene with parts of speech", () => {
  it("carries the block, the first part as voice and neither of the older fields", () => {
    const scene = sceneOf({ voice: voiceOf("with", "after") });
    expect(scene.voice_order).toEqual({
      parts: [part("with", 3_000), part("after", 5_000, "b")],
      plan: { first_ms: 0, sound_wait_ms: 0, wait_ms: 2_000, last_at: "after", min_visible_ms: 10_000, late_ms: 0,
        video: { layers: ["clip"], ends: [{ id: "clip", ms: 10_000, by: "clip" }], ms: 10_000, cap_ms: 30_000 } }
    });
    expect(scene.tts).toEqual({ url: "/media/a.mp3", start_ms: 0, ms: 3_000 });
    expect(scene).toMatchObject({ visual_ms: 10_000, visible_ms: 17_000, start_wait_ms: 2_000 });
    for (const key of ["after_voice", "end_uncertain", "early_end", "audio_end_ms"]) expect(scene).not.toHaveProperty(key);
  });

  it.each([
    ["row 2", "before", "with"], ["row 4", "with", "before"], ["row 6", "with", "after"]
  ] as const)("waits for the fixed sound: %s", (_name, announcement, message) => {
    const voice = voiceOf(announcement, message);
    expect(sceneOf({ voice, soundId: S1_5 }).tts!.start_ms).toBe(1_500);
    expect(sceneOf({ voice, soundId: S6 }).tts!.start_ms).toBe(4_000);
  });

  it("waits for the sound beyond a short video", () => {
    const plan = planOf({ layers: [video("clip", V3)], soundId: S6 });
    expect(plan).toMatchObject({ first_ms: 4_000, sound_wait_ms: 4_000 });
  });

  it("starts the late layers after the last part, not before the end of the video", () => {
    const layers = [video("clip", V10), text("thanks", late)];
    const withParts = (voice: ReturnType<typeof voiceOf>) => {
      const scene = sceneOf({ layers, voice });
      return [run(scene.voice_order!.plan, voice.parts).anchor, scene.visible_ms];
    };
    // Die späte Ebene steht 6 s, wie ein Alert nur mit ihr.
    expect(withParts(voiceOf("after", "after"))).toEqual([18_000, 24_000]);
    expect(withParts(voiceOf("after", "after", false))).toEqual([13_000, 19_000]);
    expect(withParts(voiceOf("with", "after"))).toEqual([15_000, 21_000]);
    expect(withParts(voiceOf("with", "after", false))).toEqual([10_000, 16_000]);
  });

  it("leaves room for the exit of layers that end with the voice", () => {
    const layers = [video("clip", V10), text("title", { ...withVoice, exit: fade(500) })];
    expect(sceneOf({ layers, voice: voiceOf("with", "after", false) }).visible_ms).toBe(10_500);
  });

  it("does not wait for the video when the last possible position is before it", () => {
    const voice = { parts: [part("before", 3_000)], last_at: "before" as const };
    const plan = planOf({ layers: [video("clip", V10), text("thanks", late)], voice });
    expect(run(plan, voice.parts)).toEqual({ video: 3_000, spoken: [[0, 3_000]], anchor: 3_000 });
  });

  it("ends with the exits when every layer ends with the voice", () => {
    const layers = [text("title", { ...withVoice, exit: fade(500) }), speaking];
    expect(sceneOf({ layers }).visible_ms).toBe(3_500);
  });

  it("holds the video back without a start reserve when a part comes before it", () => {
    const scene = sceneOf({ voice: voiceOf("before", "after") });
    expect(scene).not.toHaveProperty("start_wait_ms");
    // Ohne die Nachricht davor startet das Video sofort.
    expect(sceneOf({ voice: voiceOf("after", "before", false) }).start_wait_ms).toBe(2_000);
  });

  it("ends at 58 s without a start reserve", () => {
    const scene = sceneOf({ layers: [video("clip", UNKNOWN)], duration: fixed(56_000), voice: voiceOf("before", "with") });
    expect(scene).toMatchObject({ visible_ms: 58_000, audio_end_ms: 58_000 });
    expect(scene).not.toHaveProperty("start_wait_ms");
  });

  it("counts the late layers between the shortest and the longest duration", () => {
    const layers = (mediaId: number) => [video("clip", mediaId), text("thanks", late)];
    // Die späte Ebene steht die Mindestdauer von 4 s, das Video zählt höchstens 15 s.
    expect(sceneOf({ layers: layers(V10), duration: inexact })).toMatchObject({ visible_ms: 17_000,
      voice_order: { plan: { first_ms: 10_000, late_ms: 4_000 } } });
    expect(sceneOf({ layers: layers(V20), duration: inexact })).toMatchObject({ visible_ms: 22_000,
      voice_order: { plan: { first_ms: 15_000, late_ms: 4_000 } } });
  });

  it("puts the parts in the order they are played", () => {
    const [before, after] = voiceOf("before", "after").parts as [SceneVoicePart, SceneVoicePart];
    const wrong = compose({ voice: { parts: [after, before], last_at: "after" } });
    expect(JSON.stringify(wrong)).toBe(JSON.stringify(compose({ voice: voiceOf("before", "after") })));
    expect(wrong.scene.tts!.url).toBe(before.url);
    const same = [part("with", 1_000, "x"), part("before", 1_000, "y"), part("with", 1_000, "z")];
    expect(sceneOf({ voice: { parts: same, last_at: "with" } }).voice_order!.parts.map(({ url }) => url))
      .toEqual(["/media/y.mp3", "/media/x.mp3", "/media/z.mp3"]);
  });

  it("has the start reserve and the end of the audio without an exact duration too", () => {
    expect(sceneOf({ duration: inexact })).toMatchObject({ start_wait_ms: 2_000, visible_ms: 15_000, audio_end_ms: 15_000 });
  });

  it("plans up to the limit and always has the longest deadline", () => {
    const voice = { parts: [part("after", 4_000)], last_at: "after" as const };
    const built = compose({ layers: [video("clip", UNKNOWN)], duration: fixed(52_000), voice });
    expect(built.scene.visible_ms).toBe(56_000);
    expect(built.deadlineMs).toBe(60_000);
    expect(compose({}).deadlineMs).toBe(60_000);
    // Hinter der Grenze bleibt für die späte Ebene keine Sekunde.
    expect(sceneOf({ layers: [video("clip", UNKNOWN), text("thanks", late)], duration: fixed(52_000), voice }).visible_ms).toBe(56_000);
  });
});

describe("the video of a scene", () => {
  const list = (id: string): VideoLayer => video(id, V10, { media_list: { ids: [V3, V10, PICTURE] } });
  const planned = (setup: Setup) => {
    const { first_ms, video: played } = planOf(setup);
    return [first_ms, played];
  };

  it("ends with the chosen picture although another video is longer", () => {
    expect(planned({ layers: [list("list"), video("clip", V20)], chosen: PICTURE })).toEqual([6_000,
      { layers: ["list", "clip"], ends: [{ id: "list", ms: 6_000, by: "time" }], ms: 6_000, cap_ms: 30_000 }]);
  });

  it("ends with the chosen video", () => {
    expect(planned({ layers: [list("list"), video("clip", V20)], chosen: V10 })).toEqual([10_000,
      { layers: ["list", "clip"], ends: [{ id: "list", ms: 10_000, by: "clip" }], ms: 10_000, cap_ms: 30_000 }]);
  });

  it("ends with the longest video when the chosen layer is not shown", () => {
    const layers = [{ ...list("list"), states: ["neutral" as const] }, video("clip", V3)];
    expect(planned({ layers, chosen: V10 })).toEqual([3_000,
      { layers: ["clip"], ends: [{ id: "clip", ms: 3_000, by: "clip" }], ms: 3_000, cap_ms: 30_000 }]);
  });

  describe("beside another video without an exact duration", () => {
    const media: AlertDocument["duration"] = { mode: "media", min_ms: 6_000, max_ms: 30_000 };
    const times = (setup: Setup) => {
      const { visual_ms, visible_ms, voice_order } = sceneOf({ duration: media, voice: voiceOf("after", "after"), ...setup });
      const { first_ms, min_visible_ms } = voice_order!.plan;
      return { first_ms, min_visible_ms, visual_ms, visible_ms };
    };

    it.each([
      ["a picture", PICTURE, V20, media, 6_000, 16_000],
      ["a longer video", V20, V3, media, 20_000, 30_000],
      ["a shorter video", V10, V20, media, 10_000, 20_000],
      ["a video of unknown length", UNKNOWN, V20, media, 6_000, 16_000],
      ["a picture for a fixed duration", PICTURE, V20, fixed(8_000), 8_000, 18_000]
    ] as const)("stands as long as the chosen entry needs: %s", (_name, chosen, beside, duration, videoMs, endMs) => {
      // `visual_ms` ist im Overlay die Mindestlänge, wenn kein Teil zu hören war.
      expect(times({ layers: [list("list"), video("clip", beside)], chosen, duration }))
        .toEqual({ first_ms: videoMs, min_visible_ms: videoMs, visual_ms: videoMs, visible_ms: endMs });
    });

    it("counts only the chosen entry with a layer that ends with the voice", () => {
      const layers = [list("list"), video("clip", V20), text("title", withVoice)];
      expect(times({ layers, chosen: PICTURE })).toMatchObject({ min_visible_ms: 6_000, visible_ms: 16_000 });
    });

    it("keeps the longest video when the chosen layer is not shown or there is no list", () => {
      const expected = { first_ms: 20_000, min_visible_ms: 20_000, visual_ms: 20_000, visible_ms: 30_000 };
      const hidden = { ...list("list"), states: ["neutral" as const] };
      expect(times({ layers: [hidden, video("clip", V20)], chosen: PICTURE })).toEqual(expected);
      expect(times({ layers: [video("short", V3), video("clip", V20)] })).toEqual(expected);
    });

    it("leaves the same alert without parts of speech as it is", () => {
      const scene = sceneOf({ layers: [list("list"), video("clip", V20)], chosen: PICTURE, duration: media, voice: null });
      expect(scene).toMatchObject({ visual_ms: 20_000, visible_ms: 20_000 });
    });
  });

  it("ends with the last of two videos", () => {
    expect(planned({ layers: [video("short", V3), video("long", V10)] })).toEqual([10_000, { layers: ["short", "long"],
      ends: [{ id: "short", ms: 3_000, by: "clip" }, { id: "long", ms: 10_000, by: "clip" }], ms: 10_000, cap_ms: 30_000 }]);
  });

  it("counts a repeated, an unknown and a cut length", () => {
    expect(planned({ layers: [video("clip", LOOP_CLIP, { loop: true })] })).toEqual([6_000,
      { layers: ["clip"], ends: [{ id: "clip", ms: 6_000, by: "time" }], ms: 6_000, cap_ms: 30_000 }]);
    expect(planned({ layers: [video("clip", UNKNOWN)] })).toEqual([6_000,
      { layers: ["clip"], ends: [{ id: "clip", ms: null, by: "clip" }], ms: 6_000, cap_ms: 30_000 }]);
    expect(planned({ layers: [video("clip", V20)], duration: fixed(8_000) })).toEqual([8_000,
      { layers: ["clip"], ends: [{ id: "clip", ms: 8_000, by: "clip" }], ms: 8_000, cap_ms: 8_000 }]);
    expect(planned({ layers: [video("clip", V20)], duration: inexact })[0]).toBe(15_000);
  });

  it("does not raise a repeated video whose length is only an upper bound in an exact duration", () => {
    const layer = video("clip", V3, { loop: true });
    const lengths = new Map([[V3, { state: "at_most" as const, ms: 2_000 }]]);
    const timing = (isExact: boolean) => voicePartsTiming({
      doc: { v: 2, volume: 1, sound_media_id: null, ai: { enabled: false, prompt: "" },
        tts: { enabled: true, provider: "google", voice: "v", read_user_text: true },
        duration: isExact ? exact : { mode: "media", min_ms: 6_000, max_ms: 30_000 }, layers: [layer] },
      choice: null, state: "normal", lengths, layerIds: new Set(["clip"]), visualMs: 6_000, exact: isExact,
      soundMs: 0, voice: AFTER
    }).plan;
    expect(timing(true)).toMatchObject({ first_ms: 2_000, video: { ms: 2_000 } });
    expect(timing(false)).toMatchObject({ first_ms: 6_000, video: { ms: 6_000 } });
  });

  it.each([
    ["a picture without a list", [text("title"), image("picture")], false],
    ["no medium", [text("title")], false],
    ["a missing medium", [text("title"), video("clip", MISSING)], false],
    ["a video that is hidden in this state", [text("title", { states: ["normal", "neutral"] }), video("clip", V10)], true]
  ] as Array<[string, CompositionLayer[], boolean]>)("is none with %s", (_name, layers, blocked) => {
    const scene = sceneOf({ layers, blocked });
    expect(scene.voice_order!.plan).toMatchObject({ first_ms: 0, video: null });
    expect(scene).not.toHaveProperty("start_wait_ms");
  });

  it.each([["exact", exact], ["inexact", inexact]])("ignores a wrong anchor at the video: %s", (_name, duration) => {
    for (const [layers, chosen] of [
      [(anchor: Partial<VideoLayer>) => [text("title"), video("clip", V10, anchor)], undefined],
      [(anchor: Partial<VideoLayer>) => [text("title"), { ...list("list"), ...anchor }], PICTURE]
    ] as Array<[(anchor: Partial<VideoLayer>) => CompositionLayer[], number | undefined]>) {
      const expected = JSON.stringify(compose({ layers: layers({}), chosen, duration }));
      expect(JSON.stringify(compose({ layers: layers(late), chosen, duration }))).toBe(expected);
      expect(JSON.stringify(compose({ layers: layers(withVoice), chosen, duration }))).toBe(expected);
    }
  });

  it("keeps the anchors of the other layers", () => {
    const scene = sceneOf({ layers: [video("clip", V10, late), text("title", withVoice), text("thanks", late)] });
    expect(scene.layers.map(({ id, start, end }) => [id, start, end])).toEqual([
      ["clip", undefined, undefined], ["title", undefined, "with_voice"], ["thanks", "after_voice", undefined]]);
  });

  it.each([["null", null], ["no parts", { parts: [], last_at: "after" as const }],
    ["parts without audio", { parts: [part("after", 0), { ...part("after", 3_000), url: "" }], last_at: "after" as const }]
  ])("is a scene without a voice: %s", (_name, voice) => {
    const layers = [text("title", withVoice), video("clip", V10, late), text("thanks", late)];
    const order = { announcement: "before" as const, message: "after" as const };
    const plain = compose({ layers, order, voice });
    expect(plain.scene).not.toHaveProperty("voice_order");
    expect(JSON.stringify(plain)).toBe(JSON.stringify(compose({ layers, voice: null })));
  });
});

describe("voicePartsNext", () => {
  const plan = (patch: Partial<SceneVoicePlan> = {}): SceneVoicePlan => ({ first_ms: 0, sound_wait_ms: 0, wait_ms: 2_000,
    last_at: "after", min_visible_ms: 0, late_ms: 0,
    video: { layers: ["clip"], ends: [{ id: "clip", ms: 10_000, by: "clip" }], ms: 10_000, cap_ms: 30_000 }, ...patch });
  const waiting = (at: VoicePosition) => ({ at, state: "waiting" as const, endedMs: null, heard: false });
  const done = (at: VoicePosition, endedMs: number, heard = true) => ({ at, state: "done" as const, endedMs, heard });
  const state = (patch: Partial<VoicePartsState>): VoicePartsState =>
    ({ plan: plan(), parts: [], videoStartedMs: null, videoEndedMs: null, ...patch });

  it("knows only what is certain", () => {
    expect(voicePartsNext(state({ parts: [waiting("before"), waiting("after")] })))
      .toEqual({ startVideoMs: null, speak: { index: 0, atMs: 0 }, anchorMs: null });
    expect(voicePartsNext(state({ parts: [{ ...waiting("before"), state: "speaking" }, waiting("after")] })))
      .toEqual({ startVideoMs: null, speak: null, anchorMs: null });
    expect(voicePartsNext(state({ parts: [done("before", 3_100), waiting("after")], videoStartedMs: 3_400 })))
      .toEqual({ startVideoMs: 3_100, speak: null, anchorMs: null });
    expect(voicePartsNext(state({ parts: [waiting("with")] }))).toEqual({ startVideoMs: 0, speak: null, anchorMs: null });
  });

  it("follows the actual times", () => {
    // K4: Das Video endet 1 s früher.
    expect(voicePartsNext(state({ parts: [waiting("after"), waiting("after")], videoStartedMs: 0, videoEndedMs: 9_000 })).speak)
      .toEqual({ index: 0, atMs: 9_000 });
    expect(voicePartsNext(state({ parts: [done("after", 12_200), waiting("after")], videoStartedMs: 0, videoEndedMs: 9_000 })).speak)
      .toEqual({ index: 1, atMs: 12_200 });
  });

  it("speaks with a video that never started from the time it counts as ended", () => {
    expect(voicePartsNext(state({ parts: [done("before", 3_000), waiting("with")], videoEndedMs: 5_000 })).speak)
      .toEqual({ index: 1, atMs: 5_000 });
  });

  it("makes the next part wait for the sound when the first one failed", () => {
    expect(voicePartsNext(state({ plan: plan({ sound_wait_ms: 4_000 }), parts: [done("with", 500, false), waiting("with")],
      videoStartedMs: 0 })).speak).toEqual({ index: 1, atMs: 4_000 });
  });

  it("never sets the anchor before the last part is settled", () => {
    expect(voicePartsNext(state({ parts: [done("after", 13_000), done("after", 15_000, false)], videoStartedMs: 0,
      videoEndedMs: 10_000 })).anchorMs).toBe(15_000);
  });

  it("plays part after part without a video", () => {
    expect(voicePartsNext(state({ plan: plan({ video: null }), parts: [done("before", 3_000), waiting("after")] })))
      .toEqual({ startVideoMs: 3_000, speak: { index: 1, atMs: 3_000 }, anchorMs: null });
  });
});

describe("voicePartsEnd", () => {
  const end = (patch: Partial<VoicePartsEndInput>) => voicePartsEnd({ spokenEndMs: 18_000, videoEndMs: 10_000, anchorMs: 18_000,
    lateMs: 0, hasLate: false, minVisibleMs: 0, visualMs: 10_000, leaveExitMs: 0, allLeave: false, limitMs: 58_000, ...patch });

  it("takes the latest point, up to the limit", () => {
    expect(end({})).toEqual({ endMs: 20_000, playLate: false });
    expect(end({ videoEndMs: 21_000 }).endMs).toBe(21_000);
    expect(end({ minVisibleMs: 22_000 }).endMs).toBe(22_000);
    expect(end({ leaveExitMs: 2_500 }).endMs).toBe(20_500);
    expect(end({ hasLate: true, lateMs: 6_000 })).toEqual({ endMs: 24_000, playLate: true });
    expect(end({ videoEndMs: 70_000 }).endMs).toBe(58_000);
  });

  it("drops the late layers when less than 1 s is left", () => {
    const input = { hasLate: true, lateMs: 6_000, spokenEndMs: 10_000 };
    expect(end({ ...input, anchorMs: 57_000 })).toEqual({ endMs: 58_000, playLate: true });
    expect(end({ ...input, anchorMs: 57_001 })).toEqual({ endMs: 57_001, playLate: false });
  });

  it("keeps the length without a voice when nothing was heard", () => {
    const silent = { spokenEndMs: null, anchorMs: 4_000, videoEndMs: 0 };
    expect(end(silent).endMs).toBe(10_000);
    expect(end({ ...silent, allLeave: true, leaveExitMs: 500 }).endMs).toBe(10_000);
    expect(end({ ...silent, hasLate: true, lateMs: 9_000 })).toEqual({ endMs: 13_000, playLate: true });
  });

  it("does not count the exit of layers that stay because nothing was heard", () => {
    expect(end({ spokenEndMs: null, anchorMs: 10_000, leaveExitMs: 500 }).endMs).toBe(10_000);
  });

  it("ends with the longest exit when every layer leaves", () => {
    expect(end({ allLeave: true, leaveExitMs: 500 }).endMs).toBe(18_500);
  });
});

/** Was der Editor zeigt: dieselben Längen, aber Beispielteile ohne Adresse. */
function editorScene(setup: Setup & { voice: { parts: SceneVoicePart[]; last_at: VoicePosition } }): ResolvedScene {
  const media = [...rows].map(([id, item]): EditorMedia => ({ id, kind: item.kind, name: String(id), mime: "", bytes: 1, url: `/m/${id}`,
    duration_ms: item.duration_ms, trim_start_ms: item.trim_start_ms, trim_end_ms: item.trim_end_ms }));
  const doc = documentOf(setup);
  const list = doc.layers.find((layer) => "media_list" in layer);
  const sample: SceneSampleVoice = { parts: setup.voice.parts.map(({ at, ms }) => ({ at, ms })), last_at: setup.voice.last_at };
  return resolveEditorScene(doc, media, { w: 1920, h: 1080 }, "channel.raid", "normal", undefined,
    list && setup.chosen !== undefined ? { layerId: list.id, mediaId: setup.chosen } : undefined, null, false, sample);
}

describe("times of a scene with parts of speech", () => {
  const ms = ([from, to]: [number, number]) => ({ startMs: from * 1_000, endMs: to * 1_000 });
  const anchored = () => [video("clip", V10), text("title"), text("thanks", late), text("leaving", withVoice)];

  it.each(VOICE_ORDER_TIMES.flatMap((row) => [true, false].map((withMessage) =>
    [`Nr. ${String(row.nr)} ${withMessage ? "with" : "without"} a message`, row, withMessage] as const)))("%s", (_name, row, withMessage) => {
    const expected = withMessage ? row.withMessage : row.withoutMessage;
    const voice = voiceOf(row.announcement, row.message, withMessage);
    for (const scene of [sceneOf({ voice }), editorScene({ voice })]) {
      expect(scene.visible_ms).toBe(expected.end * 1_000);
      const times = sceneVoiceTimes(scene)!;
      const spans = [expected.announcement, ...(withMessage ? [row.withMessage.message] : [])].sort((a, b) => a[0] - b[0]).map(ms);
      const joined = withMessage && row.announcement === row.message;
      expect(times.parts).toEqual(joined ? [{ startMs: spans[0]!.startMs, endMs: spans[1]!.endMs }] : spans);
      expect(times.video).toEqual(ms(expected.video));
      expect(times.anchorMs).toBe(expected.anchor * 1_000);
      expect(times.clips.get("clip")).toEqual({ holdMs: expected.video[1] * 1_000, silentMs: expected.video[1] * 1_000 });
      const all = { startMs: 0, exitStartMs: expected.end * 1_000, endMs: expected.end * 1_000 };
      expect([...sceneWindows(scene, overlayTiming)]).toEqual([["title", all], ["clip", { ...all, startMs: expected.video[0] * 1_000 }]]);
    }
    // Andere Ebenen setzen am Einsatz ein oder gehen dort.
    const scene = editorScene({ voice, layers: anchored() });
    const windows = sceneWindows(scene, overlayTiming);
    const anchorMs = expected.anchor * 1_000;
    expect(windows.get("thanks")).toEqual({ startMs: anchorMs, exitStartMs: scene.visible_ms, endMs: scene.visible_ms });
    expect(windows.get("leaving")).toEqual({ startMs: 0, exitStartMs: anchorMs, endMs: anchorMs });
    expect(windows.get("title")!.startMs).toBe(0);
  });

  it.each(VOICE_ORDER_TIMES)("splits a joined part where the message begins: Nr. $nr", ({ announcement, message, withMessage }) => {
    const scene = sceneOf({ voice: voiceOf(announcement, message) });
    const pieces = [{ at: announcement, ms: 3_000 }, { at: message, ms: 5_000 }];
    const messageFirst = RANK[message] < RANK[announcement];
    expect(samplePieceSpans(scene, messageFirst ? [...pieces].reverse() : pieces))
      .toEqual((messageFirst ? [withMessage.message, withMessage.announcement] : [withMessage.announcement, withMessage.message]).map(ms));
  });

  it("sets the anchor by the last possible position, not by the last part (Nr. 6 without a message)", () => {
    const [announcement] = voiceOf("with", "after", false).parts;
    const read = sceneOf({ voice: { parts: [announcement!], last_at: "after" } });
    const silent = sceneOf({ voice: { parts: [announcement!], last_at: "with" } });
    expect([sceneVoiceTimes(read)!.anchorMs, sceneVoiceTimes(silent)!.anchorMs]).toEqual([10_000, 3_000]);
  });

  const media: AlertDocument["duration"] = { mode: "media", min_ms: 6_000, max_ms: 30_000 };
  const list = (patch: Partial<VideoLayer> = {}) => video("clip", V10, { media_list: { ids: [V3, V10, PICTURE] }, ...patch });
  const setups: Array<[string, Setup]> = [
    ["a picture from the list", { layers: [text("title"), list(), video("other", V20)], chosen: PICTURE }],
    ["a video from the list", { layers: [text("title"), list()], chosen: V3, duration: media }],
    ["a repeated video", { layers: [text("title"), video("clip", LOOP_CLIP, { loop: true })] }],
    ["a sound of 1.5 s", { soundId: S1_5 }],
    ["a sound of 6 s", { soundId: S6 }],
    ["a fixed duration", { duration: fixed(8_000) }],
    ["a trimmed video", { layers: [text("title"), video("clip", TRIMMED)] }],
    ["a trimmed video and a sound", { layers: [text("title"), video("clip", TRIMMED), text("thanks", late)], soundId: S1_5, duration: media }],
    ["anchored layers", { layers: [...anchored(), speaking] }],
    ["no video", { layers: [text("title"), text("thanks", late)] }],
    ["a video of unknown length", { layers: [text("title"), video("clip", UNKNOWN)] }]
  ];
  it.each(setups)("are the same in the editor and on the server with %s", (_name, setup) => {
    const seen = (scene: ResolvedScene) => ({ visual_ms: scene.visual_ms, visible_ms: scene.visible_ms,
      start_wait_ms: scene.start_wait_ms, audio_end_ms: scene.audio_end_ms, sound: scene.sound?.ms, tts: [scene.tts!.start_ms, scene.tts!.ms],
      plan: scene.voice_order!.plan, parts: scene.voice_order!.parts.map(({ at, ms: length }) => [at, length]),
      layers: scene.layers.map(({ id, type, start, end, exit }) => ({ id, type, start, end, exit })),
      windows: [...sceneWindows(scene, overlayTiming)], times: sceneVoiceTimes(scene) });
    for (const { announcement, message } of VOICE_ORDER_TIMES) for (const withMessage of [true, false]) {
      const voice = voiceOf(announcement, message, withMessage);
      const order = { announcement, message };
      const built = compose({ ...setup, voice, order });
      const editor = editorScene({ ...setup, voice, order });
      expect(seen(editor)).toEqual(seen(built.trim ? applySceneTrim(built.scene, built.trim) : built.scene));
      expect(editor.voice_order!.parts.every(({ url }) => url === "")).toBe(true);
    }
  });

  it("begins the common exit neither before the last part nor before the anchor", () => {
    const layers = (exitMs: number) => [video("clip", V10), text("title", { exit: fade(exitMs) })];
    const exitOf = (setup: Setup) => sceneWindows(sceneOf(setup), overlayTiming).get("title")!.exitStartMs;
    expect(exitOf({ layers: layers(1_000), voice: voiceOf("with", "after") })).toBe(16_000);
    expect(exitOf({ layers: layers(5_000), voice: voiceOf("with", "after") })).toBe(15_000);
    // Nr. 6 ohne Nachricht: Der Einsatz (10 s) zählt nur, wenn eine Ebene an ihm hängt.
    expect(exitOf({ layers: layers(5_000), voice: voiceOf("with", "after", false) })).toBe(5_000);
    expect(exitOf({ layers: [...layers(5_000), text("leaving", withVoice)], voice: voiceOf("with", "after", false) })).toBe(10_000);
  });

  it("ends a layer at the anchor when its entrance has not begun by then", () => {
    const leaving = (enter: LayerAnimation) => sceneWindows(sceneOf({ voice: voiceOf("with", "after"),
      layers: [video("clip", V10), text("title"), text("leaving", { ...withVoice, enter, exit: fade(1_000) })] }), overlayTiming).get("leaving");
    const slide = (delay_ms: number): LayerAnimation => ({ type: "slide", from: "left", delay_ms, duration_ms: 300 });
    const [cut, whole] = [15_000, 16_000].map((endMs) => ({ startMs: 0, exitStartMs: 15_000, endMs }));
    expect([leaving({ ...fade(300), delay_ms: 15_000 }), leaving(slide(20_000))]).toEqual([cut, cut]);
    // Ein begonnener Eingang läuft in den Ausgang, und „Skalieren“ ist schon vorher zu sehen.
    expect([leaving({ ...fade(300), delay_ms: 14_900 }), leaving({ type: "scale", delay_ms: 20_000, duration_ms: 300 })]).toEqual([whole, whole]);
  });

  it("stops every video at its own end and mutes a repeated one at the common end", () => {
    const clips = (setup: Setup) => Object.fromEntries(sceneVoiceTimes(sceneOf({ voice: voiceOf("after", "after"), ...setup }))!.clips);
    const at = (holdMs: number | null, silentMs: number) => ({ holdMs, silentMs });
    expect(clips({ layers: [video("short", V6), video("long", V10)] })).toEqual({ short: at(6_000, 6_000), long: at(10_000, 10_000) });
    expect(clips({ layers: [video("short", V6, { loop: true }), video("long", V10)] }))
      .toEqual({ short: at(null, 10_000), long: at(10_000, 10_000) });
    expect(clips({ layers: [list(), video("again", V3, { loop: true }), video("long", V20)], chosen: PICTURE }))
      .toEqual({ again: at(null, 6_000), long: at(6_000, 6_000) });
    expect(clips({ layers: [video("clip", V20)], duration: fixed(8_000) })).toEqual({ clip: at(8_000, 8_000) });
    // Nach einem Teil davor zählt alles ab dem Start des Videos.
    expect(clips({ layers: [video("clip", V10)], voice: voiceOf("before", "after") })).toEqual({ clip: at(13_000, 13_000) });
  });

  it("cuts a part at the limit and drops what would begin behind it", () => {
    const layers = [video("clip", UNKNOWN), text("thanks", late), text("title")];
    const voice = (length: number) => ({ parts: [part("after", length)], last_at: "after" as const });
    const behind = sceneOf({ layers, duration: fixed(57_000), voice: voice(2_000) });
    expect(behind.visible_ms).toBe(56_000);
    expect(sceneVoiceTimes(behind)).toMatchObject({ parts: [null], anchorMs: null, playLate: false });
    expect(sceneWindows(behind, overlayTiming).get("thanks")).toBeNull();
    expect(samplePieceSpans(behind, [{ at: "after", ms: 2_000 }])).toEqual([null]);

    const cut = sceneOf({ layers, duration: fixed(53_000), voice: voice(5_000) });
    expect(sceneVoiceTimes(cut)).toMatchObject({ parts: [{ startMs: 53_000, endMs: 56_000 }], anchorMs: null });
    expect(samplePieceSpans(cut, [{ at: "after", ms: 2_000 }, { at: "after", ms: 3_000 }]))
      .toEqual([{ startMs: 53_000, endMs: 55_000 }, { startMs: 55_000, endMs: 56_000 }]);

    // Einsatz knapp vor der Grenze: Er steht noch da, die späte Ebene hat keine Sekunde mehr.
    const close = sceneOf({ layers, duration: fixed(53_500), voice: voice(2_000) });
    expect(sceneVoiceTimes(close)).toMatchObject({ anchorMs: 55_500, playLate: false });
    expect(sceneWindows(close, overlayTiming).get("thanks")).toBeNull();
  });

  it("leaves every other scene to sceneSpans", () => {
    for (const layers of [[video("clip", V10, late), text("title", withVoice)], [text("title"), video("clip", V10)]]) {
      const doc = documentOf({ layers });
      const scene = resolveEditorScene(doc, [], { w: 1920, h: 1080 }, "channel.raid", "normal", undefined, undefined, null, false, 5_000);
      expect(sceneVoiceTimes(scene)).toBeNull();
      expect([...sceneWindows(scene, overlayTiming)]).toEqual([...sceneSpans(scene, overlayTiming)]);
    }
  });
});
