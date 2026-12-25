import { describe, expect, it } from "vitest";
import { resolveScene } from "../../src/shared/compose";
import {
  applyMediaChoice, defaultMediaChoice, exactDeadlineMs, exactVisual, exactVisualMs, sceneDeadlineMs
} from "../../src/shared/media-list";
import type { ClipLength } from "../../src/shared/media-trim";
import type { MediaChoice, MediaKind } from "../../src/shared/media-list";
import type { AlertDocument, VideoLayer } from "../../src/shared/types";

const animation = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const geometry = { x: 0, y: 0, w: 50, h: 50, z: 1, fit: "cover" as const, opacity: 1, enter: animation, exit: animation };

function video(id: string, mediaId: number, extra: Partial<VideoLayer> = {}): VideoLayer {
  return { id, type: "video", name: id, media_id: mediaId, audio: true, loop: false, states: ["normal"], ...geometry, ...extra };
}

function makeDoc(layers: AlertDocument["layers"], duration: Partial<AlertDocument["duration"]> = {}, soundId: number | null = null): AlertDocument {
  return {
    v: 2, volume: 1, sound_media_id: soundId,
    ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "v", read_user_text: false },
    duration: { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true, ...duration },
    layers
  };
}

const listDoc = makeDoc([video("main", 1, { media_list: { ids: [1, 2, 4] } })]);
const choose = (media_id: number, kind: "image" | "video"): MediaChoice => ({ layer_id: "main", media_id, kind });
const durations = new Map([[1, 2_000], [4, 12_000], [5, 41_000]]);

describe("applyMediaChoice", () => {
  it("turns a video layer into an image and drops audio and loop", () => {
    const result = applyMediaChoice(listDoc, choose(2, "image"));
    const layer = result.layers[0]!;
    expect(layer).toMatchObject({ type: "image", media_id: 2 });
    expect(layer).not.toHaveProperty("audio");
    expect(layer).not.toHaveProperty("loop");
    expect(layer).not.toHaveProperty("media_list");
  });

  it("does not mutate the input", () => {
    const before = JSON.stringify(listDoc);
    applyMediaChoice(listDoc, choose(2, "image"));
    applyMediaChoice(listDoc, null);
    expect(JSON.stringify(listDoc)).toBe(before);
  });

  it("makes an image layer a silent video for a video choice, and removes the list layer for null", () => {
    const imageDoc = makeDoc([{ ...video("main", 2, { media_list: { ids: [2, 1] } }), type: "image" } as never]);
    expect(applyMediaChoice(imageDoc, choose(1, "video")).layers[0]).toMatchObject({
      type: "video", media_id: 1, audio: false, loop: false
    });
    expect(applyMediaChoice(listDoc, null).layers).toEqual([]);
  });

  it("keeps the layer timing when the chosen entry changes the layer type", () => {
    const videoDoc = makeDoc([video("main", 1, { media_list: { ids: [1, 2] }, start: "after_voice" })]);
    expect(applyMediaChoice(videoDoc, choose(2, "image")).layers[0]).toMatchObject({ type: "image", start: "after_voice" });
    expect(applyMediaChoice(videoDoc, choose(1, "video")).layers[0]).toMatchObject({ type: "video", start: "after_voice" });
    const imageDoc = makeDoc([{ ...video("main", 2, { media_list: { ids: [2, 1] }, end: "with_voice" }), type: "image" } as never]);
    expect(applyMediaChoice(imageDoc, choose(1, "video")).layers[0]).toMatchObject({ type: "video", end: "with_voice" });
    expect(applyMediaChoice(imageDoc, choose(2, "image")).layers[0]).toMatchObject({ type: "image", end: "with_voice" });
  });

  it("works on a layer without a list and ignores unknown layers", () => {
    const plain = makeDoc([video("main", 1)]);
    expect(applyMediaChoice(plain, choose(4, "video")).layers[0]).toMatchObject({ media_id: 4, audio: true });
    expect(applyMediaChoice(plain, { layer_id: "zz", media_id: 4, kind: "video" })).toEqual(plain);
    expect(applyMediaChoice(plain, null)).toEqual(plain);
  });
});

describe("defaultMediaChoice", () => {
  const kinds = new Map<number, MediaKind>([[1, "video"], [2, "image"]]);
  it("returns the media_id entry of the list layer", () => {
    expect(defaultMediaChoice(listDoc, kinds)).toEqual({ layer_id: "main", media_id: 1, kind: "video" });
    expect(defaultMediaChoice(makeDoc([video("main", 1)]), kinds)).toBeNull();
    expect(defaultMediaChoice(listDoc, new Map())).toBeNull();
  });
});

describe("exactVisualMs", () => {
  it("uses the video length, capped at 30 s", () => {
    expect(exactVisualMs(listDoc, choose(1, "video"), "normal", durations)).toBe(2_000);
    expect(exactVisualMs(listDoc, choose(4, "video"), "normal", durations)).toBe(12_000);
    const long = makeDoc([video("main", 5, { media_list: { ids: [5] } })]);
    expect(exactVisualMs(long, { layer_id: "main", media_id: 5, kind: "video" }, "normal", durations)).toBe(30_000);
  });

  it("falls back to min_ms or the fixed sound for images and unknown lengths", () => {
    expect(exactVisualMs(listDoc, choose(2, "image"), "normal", durations)).toBe(6_000);
    expect(exactVisualMs(listDoc, choose(9, "video"), "normal", durations)).toBe(6_000);
    const withSound = makeDoc(listDoc.layers, {}, 7);
    expect(exactVisualMs(withSound, choose(2, "image"), "normal", new Map([[7, 9_000]]))).toBe(9_000);
    expect(exactVisualMs(withSound, choose(1, "video"), "normal", new Map([[1, 4_000], [7, 9_000]]))).toBe(4_000);
  });

  it("ignores unchosen entries and other video layers when a list exists", () => {
    const two = makeDoc([video("main", 1, { media_list: { ids: [1, 4] } }), video("other", 5)]);
    expect(exactVisualMs(two, choose(1, "video"), "normal", durations)).toBe(2_000);
    expect(exactVisualMs(two, null, "normal", durations)).toBe(6_000);
    const hidden = makeDoc([video("main", 1, { media_list: { ids: [1] }, states: ["normal"] }), video("other", 5, { states: ["normal", "neutral"] })]);
    expect(exactVisualMs(hidden, choose(1, "video"), "neutral", durations)).toBe(6_000);
  });

  it("takes a video choice of another layer as is: the choice is trusted, its layer_id is not compared", () => {
    // The choice is made for the list layer by the caller; exactVisualMs only reads kind and media_id.
    expect(exactVisualMs(listDoc, { layer_id: "elsewhere", media_id: 4, kind: "video" }, "normal", durations)).toBe(12_000);
    expect(exactVisualMs(listDoc, { layer_id: "elsewhere", media_id: 4, kind: "image" }, "normal", durations)).toBe(6_000);
  });

  it("without a list takes the longest video visible in the state", () => {
    const plain = makeDoc([video("a", 1), video("b", 4), video("c", 5, { states: ["neutral"] })]);
    expect(exactVisualMs(plain, null, "normal", durations)).toBe(12_000);
  });

  it("is undefined without exact or for fixed mode", () => {
    expect(exactVisualMs({ ...listDoc, duration: { mode: "media", min_ms: 6_000, max_ms: 30_000 } }, null, "normal", durations)).toBeUndefined();
    expect(exactVisualMs({ ...listDoc, duration: { mode: "fixed", min_ms: 6_000, max_ms: 6_000, exact: true } }, null, "normal", durations)).toBeUndefined();
  });

  it("computes the deadline", () => {
    expect(exactDeadlineMs(12_000)).toBe(16_000);
    expect(exactDeadlineMs(56_000)).toBe(60_000);
  });

  it("repeats a short looping video for the still duration", () => {
    const looping = makeDoc([video("main", 1, { loop: true })]);
    const once = makeDoc([video("main", 1, { loop: false })]);
    expect(exactVisualMs(looping, null, "normal", new Map([[1, 2_000]]))).toBe(6_000);
    expect(exactVisualMs(once, null, "normal", new Map([[1, 2_000]]))).toBe(2_000);
    expect(exactVisualMs(looping, null, "normal", new Map([[1, 40_000]]))).toBe(30_000);
    expect(exactVisualMs(looping, null, "normal", new Map([[1, 7_000]]))).toBe(7_000);
    // A list layer repeats its chosen video; an image layer that shows a video never repeats it.
    const loopingList = makeDoc([video("main", 1, { loop: true, media_list: { ids: [1, 2] } })]);
    expect(exactVisualMs(loopingList, choose(1, "video"), "normal", durations)).toBe(6_000);
    expect(exactVisualMs(listDoc, choose(1, "video"), "normal", durations)).toBe(2_000);
    const imageList = makeDoc([{ ...video("main", 2, { media_list: { ids: [2, 1] } }), type: "image" } as never]);
    expect(exactVisualMs(imageList, choose(1, "video"), "normal", durations)).toBe(2_000);
    // Unknown lengths never repeat; the still duration is the fallback anyway.
    expect(exactVisualMs(looping, null, "normal", new Map())).toBe(6_000);
  });
});

describe("exactVisual with clip lengths", () => {
  const clips = (entries: Array<[number, ClipLength]>) => new Map<number, ClipLength>(entries);

  it("marks an uncertain end only when an at_most clip decides the length", () => {
    const plain = makeDoc([video("main", 1, { loop: false })]);
    expect(exactVisual(plain, null, "normal", clips([[1, { state: "at_most", ms: 10_000 }]])))
      .toEqual({ ms: 10_000, uncertain: true, earlyEnd: { layers: ["main"], min_ms: 0 } });
    expect(exactVisual(plain, null, "normal", clips([[1, { state: "exact", ms: 10_000 }]])))
      .toEqual({ ms: 10_000, uncertain: false });
    expect(exactVisual(plain, null, "normal", clips([[1, { state: "at_least", ms: 60_000 }]])))
      .toEqual({ ms: 30_000, uncertain: false });
    expect(exactVisual(plain, null, "normal", clips([[1, { state: "unknown" }]]))).toEqual({ ms: 6_000, uncertain: false });
    const two = makeDoc([video("a", 1, { loop: false }), video("b", 4, { loop: false })]);
    expect(exactVisual(two, null, "normal", clips([[1, { state: "at_most", ms: 9_000 }], [4, { state: "exact", ms: 9_000 }]])))
      .toEqual({ ms: 9_000, uncertain: false });
    expect(exactVisual(two, null, "normal", clips([[1, { state: "at_most", ms: 9_000 }], [4, { state: "exact", ms: 4_000 }]])))
      .toEqual({ ms: 9_000, uncertain: true, earlyEnd: { layers: ["a"], min_ms: 4_000 } });
  });

  it("repeats only clips of a certain length", () => {
    const looping = makeDoc([video("main", 1, { loop: true })]);
    expect(exactVisual(looping, null, "normal", clips([[1, { state: "exact", ms: 2_000 }]]))?.ms).toBe(6_000);
    // A repeated clip never ends before its length, even when the end of the file may come earlier.
    expect(exactVisual(looping, null, "normal", clips([[1, { state: "at_most", ms: 2_000 }]])))
      .toEqual({ ms: 2_000, uncertain: false });
  });

  it("names the deciding clips that may end early and what the others need", () => {
    const atMost = (ms: number): ClipLength => ({ state: "at_most", ms });
    const exact = (ms: number): ClipLength => ({ state: "exact", ms });
    // With a list only the chosen entry decides; a repeated one never ends early, whatever other videos do.
    const loopingList = makeDoc([video("main", 1, { loop: true, media_list: { ids: [1, 2] } }), video("extra", 4)]);
    expect(exactVisual(loopingList, choose(1, "video"), "normal", clips([[1, atMost(10_000)], [4, atMost(3_000)]])))
      .toEqual({ ms: 10_000, uncertain: false });
    const onceList = makeDoc([video("main", 1, { media_list: { ids: [1, 2] } }), video("extra", 4)]);
    expect(exactVisual(onceList, choose(1, "video"), "normal", clips([[1, atMost(10_000)], [4, atMost(3_000)]])))
      .toEqual({ ms: 10_000, uncertain: true, earlyEnd: { layers: ["main"], min_ms: 0 } });
    // Without a list every visible video decides: clips that may end early are named, the others give the minimum.
    const three = makeDoc([video("a", 1), video("b", 4), video("c", 5, { loop: true })]);
    expect(exactVisual(three, null, "normal", clips([[1, atMost(9_000)], [4, atMost(7_000)], [5, exact(2_000)]])))
      .toEqual({ ms: 9_000, uncertain: true, earlyEnd: { layers: ["a", "b"], min_ms: 6_000 } });
    expect(exactVisual(three, null, "normal", clips([[1, atMost(9_000)], [4, exact(5_000)], [5, atMost(3_000)]])))
      .toEqual({ ms: 9_000, uncertain: true, earlyEnd: { layers: ["a"], min_ms: 5_000 } });
    expect(exactVisual(three, null, "normal", clips([[1, atMost(9_000)], [4, atMost(9_000)]])))
      .toEqual({ ms: 9_000, uncertain: true, earlyEnd: { layers: ["a", "b"], min_ms: 0 } });
    // A repeated clip that may end early is as long as it counts.
    expect(exactVisual(three, null, "normal", clips([[1, atMost(9_000)], [5, atMost(8_000)]])))
      .toEqual({ ms: 9_000, uncertain: true, earlyEnd: { layers: ["a"], min_ms: 8_000 } });
    expect(exactVisual(three, null, "normal", clips([[1, atMost(9_000)], [5, atMost(9_000)]])))
      .toEqual({ ms: 9_000, uncertain: false });
    // Above 30 s the cap decides: a certain clip that reaches it leaves nothing uncertain.
    expect(exactVisual(three, null, "normal", clips([[1, atMost(40_000)], [4, exact(35_000)]])))
      .toEqual({ ms: 30_000, uncertain: false });
    expect(exactVisual(three, null, "normal", clips([[1, atMost(40_000)], [4, exact(20_000)]])))
      .toEqual({ ms: 30_000, uncertain: true, earlyEnd: { layers: ["a"], min_ms: 20_000 } });
  });
});

describe("sceneDeadlineMs", () => {
  const scene = (patch: Record<string, unknown>) => ({ visual_ms: 6_000, visible_ms: 6_000, tts: null, ...patch }) as never;

  it("follows the visible length for exact durations", () => {
    expect(sceneDeadlineMs(scene({ visible_ms: 12_000 }), true, 41_000)).toBe(16_000);
  });

  it("follows the file lengths otherwise and adds the start reserve, at most 60 s", () => {
    expect(sceneDeadlineMs(scene({}), false, 30_000)).toBe(32_000);
    expect(sceneDeadlineMs(scene({ tts: { start_ms: 0, ms: 3_000 } }), false, 0)).toBe(11_000);
    expect(sceneDeadlineMs(scene({ start_wait_ms: 2_000 }), false, 4_000)).toBe(10_000);
    expect(sceneDeadlineMs(scene({ visual_ms: 60_000, start_wait_ms: 2_000 }), false, 0)).toBe(60_000);
  });

  it("leaves room for the regular end behind a full start reserve, at most 60 s", () => {
    // 4 s sound, 3 s speech from 4 s, files of at most 4 s: 9 s visible. The clock may start only after the full
    // 2 s reserve, so the deadline needs the reserve and 2 s like an exact duration behind the visible end.
    const tts = { start_ms: 4_000, ms: 3_000 };
    expect(sceneDeadlineMs(scene({ visual_ms: 4_000, visible_ms: 9_000, tts, start_wait_ms: 2_000 }), false, 4_000)).toBe(13_000);
    // Without a reserve the regular end starts with the clock and needs no extra room.
    expect(sceneDeadlineMs(scene({ visual_ms: 4_000, visible_ms: 9_000, tts }), false, 4_000)).toBe(9_000);
    expect(sceneDeadlineMs(scene({ visual_ms: 56_000, visible_ms: 56_000, start_wait_ms: 2_000 }), false, 0)).toBe(60_000);
  });
});

describe("resolveScene with exact", () => {
  const urls = new Map([[1, { url: "/m/1", kind: "video" as const }], [2, { url: "/m/2", kind: "image" as const }]]);
  const event = { type: "channel.follow" } as const;

  it("adds sound.ms, start_wait_ms and caps at 56 s with TTS", () => {
    const doc = { ...makeDoc([video("main", 1)], {}, 7), tts: { enabled: true, provider: "google" as const, voice: "v", read_user_text: false } };
    const scene = resolveScene(doc, "normal", event, {
      visualMs: 4_000, mediaUrls: urls, soundUrl: "/m/s", ttsUrl: "/t", ttsAt: 0, ttsMs: 70_000
    });
    expect(scene.visible_ms).toBe(56_000);
    expect(scene.sound).toEqual({ url: "/m/s", ms: 56_000 });
    expect(scene.start_wait_ms).toBe(2_000);
    expect(exactDeadlineMs(scene.visible_ms)).toBe(60_000);
  });

  it("has no start_wait_ms without a video layer in the scene", () => {
    const doc = makeDoc([{ ...video("main", 2), type: "image" } as never]);
    const scene = resolveScene(doc, "normal", event, { visualMs: 6_000, mediaUrls: urls });
    expect(scene).not.toHaveProperty("start_wait_ms");
  });

  it("treats exact with mode fixed as not exact: no sound length, no shared start, 60 s limit", () => {
    const doc = { ...makeDoc([video("main", 1)], { mode: "fixed", min_ms: 4_000, max_ms: 4_000 }, 7),
      tts: { enabled: true, provider: "google" as const, voice: "v", read_user_text: false } };
    expect(doc.duration.exact).toBe(true);
    const plain = resolveScene(doc, "normal", event, { mediaUrls: urls, soundUrl: "/m/s" });
    expect(plain.visible_ms).toBe(4_000);
    expect(plain.sound).toEqual({ url: "/m/s" });
    expect(plain).not.toHaveProperty("start_wait_ms");
    const spoken = resolveScene(doc, "normal", event, { mediaUrls: urls, soundUrl: "/m/s", ttsUrl: "/t", ttsAt: 0, ttsMs: 70_000 });
    expect(spoken.visible_ms).toBe(60_000);
    expect(spoken.sound).toEqual({ url: "/m/s" });
    expect(spoken).not.toHaveProperty("start_wait_ms");
  });

  it("is unchanged without exact, including the 60 s limit", () => {
    const doc = { ...makeDoc([video("main", 1)], {}, 7), tts: { enabled: true, provider: "google" as const, voice: "v", read_user_text: false } };
    delete (doc.duration as { exact?: true }).exact;
    const scene = resolveScene(doc, "normal", event, {
      visualMs: 4_000, mediaUrls: urls, soundUrl: "/m/s", ttsUrl: "/t", ttsMs: 70_000
    });
    expect(scene.visible_ms).toBe(60_000);
    expect(scene.sound).toEqual({ url: "/m/s" });
    expect(scene).not.toHaveProperty("start_wait_ms");
  });
});
