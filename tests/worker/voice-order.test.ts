import { describe, expect, it } from "vitest";
import { composeAlertScene, readSceneMedia, type AlertScene, type AlertSceneInput } from "../../src/channel/scene-media";
import { resolveEditorScene, type EditorMedia } from "../../src/dashboard/editor/preview";
import { validateComposition } from "../../src/shared/compose";
import { applyMediaChoice, type MediaChoice } from "../../src/shared/media-list";
import { applySceneTrim, parseSceneTrim, type SceneTrim } from "../../src/shared/scene-trim";
import type {
  AlertDocument, CompositionLayer, ImageLayer, LayerAnimation, ResolvedScene, SceneAfterVoice, VideoLayer
} from "../../src/shared/types";
import {
  lateWaitUntil, overlayTiming, sceneSpans, voiceOrderLengths, voiceTransition
} from "../../src/shared/voice-order";

interface MediaRow {
  r2_key: string;
  kind: "image" | "video" | "audio";
  duration_ms: number | null;
  trim_start_ms: number | null;
  trim_end_ms: number | null;
}

const row = (kind: MediaRow["kind"], durationMs: number | null, start: number | null = null, end: number | null = null): MediaRow =>
  ({ r2_key: `order/${kind}`, kind, duration_ms: durationMs, trim_start_ms: start, trim_end_ms: end });

const PICTURE = 1;
const UNKNOWN = 2;
const MISSING = 3;
const V1 = 11, V2 = 12, V8 = 18, V10 = 20, V12 = 22, V14 = 24, V20 = 30, V30 = 40;
const S1_5 = 41, S6 = 46, S20 = 50, S30 = 60;
const LOOP_CLIP = 61, TRIMMED = 62, UNCERTAIN = 63, OPEN_START = 64;
const rows = new Map<number, MediaRow>([
  [PICTURE, row("image", null)],
  [UNKNOWN, row("video", null)],
  ...([[V1, 1_000], [V2, 2_000], [V8, 8_000], [V10, 10_000], [V12, 12_000], [V14, 14_000], [V20, 20_000], [V30, 30_000]] as const)
    .map(([id, ms]): [number, MediaRow] => [id, row("video", ms)]),
  ...([[S1_5, 1_500], [S6, 6_000], [S20, 20_000], [S30, 30_000]] as const)
    .map(([id, ms]): [number, MediaRow] => [id, row("audio", ms)]),
  [LOOP_CLIP, row("video", 20_000, 3_000, 5_000)],
  [TRIMMED, row("video", 12_000, 2_000, 8_000)],
  [UNCERTAIN, row("video", null, 0, 10_000)],
  [OPEN_START, row("video", 12_000, 3_000)]
]);

const none: LayerAnimation = { type: "none", delay_ms: 0, duration_ms: 0 };
const fade = (ms: number, delay = 0): LayerAnimation => ({ type: "fade", delay_ms: delay, duration_ms: ms });
const base = { x: 0, y: 0, w: 50, h: 50, z: 0, opacity: 1, enter: none, exit: none, states: ["normal" as const] };
const late = { start: "after_voice" as const };
const withVoice = { end: "with_voice" as const };

const video = (id: string, mediaId: number, patch: Partial<VideoLayer> = {}): VideoLayer =>
  ({ ...base, id, type: "video", name: id, media_id: mediaId, audio: false, loop: false, fit: "cover", ...patch });
const image = (id: string, patch: Partial<ImageLayer> = {}): ImageLayer =>
  ({ ...base, id, type: "image", name: id, media_id: PICTURE, fit: "cover", ...patch });
const text = (id: string, patch: Partial<CompositionLayer> = {}): CompositionLayer => ({ ...base, id, type: "text", name: id,
  text: "{name}", role: id === "title" ? "main" : null, font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff",
  stroke: null, shadow: null, align: "center", valign: "middle", max_lines: 2, bg: null, ...patch }) as CompositionLayer;
const speaking: CompositionLayer = { ...base, id: "speaking", type: "speaking", name: "speaking", style: "bars",
  color: "#ffffff", exit: fade(3_000) };

const exact: AlertDocument["duration"] = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
const inexact: AlertDocument["duration"] = { mode: "media", min_ms: 4_000, max_ms: 15_000 };
const fixed = (ms: number): AlertDocument["duration"] => ({ mode: "fixed", min_ms: ms, max_ms: ms });

interface Setup {
  layers: CompositionLayer[];
  duration?: AlertDocument["duration"];
  soundId?: number;
  /** Length of the voice; 0 is an alert whose voice failed. */
  voiceMs?: number;
  ttsEnabled?: boolean;
  /** Medium chosen from the list of the list layer. */
  chosen?: number;
  blocked?: boolean;
}

function document(setup: Setup): AlertDocument {
  return { v: 2, volume: 1, sound_media_id: setup.soundId ?? null, ai: { enabled: false, prompt: "" },
    tts: { enabled: setup.ttsEnabled ?? true, provider: "google", voice: "v", read_user_text: false },
    duration: setup.duration ?? exact, layers: setup.layers };
}

function compose(setup: Setup): AlertScene {
  const storedDoc = document(setup);
  const list = setup.layers.find((layer) => "media_list" in layer);
  const choice: MediaChoice | null = list && setup.chosen !== undefined
    ? { layer_id: list.id, media_id: setup.chosen, kind: rows.get(setup.chosen)!.kind as "image" | "video" } : null;
  const doc = applyMediaChoice(storedDoc, choice);
  const voiceMs = setup.voiceMs ?? 5_000;
  const input: AlertSceneInput = { storedDoc, doc, choice, lengthState: setup.blocked ? "neutral" : "normal",
    event: { type: "channel.raid", placeholders: { name: "Mira" }, avatarUrl: null, blocked: setup.blocked ?? false },
    canvas: { w: 1920, h: 1080 }, ttsUrl: voiceMs > 0 ? "/media/voice.mp3" : null, ttsMs: voiceMs, textOverride: null, aiText: null };
  const sql = { exec: (_query: string, id: number) => ({ toArray: () => rows.has(id) ? [rows.get(id)] : [] }) } as unknown as SqlStorage;
  return composeAlertScene(input, readSceneMedia(sql, doc, "token"));
}

/** The version for overlay pages that can trim, which is also what the editor shows. */
const trimmedScene = (built: AlertScene): ResolvedScene => built.trim ? applySceneTrim(built.scene, built.trim) : built.scene;

function editorScene(setup: Setup): ResolvedScene {
  const media = [...rows].map(([id, item]): EditorMedia => ({ id, kind: item.kind, name: String(id), mime: "", bytes: 1, url: `/m/${id}`,
    duration_ms: item.duration_ms, trim_start_ms: item.trim_start_ms, trim_end_ms: item.trim_end_ms }));
  const list = setup.layers.find((layer) => "media_list" in layer);
  return resolveEditorScene(document(setup), media, { w: 1920, h: 1080 }, "channel.raid", "normal", undefined,
    list && setup.chosen !== undefined ? { layerId: list.id, mediaId: setup.chosen } : undefined, null, false, setup.voiceMs ?? 5_000);
}

const times = (scene: ResolvedScene) => ({ visual_ms: scene.visual_ms, visible_ms: scene.visible_ms,
  start_wait_ms: scene.start_wait_ms, audio_end_ms: scene.audio_end_ms, after_voice: scene.after_voice,
  voice: [scene.tts?.start_ms, scene.tts?.ms], spans: [...sceneSpans(scene, overlayTiming)] });

/** 1.5 s sound, voice, text up to the end of the voice, then a 12 s video. */
const example = (voiceMs: number): Setup =>
  ({ layers: [text("title", withVoice), video("clip", V12, late)], soundId: S1_5, voiceMs });

const list = (id: string, patch: Partial<VideoLayer> = {}): VideoLayer =>
  video(id, V10, { media_list: { ids: [V10, V14, PICTURE] }, ...patch });

const TABLE: Array<[string, Setup, number]> = [
  ["exact, late image", { layers: [image("still", late)] }, 11_000],
  ["exact, late repeated 2 s clip", { layers: [video("clip", LOOP_CLIP, { ...late, loop: true })] }, 11_000],
  ["exact, late video of unknown length", { layers: [video("clip", UNKNOWN, late)] }, 11_000],
  ["inexact, late 12 s video", { layers: [video("clip", V12, late)], duration: inexact }, 17_000],
  ["inexact, late 20 s video", { layers: [video("clip", V20, late)], duration: inexact }, 20_000],
  ["fixed 8 s, late 12 s video", { layers: [video("clip", V12, late)], duration: fixed(8_000) }, 13_000],
  ["exact, late image next to a late 2 s video", { layers: [image("still", late), video("clip", V2, late)] }, 7_000],
  ["late image, immediate 30 s video, fixed 8 s",
    { layers: [image("still", late), video("clip", V30)], duration: fixed(8_000) }, 13_000],
  ["late image, immediate 30 s video, inexact", { layers: [image("still", late), video("clip", V30)], duration: inexact }, 15_000],
  ["late image, immediate 30 s video, exact", { layers: [image("still", late), video("clip", V30)] }, 30_000],
  ["exact, late 12 s video trimmed to 6 s", { layers: [video("clip", TRIMMED, late)] }, 11_000],
  ["sound 6 s, late image", { layers: [image("still", late)], soundId: S6 }, 15_000],
  ["sound 20 s, late image", { layers: [image("still", late)], soundId: S20 }, 20_000],
  ["late list shows the image, immediate 8 s video", { layers: [list("list", late), video("clip", V8)], chosen: PICTURE }, 11_000],
  ["late list shows the 10 s video", { layers: [list("list", late)], chosen: V10 }, 15_000],
  ["immediate list shows the 14 s video, late image", { layers: [list("list"), image("still", late)], chosen: V14 }, 14_000],
  ["immediate list shows the image, immediate 20 s video, late image",
    { layers: [list("list"), video("clip", V20), image("still", late)], chosen: PICTURE }, 11_000],
  ["late image, immediate 20 s video", { layers: [image("still", late), video("clip", V20)] }, 20_000],
  ["everything ends with the voice, longest exit 0.5 s, speaking layer",
    { layers: [text("title", { ...withVoice, exit: fade(300, 200) }), image("still", { ...withVoice, exit: fade(400) }), speaking] }, 5_500],
  ["text ends with the voice, immediate 20 s video", { layers: [text("title", withVoice), video("clip", V20)] }, 20_000]
];

describe("order after the voice: visible length", () => {
  it.each([[2_000, 15_500, 3_500], [8_000, 21_500, 9_500], [15_000, 28_500, 16_500]])(
    "shows the example with a voice of %i ms for %i ms", (voiceMs, visibleMs, startMs) => {
      const { scene, trim } = compose(example(voiceMs));
      expect(trim).toBeNull();
      expect(scene.visible_ms).toBe(visibleMs);
      expect(scene.visual_ms).toBe(12_000);
      expect(scene.tts).toMatchObject({ start_ms: 1_500, ms: voiceMs });
      expect(scene.after_voice).toEqual({ voice_end_ms: startMs, wait_ms: 2_000, min_visible_ms: 0, rest_ms: 12_000 });
      expect(scene.sound?.ms).toBe(visibleMs);
      expect(sceneSpans(scene, overlayTiming).get("clip")).toEqual({ startMs, exitStartMs: visibleMs, endMs: visibleMs });
      expect(sceneSpans(scene, overlayTiming).get("title")).toEqual({ startMs: 0, exitStartMs: startMs, endMs: startMs });
    });

  it("gives the example 25.5 s until the deadline and no start reserve", () => {
    const { scene, deadlineMs } = compose(example(8_000));
    expect(deadlineMs).toBe(25_500);
    expect(scene).not.toHaveProperty("start_wait_ms");
    expect(scene).not.toHaveProperty("audio_end_ms");
  });

  it.each(TABLE)("%s", (_name, setup, visibleMs) => {
    const media = new Map([...rows].map(([id, item]) => [id, item.kind]));
    expect(validateComposition(document(setup), media).errors).toEqual([]);
    expect(trimmedScene(compose(setup)).visible_ms).toBe(visibleMs);
  });

  it.each(TABLE)("equals the editor scene: %s", (_name, setup) => {
    expect(times(editorScene(setup))).toEqual(times(trimmedScene(compose(setup))));
  });

  it("counts the untrimmed version with the file length", () => {
    const { scene, trim } = compose({ layers: [video("clip", TRIMMED, late)] });
    expect(scene).toMatchObject({ visual_ms: 12_000, visible_ms: 17_000, after_voice: { rest_ms: 12_000 } });
    expect(trim).toMatchObject({ visual_ms: 6_000, visible_ms: 11_000, after_voice: { rest_ms: 6_000 } });
  });

  it("takes the length of a group from the chosen entry alone, without exact duration too", () => {
    const setup: Setup = { layers: [list("list", late), video("clip", V14, late)], duration: inexact };
    expect(compose({ ...setup, chosen: PICTURE }).scene.after_voice?.rest_ms).toBe(4_000);
    expect(compose({ ...setup, chosen: V10 }).scene.after_voice?.rest_ms).toBe(10_000);
  });

  it("counts the fixed sound only in an exact alert that shows no video at all, up to 30 s", () => {
    const minimum = (setup: Setup) => compose({ soundId: S20, ...setup }).scene.after_voice?.min_visible_ms;
    expect(minimum({ layers: [image("still", late)] })).toBe(20_000);
    expect(minimum({ layers: [image("still", late)], soundId: S30 })).toBe(30_000);
    expect(minimum({ layers: [image("still", late), video("gone", MISSING)] })).toBe(20_000);
    expect(minimum({ layers: [video("clip", V12, late)] })).toBe(0);
    expect(minimum({ layers: [image("still", late), video("clip", V12, withVoice)] })).toBe(0);
    expect(minimum({ layers: [image("still", late)], duration: inexact })).toBe(0);
  });

  it("reserves time only for videos that start at once", () => {
    expect(compose({ layers: [video("clip", V12, late)] }).scene).not.toHaveProperty("start_wait_ms");
    expect(compose({ layers: [image("still", late), video("clip", V12)] }).scene.start_wait_ms).toBe(2_000);
    const trimmedLate = compose({ layers: [video("clip", OPEN_START, late)], duration: fixed(8_000) });
    expect(trimmedLate.trim!.start_wait_ms).toBeNull();
    const trimmedNow = compose({ layers: [image("still", late), video("clip", OPEN_START)], duration: fixed(8_000) });
    expect(trimmedNow.trim!.start_wait_ms).toBe(2_000);
  });

  it("sets audio_end_ms for older pages in every ordered scene without exact duration", () => {
    expect(compose({ layers: [video("clip", V12, late)], duration: inexact }).scene.audio_end_ms).toBe(17_000);
    expect(compose({ layers: [text("title", withVoice)], duration: fixed(6_000) }).scene.audio_end_ms).toBe(5_000);
  });

  it("returns null for the lengths when no visible layer carries a field", () => {
    const doc = document({ layers: [text("title"), video("clip", V12, late)] });
    const input = { doc, choice: null, state: "normal" as const, lengths: new Map(), visualMs: 6_000 };
    expect(voiceOrderLengths({ ...input, layerIds: new Set(["title"]) })).toBeNull();
    expect(voiceOrderLengths({ ...input, layerIds: new Set(["title", "clip"]) })).toEqual({ min_visible_ms: 0, rest_ms: 6_000, late: true });
  });
});

describe("order after the voice: budget", () => {
  it("caps the visible length at 58 s, with a start reserve at 56 s", () => {
    const plain = compose({ layers: [image("still", late)], duration: fixed(50_000), voiceMs: 9_500 });
    expect(plain.scene.visible_ms).toBe(58_000);
    expect(plain.deadlineMs).toBe(60_000);
    const reserve = compose({ layers: [image("still", late), video("clip", OPEN_START)], duration: fixed(50_000), voiceMs: 9_500 });
    expect(reserve.trim).toMatchObject({ visible_ms: 56_000, start_wait_ms: 2_000, deadline_ms: 60_000 });
  });

  it("drops the late layers with less than 1 s left and keeps their length in the block", () => {
    const { scene } = compose({ layers: [text("title"), video("clip", V12, { ...late, exit: fade(4_000) })], voiceMs: 57_500 });
    expect(scene.visible_ms).toBe(57_500);
    expect(scene.after_voice?.rest_ms).toBe(12_000);
    const spans = sceneSpans(scene, overlayTiming);
    expect(spans.get("clip")).toBeNull();
    expect(spans.get("title")).toEqual({ startMs: 0, exitStartMs: 57_500, endMs: 57_500 });
    const enough = compose({ layers: [video("clip", V12, late)], voiceMs: 57_000 }).scene;
    expect(enough.visible_ms).toBe(58_000);
    expect(sceneSpans(enough, overlayTiming).get("clip")).toEqual({ startMs: 57_000, exitStartMs: 58_000, endMs: 58_000 });
  });

  it("measures the room for late layers against 56 s with a start reserve", () => {
    const { scene } = compose({ layers: [video("now", V8), video("clip", V12, late)], voiceMs: 55_500 });
    expect(scene).toMatchObject({ start_wait_ms: 2_000, visible_ms: 55_500 });
    expect(sceneSpans(scene, overlayTiming).get("clip")).toBeNull();
  });

  it("counts stored times of an exit without an animation as 0 in every value of the scene", () => {
    const unused: LayerAnimation = { type: "none", delay_ms: 1_000, duration_ms: 3_000 };
    for (const make of [
      (exit: LayerAnimation): Setup => ({ layers: [text("title", { ...withVoice, exit }), image("still", { ...withVoice, exit })] }),
      (exit: LayerAnimation): Setup => ({ layers: [text("title", { exit }), image("still", withVoice)], duration: fixed(1_000), voiceMs: 500 }),
      (exit: LayerAnimation): Setup => ({ layers: [text("title", { ...withVoice, exit }), video("clip", TRIMMED, { ...late, exit })] })
    ]) {
      const built = compose(make(unused));
      expect(built).toEqual(compose(make(none)));
      expect([...sceneSpans(built.scene, overlayTiming)]).toEqual([...sceneSpans(compose(make(none)).scene, overlayTiming)]);
    }
    // Without an order the scene keeps the stored values.
    const plain = compose({ layers: [text("title", { exit: unused })] });
    expect(plain.scene.layers[0]?.exit).toEqual(unused);
    const failed = compose({ layers: [text("title", { ...withVoice, exit: unused })], voiceMs: 0 });
    expect(failed.scene.layers[0]?.exit).toEqual(unused);
  });

  it("leaves room in the deadline for a hanging voice, a slow video and a failed voice", () => {
    const s11 = compose({ layers: [text("title", withVoice), image("still", withVoice)] });
    expect(s11.scene).toMatchObject({ visual_ms: 6_000, visible_ms: 5_000 });
    expect(s11.deadlineMs).toBe(9_000);
    const s20 = compose({ layers: [text("title", { exit: fade(5_000) }), image("still", withVoice)], duration: fixed(1_000), voiceMs: 500 });
    expect(s20.deadlineMs).toBe(9_000);
    const s21 = compose({ layers: [video("clip", V12, late)], duration: inexact, soundId: S30 });
    expect(s21.scene).toMatchObject({ visible_ms: 21_000, audio_end_ms: 21_000 });
    expect(s21.deadlineMs).toBe(25_000);
    // The immediate video lasts longest: 2 s start reserve, its 30 s and 2 s.
    const reserve = compose({ layers: [image("still", late), video("clip", V30)] });
    expect(reserve.scene).toMatchObject({ start_wait_ms: 2_000, visible_ms: 30_000 });
    expect(reserve.deadlineMs).toBe(34_000);
  });
});

describe("order after the voice: alerts that do not use it", () => {
  const both = { states: ["normal" as const, "neutral" as const] };
  const plainLayers = [text("title", both), video("clip", TRIMMED, both), image("still", both)];
  const orderedLayers = [text("title", { ...both, ...withVoice }), video("clip", TRIMMED, { ...both, ...late }), image("still", both)];

  it.each<[string, Partial<Setup>]>([
    ["voice off", { ttsEnabled: false, voiceMs: 0 }], ["voice failed", { voiceMs: 0 }], ["neutral", { blocked: true, voiceMs: 0 }]
  ])("equals the document without the fields: %s", (_name, patch) => {
    for (const duration of [exact, inexact, fixed(7_000)]) {
      expect(JSON.stringify(compose({ layers: orderedLayers, duration, ...patch })))
        .toBe(JSON.stringify(compose({ layers: plainLayers, duration, ...patch })));
    }
  });

  it.each<[string, VideoLayer]>([
    ["medium is gone", video("late", MISSING)], ["layer is hidden in this state", video("late", V12, { states: ["neutral"] })]
  ])("equals the document without the fields when the only late layer drops out: %s", (_name, layer) => {
    for (const duration of [exact, inexact, fixed(7_000)]) {
      expect(JSON.stringify(compose({ layers: [...plainLayers, { ...layer, ...late }], duration })))
        .toBe(JSON.stringify(compose({ layers: [...plainLayers, layer], duration })));
    }
  });
});

describe("order after the voice: stored trim record", () => {
  const setups: Array<[string, Setup]> = [
    ["late trimmed video", { layers: [text("title", withVoice), video("clip", TRIMMED, late)], soundId: S1_5 }],
    ["uncertain end", { layers: [image("still", late), video("clip", UNCERTAIN)] }],
    ["fixed, trimmed start at once", { layers: [image("still", late), video("clip", OPEN_START)], duration: fixed(50_000), voiceMs: 9_500 }]
  ];

  it.each(setups)("keeps the fields and ranges older code expects: %s", (_name, setup) => {
    const { scene, trim } = compose(setup);
    for (const version of [scene, applySceneTrim(scene, trim!)]) {
      expect(version).not.toHaveProperty("end_uncertain");
      expect(version).not.toHaveProperty("early_end");
    }
    expect(trim).toMatchObject({ end_uncertain: null, early_end: null });
    const { after_voice: block, ...known } = trim!;
    expect(block).toBeDefined();
    expect(Object.keys(known)).toEqual(["layers", "visual_ms", "visible_ms", "start_wait_ms", "audio_end_ms",
      "end_uncertain", "early_end", "deadline_ms"]);
    expect(parseSceneTrim(known)).toEqual(known);
  });

  it.each(setups)("gives the directly resolved trimmed scene, also through JSON: %s", (_name, setup) => {
    const { scene, trim } = compose(setup);
    const stored = JSON.parse(JSON.stringify({ scene, trim })) as { scene: ResolvedScene; trim: unknown };
    expect(parseSceneTrim(stored.trim)).toEqual(trim);
    const applied = applySceneTrim(scene, trim!);
    expect(applySceneTrim(stored.scene, parseSceneTrim(stored.trim)!)).toEqual(applied);
    // The editor resolves the trimmed version directly; only text and URLs of its examples differ.
    const direct = editorScene(setup);
    expect(times(applied)).toEqual(times(direct));
    expect(applied.sound?.ms).toBe(direct.sound?.ms);
    expect(applied.layers.map(({ id, start, end, media }) => ({ id, start, end, trim: media?.trim })))
      .toEqual(direct.layers.map(({ id, start, end, media }) => ({ id, start, end, trim: media?.trim })));
  });

  it("keeps the uncertain end of an alert without the fields and stores no block for it", () => {
    const { trim } = compose({ layers: [video("clip", UNCERTAIN)] });
    expect(trim).toMatchObject({ end_uncertain: true, early_end: { layers: ["clip"], min_ms: 0 } });
    expect(trim).not.toHaveProperty("after_voice");
    expect(parseSceneTrim(JSON.parse(JSON.stringify(trim)))).not.toHaveProperty("after_voice");
  });

  it("plays a record without the block without any order", () => {
    const { scene, trim } = compose(setups[0]![1]);
    const older: SceneTrim = { ...trim! };
    delete older.after_voice;
    const applied = applySceneTrim(scene, older);
    expect(applied).not.toHaveProperty("after_voice");
    for (const layer of applied.layers) {
      expect(layer).not.toHaveProperty("start");
      expect(layer).not.toHaveProperty("end");
    }
    expect(scene.layers.find((layer) => layer.id === "clip")?.start).toBe("after_voice");
  });

  it("rejects a record with a broken block and allows times above 60 s", () => {
    const trim = compose(setups[0]![1]).trim!;
    const block = trim.after_voice!;
    const long = { ...trim, after_voice: { ...block, voice_end_ms: 70_000 } };
    expect(parseSceneTrim(long)).toEqual(long);
    for (const broken of [null, "x", [], {}, { ...block, voice_end_ms: -1 }, { ...block, wait_ms: 1.5 },
      { ...block, min_visible_ms: "0" }, { ...block, rest_ms: null }]) {
      expect(parseSceneTrim({ ...trim, after_voice: broken })).toBeNull();
    }
  });
});

describe("overlayTiming", () => {
  it("starts the exit window no earlier than the given time", () => {
    expect(overlayTiming(6_000, [fade(4_000)])).toEqual({ visibleMs: 6_000, exitWindowMs: 4_000, exitStartMs: 2_000 });
    expect(overlayTiming(6_000, [fade(4_000)], 5_000)).toEqual({ visibleMs: 6_000, exitWindowMs: 4_000, exitStartMs: 5_000 });
    expect(overlayTiming(3_000, [fade(4_000)])).toMatchObject({ exitStartMs: 0 });
  });
});

describe("sceneSpans", () => {
  it("runs every layer from 0 to the end without a block", () => {
    const { scene } = compose({ layers: [text("title", { exit: fade(500) }), video("clip", V12)] });
    const all = { startMs: 0, exitStartMs: 11_500, endMs: 12_000 };
    expect([...sceneSpans(scene, overlayTiming)]).toEqual([["title", all], ["clip", all]]);
  });

  it("starts the exit window at the transition at the earliest and leaves out layers that end with the voice", () => {
    const { scene } = compose({ layers: [text("title", { ...withVoice, exit: fade(300, 200) }), video("clip", V1, { ...late, exit: fade(4_000) })] });
    expect(scene.visible_ms).toBe(6_000);
    expect(sceneSpans(scene, overlayTiming).get("clip")).toEqual({ startMs: 5_000, exitStartMs: 5_000, endMs: 6_000 });
    expect(sceneSpans(scene, overlayTiming).get("title")).toEqual({ startMs: 0, exitStartMs: 5_000, endMs: 5_500 });
    const long = compose({ layers: [text("title", { ...withVoice, exit: fade(4_000) }), video("clip", V12, { ...late, exit: fade(500) })] }).scene;
    expect(sceneSpans(long, overlayTiming).get("clip")).toEqual({ startMs: 5_000, exitStartMs: 16_500, endMs: 17_000 });
  });
});

describe("lateWaitUntil", () => {
  const order = (voiceEndMs: number): SceneAfterVoice => ({ voice_end_ms: voiceEndMs, wait_ms: 2_000, min_visible_ms: 0, rest_ms: 12_000 });
  it.each([
    [9_500, 9_500, 11_500], [9_500, 11_500, 11_500], [56_500, 56_500, 57_000], [57_000, 57_000, 57_000], [57_500, 57_500, null]
  ])("voice end %i, completed at %i: %s", (voiceEndMs, completedMs, expected) => {
    expect(lateWaitUntil({ order: order(voiceEndMs), completedMs, limitMs: 58_000 })).toBe(expected);
  });

  it("waits at most 2 s after a voice that ends early", () => {
    expect(lateWaitUntil({ order: order(9_500), completedMs: 1_500, limitMs: 58_000 })).toBe(3_500);
  });
});

describe("voiceTransition", () => {
  const order: SceneAfterVoice = { voice_end_ms: 9_500, wait_ms: 2_000, min_visible_ms: 0, rest_ms: 12_000 };
  const input = { order, visualMs: 12_000, result: "spoken" as const, transitionMs: 9_500, limitMs: 58_000, hasLate: true, exitMs: 0 };

  it("ends the rest after the transition, whenever the voice ends (S1 to S7)", () => {
    for (const [transitionMs, endMs] of [[9_500, 21_500], [8_500, 20_500], [11_000, 23_000], [11_500, 23_500]] as const) {
      expect(voiceTransition({ ...input, transitionMs })).toEqual({ endMs, playLate: true });
    }
    for (const [transitionMs, endMs] of [[1_500, 13_500], [3_500, 15_500]] as const) {
      expect(voiceTransition({ ...input, result: "failed", transitionMs })).toEqual({ endMs, playLate: true });
    }
  });

  it("never ends before the minimum, after a failure not before the length without a voice either", () => {
    const longer = { ...order, min_visible_ms: 30_000 };
    expect(voiceTransition({ ...input, order: longer }).endMs).toBe(30_000);
    expect(voiceTransition({ ...input, order: longer, result: "failed" }).endMs).toBe(30_000);
    expect(voiceTransition({ ...input, result: "failed", visualMs: 25_000, transitionMs: 0 }).endMs).toBe(25_000);
    expect(voiceTransition({ ...input, visualMs: 25_000 }).endMs).toBe(21_500);
  });

  it("without late layers ends after the rest or, after a failure, the longest exit (S11 to S13, S20)", () => {
    const all = { ...input, order: { ...order, voice_end_ms: 5_000, rest_ms: 0 }, visualMs: 6_000, hasLate: false };
    expect(voiceTransition({ ...all, transitionMs: 5_000 })).toEqual({ endMs: 5_000, playLate: false });
    expect(voiceTransition({ ...all, transitionMs: 7_000 })).toEqual({ endMs: 7_000, playLate: false });
    expect(voiceTransition({ ...all, result: "failed", transitionMs: 2_000 })).toEqual({ endMs: 6_000, playLate: false });
    expect(voiceTransition({ ...all, order: { ...order, min_visible_ms: 1_000, rest_ms: 2_000 }, visualMs: 1_000,
      result: "failed", transitionMs: 2_000, exitMs: 5_000 })).toEqual({ endMs: 7_000, playLate: false });
  });

  it("caps the end and drops the late layers with less than 1 s left (S8 to S10, S18)", () => {
    const long = { ...input, order: { ...order, rest_ms: 50_000 } };
    expect(voiceTransition(long)).toEqual({ endMs: 58_000, playLate: true });
    expect(voiceTransition({ ...long, transitionMs: 57_000 })).toEqual({ endMs: 58_000, playLate: true });
    expect(voiceTransition({ ...long, transitionMs: 57_500 })).toEqual({ endMs: 57_500, playLate: false });
    expect(voiceTransition({ ...long, transitionMs: 57_500, order: { ...order, min_visible_ms: 57_800 } }))
      .toEqual({ endMs: 57_800, playLate: false });
    expect(voiceTransition({ ...long, transitionMs: 58_200 })).toEqual({ endMs: 58_000, playLate: false });
  });
});
