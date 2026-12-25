import { describe, expect, it } from "vitest";
import {
  hasAudibleVideo, otherListLayer, prepareLayerCopy, selectedMediaIds, setDurationMode, setLayerMedia,
  speaksOverVideo
} from "../../src/dashboard/editor/media-selection";
import { resolveEditorScene, type EditorMedia } from "../../src/dashboard/editor/preview";
import { createEditorStore } from "../../src/dashboard/editor/store";
import { validateComposition } from "../../src/shared/compose";
import type { AlertDocument, CompositionLayer, ImageLayer, VideoLayer } from "../../src/shared/types";

const none = { type: "none", delay_ms: 0, duration_ms: 0 } as const;

function base(id: string, z: number) {
  return { id, name: id, x: 0, y: 0, w: 50, h: 50, z, opacity: 1, enter: none, exit: none, states: ["normal", "neutral"] as ("normal" | "neutral")[] };
}

function image(id: string, mediaId: number): ImageLayer {
  return { ...base(id, 0), type: "image", media_id: mediaId, fit: "cover" };
}

function video(id: string, mediaId: number, audio = true): VideoLayer {
  return { ...base(id, 1), type: "video", media_id: mediaId, audio, loop: false, fit: "cover" };
}

function makeDoc(...layers: CompositionLayer[]): AlertDocument {
  return {
    v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: { mode: "media", min_ms: 4_000, max_ms: 15_000 }, layers
  };
}

function item(id: number, kind: EditorMedia["kind"], durationMs: number | null = null): EditorMedia {
  return { id, kind, name: `m${String(id)}`, mime: kind === "video" ? "video/webm" : "image/png", bytes: 1, duration_ms: durationMs, url: `/m/${String(id)}` };
}

const library = [item(1, "image"), item(2, "image"), item(3, "video", 12_000), item(4, "video", 41_000), item(5, "audio", 3_000)];
const kinds = new Map(library.map((entry) => [entry.id, entry.kind]));

function valid(doc: AlertDocument): void {
  expect(validateComposition(doc, kinds)).toEqual({ valid: true, errors: [] });
}

function layerOf<T extends CompositionLayer>(doc: AlertDocument, id: string): T {
  return doc.layers.find((layer) => layer.id === id) as T;
}

describe("setLayerMedia", () => {
  it("clears the choice: media_id 0 and no list", () => {
    const doc = makeDoc(image("a", 1));
    setLayerMedia(doc, "a", [], library);
    expect(layerOf<ImageLayer>(doc, "a")).toMatchObject({ media_id: 0 });
    expect(layerOf<ImageLayer>(doc, "a").media_list).toBeUndefined();
    expect(selectedMediaIds(layerOf(doc, "a"))).toEqual([]);
  });

  it("stores exactly one medium as plain media_id and sets the type", () => {
    const doc = makeDoc(image("a", 1));
    setLayerMedia(doc, "a", [3], library);
    expect(layerOf<VideoLayer>(doc, "a")).toMatchObject({ type: "video", media_id: 3, audio: true, loop: false });
    expect(layerOf<VideoLayer>(doc, "a").media_list).toBeUndefined();
    valid(doc);
  });

  it("creates a list with exact duration, keeps ID, geometry, animation and fit", () => {
    const doc = makeDoc(image("a", 1));
    layerOf<ImageLayer>(doc, "a").enter = { type: "fade", delay_ms: 100, duration_ms: 300 };
    layerOf<ImageLayer>(doc, "a").fit = "contain";
    setLayerMedia(doc, "a", [1, 2], library);
    expect(layerOf<ImageLayer>(doc, "a")).toMatchObject({
      id: "a", type: "image", media_id: 1, media_list: { ids: [1, 2] }, fit: "contain", w: 50,
      enter: { type: "fade", delay_ms: 100, duration_ms: 300 }
    });
    expect(doc.duration).toEqual({ mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true });
    valid(doc);
  });

  it("keeps an existing exact duration and keeps exact when the list shrinks", () => {
    const doc = makeDoc(image("a", 1));
    doc.duration = { mode: "media", min_ms: 9_000, max_ms: 30_000, exact: true };
    setLayerMedia(doc, "a", [1, 2], library);
    expect(doc.duration).toEqual({ mode: "media", min_ms: 9_000, max_ms: 30_000, exact: true });
    setLayerMedia(doc, "a", [2], library);
    expect(layerOf<ImageLayer>(doc, "a")).toMatchObject({ media_id: 2 });
    expect(layerOf<ImageLayer>(doc, "a").media_list).toBeUndefined();
    expect(doc.duration.exact).toBe(true);
    valid(doc);
  });

  it("turns an image layer into an audible video layer, or a muted one next to an audible video", () => {
    const alone = makeDoc(image("a", 1));
    setLayerMedia(alone, "a", [1, 3], library);
    expect(layerOf<VideoLayer>(alone, "a")).toMatchObject({ type: "video", media_id: 3, audio: true, loop: false });
    valid(alone);

    const crowded = makeDoc(image("a", 1), video("b", 4, true));
    setLayerMedia(crowded, "a", [1, 3], library);
    expect(layerOf<VideoLayer>(crowded, "a").audio).toBe(false);
    expect(layerOf<VideoLayer>(crowded, "b").audio).toBe(true);
    valid(crowded);
  });

  it("returns to an image without audio and loop when the last video is unticked", () => {
    const doc = makeDoc(image("a", 1));
    setLayerMedia(doc, "a", [1, 3], library);
    setLayerMedia(doc, "a", [1, 2], library);
    const layer = layerOf<ImageLayer>(doc, "a");
    expect(layer).toMatchObject({ type: "image", media_id: 1, media_list: { ids: [1, 2] } });
    expect("audio" in layer).toBe(false);
    expect("loop" in layer).toBe(false);
    valid(doc);
  });

  it("keeps a missing entry until it is unticked, without letting it decide type or media_id", () => {
    const doc = makeDoc(image("a", 1));
    setLayerMedia(doc, "a", [99, 2, 1], library);
    expect(layerOf<ImageLayer>(doc, "a")).toMatchObject({ type: "image", media_id: 2, media_list: { ids: [99, 2, 1] } });
    setLayerMedia(doc, "a", [99, 1], library);
    expect(layerOf<ImageLayer>(doc, "a").media_list?.ids).toEqual([99, 1]);
    setLayerMedia(doc, "a", [1], library);
    expect(layerOf<ImageLayer>(doc, "a")).toMatchObject({ media_id: 1 });
    expect(layerOf<ImageLayer>(doc, "a").media_list).toBeUndefined();
    valid(doc);
  });

  it("drops audio entries and ignores duplicates", () => {
    const doc = makeDoc(image("a", 1));
    setLayerMedia(doc, "a", [1, 5, 1, 2], library);
    expect(layerOf<ImageLayer>(doc, "a").media_list?.ids).toEqual([1, 2]);
    valid(doc);
  });

  it("missing entries never decide the type: a muted looping video keeps its flags over the whole sequence", () => {
    const doc = makeDoc({ ...video("a", 3, false), loop: true });
    setLayerMedia(doc, "a", [3, 99], library);
    setLayerMedia(doc, "a", [99], library);
    expect(layerOf<VideoLayer>(doc, "a")).toMatchObject({ type: "video", audio: false, loop: true, media_id: 3 });
    setLayerMedia(doc, "a", [99, 4], library);
    setLayerMedia(doc, "a", [4, 99], library);
    setLayerMedia(doc, "a", [4], library);
    expect(layerOf<VideoLayer>(doc, "a")).toMatchObject({ type: "video", audio: false, loop: true, media_id: 4 });
  });

  it("never creates a second list, not even from a single missing entry", () => {
    const doc = makeDoc(image("a", 1), image("b", 2));
    setLayerMedia(doc, "a", [1, 2], library);
    const before = JSON.stringify(doc);
    setLayerMedia(doc, "b", [99], library);
    expect(JSON.stringify(doc)).toBe(before);
    expect(doc.layers.filter((layer) => (layer as ImageLayer).media_list).length).toBe(1);
  });

  it("allows only one medium on a layer when another layer already has a list", () => {
    const doc = makeDoc(image("a", 1), video("b", 3, false));
    setLayerMedia(doc, "a", [1, 2], library);
    expect(otherListLayer(doc, "b")?.id).toBe("a");
    expect(otherListLayer(doc, "a")).toBeNull();
    const before = JSON.stringify(doc);
    setLayerMedia(doc, "b", [3, 4], library);
    expect(JSON.stringify(doc)).toBe(before);
    setLayerMedia(doc, "b", [4], library);
    expect(layerOf<VideoLayer>(doc, "b").media_id).toBe(4);
    valid(doc);
  });

  it("ignores layers that are not image or video", () => {
    const doc = makeDoc(image("a", 1));
    const before = JSON.stringify(doc);
    setLayerMedia(doc, "missing", [1, 2], library);
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe("hasAudibleVideo", () => {
  it("honours the excluded layer", () => {
    const doc = makeDoc(video("a", 3, true), video("b", 4, false));
    expect(hasAudibleVideo(doc)).toBe(true);
    expect(hasAudibleVideo(doc, "a")).toBe(false);
  });
});

describe("setDurationMode", () => {
  it("round-trips fixed and back to media with valid exact values", () => {
    const doc = makeDoc(image("a", 1));
    setLayerMedia(doc, "a", [1, 2], library);
    setDurationMode(doc, "fixed");
    expect(doc.duration).toEqual({ mode: "fixed", min_ms: 6_000, max_ms: 6_000, exact: true });
    valid(doc);
    setDurationMode(doc, "media");
    expect(doc.duration).toEqual({ mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true });
    valid(doc);
  });

  it("clamps min_ms into 1000 to 30000 when returning to media", () => {
    const doc = makeDoc(image("a", 1));
    doc.duration = { mode: "fixed", min_ms: 500, max_ms: 500, exact: true };
    setDurationMode(doc, "media");
    expect(doc.duration).toMatchObject({ min_ms: 1_000, max_ms: 30_000 });
    doc.duration = { mode: "fixed", min_ms: 45_000, max_ms: 45_000, exact: true };
    setDurationMode(doc, "media");
    expect(doc.duration).toMatchObject({ min_ms: 30_000, max_ms: 30_000 });
    valid(doc);
  });

  it("keeps the layer timing from image to video and back", () => {
    for (const timing of [{ start: "after_voice" as const }, { end: "with_voice" as const }]) {
      const doc = makeDoc({ ...image("a", 1), ...timing });
      setLayerMedia(doc, "a", [3], library);
      expect(layerOf<VideoLayer>(doc, "a")).toMatchObject({ type: "video", ...timing });
      setLayerMedia(doc, "a", [1], library);
      expect(layerOf<ImageLayer>(doc, "a")).toMatchObject({ type: "image", ...timing });
      valid(doc);
    }
  });

  it("only changes the mode without exact", () => {
    const doc = makeDoc(image("a", 1));
    setDurationMode(doc, "fixed");
    expect(doc.duration).toEqual({ mode: "fixed", min_ms: 4_000, max_ms: 15_000 });
  });
});

describe("prepareLayerCopy", () => {
  it("mutes an audible video and drops the list", () => {
    const doc = makeDoc(video("a", 3, true));
    setLayerMedia(doc, "a", [3, 4], library);
    const copy = prepareLayerCopy(layerOf(doc, "a")) as VideoLayer;
    expect(copy.audio).toBe(false);
    expect(copy.media_list).toBeUndefined();
    expect(copy.media_id).toBe(3);
    expect(layerOf<VideoLayer>(doc, "a")).toMatchObject({ audio: true, media_list: { ids: [3, 4] } });
    const withCopy = { ...doc, layers: [...doc.layers, { ...copy, id: "b" }] };
    valid(withCopy);
  });

  it("keeps the layer timing", () => {
    expect(prepareLayerCopy({ ...video("a", 3), start: "after_voice" })).toMatchObject({ start: "after_voice" });
    expect(prepareLayerCopy({ ...image("a", 1), end: "with_voice" })).toMatchObject({ end: "with_voice" });
  });

  it("drops the list of an image layer", () => {
    const doc = makeDoc(image("a", 1));
    setLayerMedia(doc, "a", [1, 2], library);
    const copy = prepareLayerCopy(layerOf(doc, "a")) as ImageLayer;
    expect(copy.media_list).toBeUndefined();
    expect(copy.media_id).toBe(1);
  });
});

describe("editor store with media selection", () => {
  it("a second tick creates the list and exact duration, one undo restores everything", () => {
    const store = createEditorStore({ doc: makeDoc(video("a", 3, true)) });
    const before = JSON.stringify(store.getSnapshot().doc);
    store.actions.mutate((doc) => { setLayerMedia(doc, "a", [3, 1], library); });
    const after = store.getSnapshot().doc!;
    expect(layerOf<VideoLayer>(after, "a").media_list).toEqual({ ids: [3, 1] });
    expect(after.duration).toEqual({ mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true });
    valid(after);
    expect(store.actions.undo()).toBe(true);
    expect(JSON.stringify(store.getSnapshot().doc)).toBe(before);
    expect(store.getSnapshot().canUndo).toBe(false);
    expect(store.getSnapshot().dirty).toBe(false);
  });

  it("a type change from a tick is also one undo step", () => {
    const store = createEditorStore({ doc: makeDoc(image("a", 1)) });
    const before = JSON.stringify(store.getSnapshot().doc);
    store.actions.mutate((doc) => { setLayerMedia(doc, "a", [3], library); });
    expect(layerOf<VideoLayer>(store.getSnapshot().doc!, "a").type).toBe("video");
    store.actions.undo();
    expect(JSON.stringify(store.getSnapshot().doc)).toBe(before);
  });

  it("the preview choice dies with its layer, also a new layer with the same ID, and is gone after undo", () => {
    const store = createEditorStore({ doc: makeDoc(image("a", 1)) });
    store.actions.setPreview({ media: { layerId: "a", mediaId: 2 } });
    store.actions.mutate((doc) => { doc.layers = []; });
    expect(store.getSnapshot().preview.media).toBeNull();
    store.actions.mutate((doc) => { doc.layers.push(image("a", 1)); });
    expect(store.getSnapshot().preview.media).toBeNull();
    store.actions.setPreview({ media: { layerId: "a", mediaId: 2 } });
    store.actions.mutate((doc) => { doc.layers = []; });
    store.actions.undo();
    expect(store.getSnapshot().doc?.layers.map((layer) => layer.id)).toEqual(["a"]);
    expect(store.getSnapshot().preview.media).toBeNull();
    const scene = resolveEditorScene(store.getSnapshot().doc!, library, { w: 1920, h: 1080 }, "channel.raid", "normal",
      undefined, store.getSnapshot().preview.media);
    expect(scene.layers.find((layer) => layer.id === "a")?.media).toMatchObject({ url: "/m/1" });
  });

  it("the preview choice does not mark the alert as changed and clears on alert switch", () => {
    const doc = makeDoc(image("a", 1));
    setLayerMedia(doc, "a", [1, 2], library);
    const store = createEditorStore({ doc });
    store.actions.setPreview({ media: { layerId: "a", mediaId: 2 } });
    expect(store.getSnapshot().dirty).toBe(false);
    expect(store.getSnapshot().canUndo).toBe(false);
    store.actions.setDocument(doc, "Anderer", { id: 2, recordId: "x", revision: 1 });
    expect(store.getSnapshot().preview.media).toBeNull();
  });
});

describe("resolveEditorScene with a preview choice", () => {
  const size = { w: 1920, h: 1080 };

  function listDoc(): AlertDocument {
    const doc = makeDoc(image("a", 1));
    setLayerMedia(doc, "a", [1, 3], library);
    return doc;
  }

  function shown(scene: ReturnType<typeof resolveEditorScene>): { kind?: string; url?: string } | null | undefined {
    return scene.layers.find((layer) => layer.id === "a")?.media;
  }

  it("shows the previewed entry and sizes the length to it", () => {
    const doc = listDoc();
    const video = resolveEditorScene(doc, library, size, "channel.raid", "normal", undefined, { layerId: "a", mediaId: 3 });
    expect(shown(video)).toMatchObject({ kind: "video", url: "/m/3" });
    expect(video.visual_ms).toBe(12_000);
    const still = resolveEditorScene(doc, library, size, "channel.raid", "normal", undefined, { layerId: "a", mediaId: 2 });
    expect(shown(still)).toMatchObject({ kind: "image", url: "/m/2" });
    expect(still.visual_ms).toBe(6_000);
  });

  it("shows the default entry without a choice, and for a choice on a missing layer or medium", () => {
    const doc = listDoc();
    const expectDefault = (scene: ReturnType<typeof resolveEditorScene>): void => {
      expect(shown(scene)).toMatchObject({ kind: "video", url: "/m/3" });
      expect(scene.visual_ms).toBe(12_000);
    };
    expectDefault(resolveEditorScene(doc, library, size, "channel.raid", "normal"));
    expectDefault(resolveEditorScene(doc, library, size, "channel.raid", "normal", undefined, { layerId: "gone", mediaId: 1 }));
    expectDefault(resolveEditorScene(doc, library, size, "channel.raid", "normal", undefined, { layerId: "a", mediaId: 99 }));
    expectDefault(resolveEditorScene(doc, library, size, "channel.raid", "normal", undefined, { layerId: "a", mediaId: 5 }));
  });

  it("keeps the length of a neutral state independent of an invisible list layer", () => {
    const doc = listDoc();
    layerOf<VideoLayer>(doc, "a").states = ["normal"];
    const scene = resolveEditorScene(doc, library, size, "channel.raid", "neutral");
    expect(scene.visual_ms).toBe(6_000);
  });

  it("follows the previewed medium on a layer without a list, as the length helper would not", () => {
    const doc = makeDoc(image("a", 1));
    doc.duration = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
    const still = resolveEditorScene(doc, library, size, "channel.raid", "normal");
    expect(still.visual_ms).toBe(6_000);
    const previewed = resolveEditorScene(doc, library, size, "channel.raid", "normal", undefined, { layerId: "a", mediaId: 4 });
    expect(shown(previewed)).toMatchObject({ kind: "video", url: "/m/4" });
    expect(previewed.visual_ms).toBe(30_000);
    const shorter = resolveEditorScene(doc, library, size, "channel.raid", "normal", undefined, { layerId: "a", mediaId: 3 });
    expect(shorter.visual_ms).toBe(12_000);
  });

  it("applies the choice to a layer without a list on top of the list's default entry; the list sets the length", () => {
    const doc = listDoc();
    doc.layers.push({ ...image("c", 1), z: 5 });
    const scene = resolveEditorScene(doc, library, size, "channel.raid", "normal", undefined, { layerId: "c", mediaId: 4 });
    expect(scene.visual_ms).toBe(12_000);
    expect(scene.layers.find((layer) => layer.id === "c")?.media).toMatchObject({ kind: "video", url: "/m/4" });
    expect(shown(scene)).toMatchObject({ url: "/m/3" });
  });

  it("caps the sound at the visible end for exact durations", () => {
    const doc = listDoc();
    doc.sound_media_id = 5;
    const scene = resolveEditorScene(doc, library, size, "channel.raid", "normal", undefined, { layerId: "a", mediaId: 3 });
    expect(scene.sound).toMatchObject({ url: "/m/5", ms: 12_000 });
  });
});

describe("speaksOverVideo", () => {
  it("counts an audible video only while it starts at once", () => {
    expect(speaksOverVideo(makeDoc(video("a", 3)))).toBe(true);
    expect(speaksOverVideo(makeDoc({ ...video("a", 3), end: "with_voice" }))).toBe(true);
    expect(speaksOverVideo(makeDoc({ ...video("a", 3), start: "after_voice" }))).toBe(false);
    expect(speaksOverVideo(makeDoc(video("a", 3, false), image("b", 2)))).toBe(false);
    // The rule "only one audible video" keeps counting late videos.
    expect(hasAudibleVideo(makeDoc({ ...video("a", 3), start: "after_voice" }))).toBe(true);
  });
});
