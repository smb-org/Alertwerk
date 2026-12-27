import { act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlertEditor } from "../../src/dashboard/editor/AlertEditor";
import { CanvasStage } from "../../src/dashboard/editor/CanvasStage";
import type { EditorMedia } from "../../src/dashboard/editor/preview";
import { createEditorStore } from "../../src/dashboard/editor/store";
import type { AlertDocument } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

const animatedDoc: AlertDocument = {
  v: 2,
  volume: 0.8,
  sound_media_id: null,
  ai: { enabled: false, prompt: "" },
  tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
  duration: { mode: "fixed", min_ms: 1_000, max_ms: 1_000 },
  layers: [{
    id: "motion", name: "Motion", type: "text", x: 10, y: 10, w: 40, h: 20, z: 0, opacity: 1,
    states: ["normal", "neutral"], enter: { type: "slide", from: "left", delay_ms: 100, duration_ms: 200 },
    exit: { type: "fade", delay_ms: 50, duration_ms: 100 }, text: "Hello", role: "main",
    font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null,
    shadow: null, align: "left", valign: "middle", max_lines: 2, bg: null
  }]
};

describe("CanvasStage preview animation", () => {
  it("previews delayed entry and exit animations while time moves", () => {
    const store = createEditorStore({ doc: animatedDoc });
    renderDashboard(<CanvasStage store={store} media={[]} savedSceneSize={{ w: 1920, h: 1080 }} />);
    const layer = (): HTMLElement => document.querySelector<HTMLElement>('[data-layer-id="motion"]')!;

    act(() => store.actions.setPreview({ playing: true }));
    act(() => store.actions.setPreviewTime(0));
    expect(layer().style.transform).toContain("translateX(");
    act(() => store.actions.setPreviewTime(500));
    expect(layer().style.transform).toBe("none");
    act(() => store.actions.setPreviewTime(5_000));
    expect(layer().style.opacity).toBe("0");
  });

  it("scales speaking ring border and glow to the displayed canvas", () => {
    const previousClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    const previousClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    const previousOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get(this: HTMLElement) {
      if (this.matches(".canvas-stage-area")) return 960;
      return previousClientWidth?.get?.call(this) ?? previousClientWidth?.value ?? 0;
    } });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get(this: HTMLElement) {
      if (this.matches(".canvas-stage-area")) return 540;
      return previousClientHeight?.get?.call(this) ?? previousClientHeight?.value ?? 0;
    } });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) {
      if (this.matches("[data-canvas-stage]")) return Number.parseFloat(this.style.height) || 0;
      return previousOffsetHeight?.get?.call(this) ?? previousOffsetHeight?.value ?? 0;
    } });

    try {
      const doc: AlertDocument = { ...animatedDoc, tts: { ...animatedDoc.tts, enabled: true }, layers: [{
        id: "speaker", name: "Sprechanzeige", type: "speaking", style: "ring", color: "#e9a23b",
        x: 38, y: 28, w: 24, h: 40, z: 7, opacity: 1, states: ["normal"],
        enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 }
      }] };
      const store = createEditorStore({ doc });
      renderDashboard(<div className="canvas-stage-area" style={{ padding: 0 }}>
        <CanvasStage store={store} media={[]} savedSceneSize={{ w: 1920, h: 1080 }} />
      </div>);

      const speaking = document.querySelector<HTMLElement>('[data-layer-id="speaker"]')!;
      expect(speaking.style.border).toMatch(/^2\.5px\s/u);
      expect(speaking.style.boxShadow).toBe("0 0 9px currentColor");
    } finally {
      if (previousClientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", previousClientWidth);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
      if (previousClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", previousClientHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
      if (previousOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", previousOffsetHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
    }
  });
});

describe("CanvasStage with a trimmed video", () => {
  type MediaState = { readyState: number; seeking: boolean; duration: number };
  const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

  function videoDoc(loop = false, duration: AlertDocument["duration"] = { mode: "fixed", min_ms: 20_000, max_ms: 20_000 }): AlertDocument {
    return { ...animatedDoc, duration, layers: [{
      id: "clip", name: "Clip", type: "video", x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1, states: ["normal", "neutral"],
      enter: none, exit: none, media_id: 7, audio: false, loop, fit: "contain"
    }] };
  }

  function clip(trim: { start: number | null; end: number | null }, durationMs: number | null = 12_000): EditorMedia {
    return { id: 7, kind: "video", name: "Clip", mime: "video/webm", bytes: 1, duration_ms: durationMs, url: "/m/clip.webm",
      trim_start_ms: trim.start, trim_end_ms: trim.end };
  }

  /** happy-dom has no media pipeline: the test sets what the browser would report. */
  function stubMedia(video: HTMLVideoElement, initial: Partial<MediaState> = {}): MediaState {
    const state: MediaState = { readyState: 4, seeking: false, duration: Number.NaN, ...initial };
    for (const key of ["readyState", "seeking", "duration"] as const) {
      Object.defineProperty(video, key, { configurable: true, get: () => state[key] });
    }
    return state;
  }

  function stage(doc: AlertDocument, media: EditorMedia[]) {
    const store = createEditorStore({ doc });
    const view = renderDashboard(<CanvasStage store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} />);
    const video = (): HTMLVideoElement => document.querySelector<HTMLVideoElement>("[data-canvas] video")!;
    const at = (ms: number): number => { act(() => store.actions.setPreviewTime(ms)); return video().currentTime; };
    return { store, view, video, at };
  }

  it("scrubs a trimmed video inside its clip", () => {
    const once = stage(videoDoc(), [clip({ start: 2_000, end: 8_000 })]);
    stubMedia(once.video(), { duration: 12 });
    expect(once.at(3_000)).toBe(5);
    expect(once.at(9_000)).toBe(8);
    once.view.unmount();

    const looping = stage(videoDoc(true), [clip({ start: 2_000, end: 8_000 })]);
    stubMedia(looping.video(), { duration: 12 });
    expect(looping.at(9_000)).toBe(5);
    looping.view.unmount();

    const plain = stage(videoDoc(), [clip({ start: null, end: null })]);
    stubMedia(plain.video(), { duration: 12 });
    expect(plain.at(3_000)).toBe(3);
  });

  it("repeats an open-ended clip like the overlay", () => {
    // Offenes Ende bei bekannter Länge, und ein gespeichertes Ende hinter dem echten Dateiende (gekappte Länge).
    for (const media of [clip({ start: 2_000, end: null }, 10_000), clip({ start: 2_000, end: 20_000 }, 60_000)]) {
      const looping = stage(videoDoc(true), [media]);
      stubMedia(looping.video(), { duration: 10 });
      expect(looping.at(9_000)).toBe(3);
      looping.view.unmount();

      const once = stage(videoDoc(), [media]);
      stubMedia(once.video(), { duration: 10 });
      expect(once.at(9_000)).toBe(10);
      once.view.unmount();
    }
  });

  it("moves the video to the playhead when its trim changes", () => {
    const store = createEditorStore({ doc: videoDoc() });
    const element = (media: EditorMedia[]) => <CanvasStage store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} />;
    const view = renderDashboard(element([clip({ start: 2_000, end: 8_000 })]));
    const video = document.querySelector<HTMLVideoElement>("[data-canvas] video")!;
    stubMedia(video, { duration: 12 });
    expect(video.currentTime).toBe(2);

    // Trim removed at the playhead 0: the freed beginning is shown again, as on a fresh preview.
    view.rerender(element([clip({ start: null, end: null })]));
    expect(document.querySelector("[data-canvas] video")).toBe(video);
    expect(video.currentTime).toBeCloseTo(0.05, 5);

    // Paused at 3 s: a new start or a removed trim follows the playhead.
    act(() => store.actions.setPreviewTime(3_000));
    view.rerender(element([clip({ start: 2_000, end: 8_000 })]));
    expect(video.currentTime).toBe(5);
    view.rerender(element([clip({ start: 1_000, end: 8_000 })]));
    expect(video.currentTime).toBe(4);
    view.rerender(element([clip({ start: null, end: null })]));
    expect(video.currentTime).toBe(3);

    // Playing: a changed start moves the running video as well.
    act(() => store.actions.setPreview({ playing: true }));
    view.rerender(element([clip({ start: 2_500, end: 8_000 })]));
    expect(video.currentTime).toBe(5.5);
    // Redrawing without a changed trim leaves the position alone.
    video.currentTime = 6;
    view.rerender(element([{ ...clip({ start: 2_500, end: 8_000 }) }]));
    expect(video.currentTime).toBe(6);
  });

  it("shows the first frame of the clip", () => {
    const trimmed = stage(videoDoc(), [clip({ start: 2_000, end: 8_000 })]);
    const video = trimmed.video();
    stubMedia(video, { readyState: 1, duration: 12 });
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(video.currentTime).toBeCloseTo(2.05, 5);
    trimmed.view.unmount();

    const plain = stage(videoDoc(), [clip({ start: null, end: null })]);
    stubMedia(plain.video(), { readyState: 1, duration: 12 });
    plain.video().dispatchEvent(new Event("loadedmetadata"));
    expect(plain.video().currentTime).toBeCloseTo(0.05, 5);
  });
});

describe("AlertEditor preview with a trimmed video", () => {
  const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
  const doc: AlertDocument = { ...animatedDoc, sound_media_id: 9, duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 }, layers: [{
    id: "clip", name: "Clip", type: "video", x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1, states: ["normal", "neutral"],
    enter: none, exit: none, media_id: 7, audio: false, loop: false, fit: "contain"
  }] };
  const sound: EditorMedia = { id: 9, kind: "audio", name: "Ton", mime: "audio/wav", bytes: 1, duration_ms: 3_000, url: "/m/ton.wav" };

  function editor(media: EditorMedia[], alertDoc: AlertDocument = doc) {
    const store = createEditorStore({ doc: alertDoc });
    store.actions.setPreview({ sound: true });
    const element = (next: EditorMedia[]) => <AlertEditor store={store} media={next} voices={[]} onClose={() => undefined}
      onOpenScene={() => undefined}
      onPreviewTypeChange={() => undefined} onReloadAlert={() => undefined} onReloadConfig={() => undefined}
      alertReloading={false} configReloading={false} testSending={false} onSendTest={() => undefined}
      savedSceneSize={{ w: 1920, h: 1080 }} sceneSizeDraft={false} backgroundPending={false} onBackgroundChange={() => undefined} />;
    const view = renderDashboard(element(media));
    const video = document.querySelector<HTMLVideoElement>("[data-canvas] video")!;
    return { store, view, video, rerender: (next: EditorMedia[]) => view.rerender(element(next)) };
  }

  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("holds clock and sound until the video reached its start", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const played: string[] = [];
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
      played.push(this.tagName.toLowerCase());
      return Promise.resolve();
    });
    const trimmed: EditorMedia = { id: 7, kind: "video", name: "Clip", mime: "video/webm", bytes: 1, duration_ms: 12_000,
      url: "/m/clip.webm", trim_start_ms: 2_000, trim_end_ms: 8_000 };
    const { store, view, video } = editor([trimmed, sound]);
    const state = { readyState: 1, seeking: true };
    for (const key of ["readyState", "seeking"] as const) Object.defineProperty(video, key, { configurable: true, get: () => state[key] });
    const playhead = (): string | null => document.querySelector("[data-timeline-playhead]")!.getAttribute("aria-valuenow");

    act(() => { document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click(); });
    act(() => { for (const frame of frames.splice(0)) frame(0); });
    act(() => { for (const frame of frames.splice(0)) frame(1_000); });
    // Uhr und Ton stehen, solange das Video nicht an seinem Start steht.
    expect(playhead()).toBe("0");
    expect(played).toEqual([]);
    expect(store.getTimeSnapshot()).toBe(0);

    state.readyState = 4;
    state.seeking = false;
    video.currentTime = 2;
    act(() => { video.dispatchEvent(new Event("seeked")); });
    expect(played).toEqual(expect.arrayContaining(["video", "audio"]));
    act(() => { for (const frame of frames.splice(0)) frame(0); });
    act(() => { for (const frame of frames.splice(0)) frame(500); });
    expect(store.getTimeSnapshot()).toBe(500);
    view.unmount();

    // Steht das Video nach der Wartezeit noch nicht, laufen Uhr und Ton trotzdem.
    played.length = 0;
    frames.length = 0;
    const late = editor([trimmed, sound]);
    Object.defineProperty(late.video, "seeking", { configurable: true, get: () => true });
    act(() => { document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click(); });
    act(() => { vi.advanceTimersByTime(1_900); });
    expect(played).toEqual([]);
    act(() => { vi.advanceTimersByTime(200); });
    expect(played).toEqual(expect.arrayContaining(["video", "audio"]));
    act(() => { for (const frame of frames.splice(0)) frame(0); });
    act(() => { for (const frame of frames.splice(0)) frame(300); });
    expect(late.store.getTimeSnapshot()).toBe(300);
  });

  it("waits for the start again on every repetition", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const played: string[] = [];
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
      played.push(this.tagName.toLowerCase());
      return Promise.resolve();
    });
    const trimmed: EditorMedia = { id: 7, kind: "video", name: "Clip", mime: "video/webm", bytes: 1, duration_ms: 12_000,
      url: "/m/clip.webm", trim_start_ms: 2_000, trim_end_ms: 8_000 };
    const { store, video } = editor([trimmed, sound]);
    const state = { readyState: 4, seeking: false };
    for (const key of ["readyState", "seeking"] as const) Object.defineProperty(video, key, { configurable: true, get: () => state[key] });
    act(() => store.actions.setPreview({ loop: true }));
    act(() => { document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click(); });
    // Steht das Video schon am Start, beginnt die Vorschau sofort.
    expect(store.getSnapshot().preview.waiting).toBe(false);
    expect(played).toEqual(expect.arrayContaining(["video", "audio"]));

    played.length = 0;
    video.currentTime = 6;
    state.seeking = true;
    act(() => { vi.advanceTimersByTime(4_000); });
    // Die Wiederholung springt an den Start des Ausschnitts und wartet wieder.
    expect(video.currentTime).toBe(2);
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: true });
    expect(store.getTimeSnapshot()).toBe(0);
    expect(played).toEqual([]);
    state.seeking = false;
    act(() => { video.dispatchEvent(new Event("seeked")); });
    expect(store.getSnapshot().preview.waiting).toBe(false);
    expect(played).toEqual(expect.arrayContaining(["video", "audio"]));
  });

  it("holds the last frame when the playhead already lies behind the clip", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const played: string[] = [];
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
      played.push(this.tagName.toLowerCase());
      return Promise.resolve();
    });
    // The file ends at 3 s, one second behind the start of the clip; the timeline runs 4 s.
    const trimmed: EditorMedia = { id: 7, kind: "video", name: "Clip", mime: "video/webm", bytes: 1, duration_ms: 3_000,
      url: "/m/clip.webm", trim_start_ms: 2_000, trim_end_ms: null };
    const { store, video } = editor([trimmed, sound]);
    const state = { readyState: 4, seeking: false, duration: 3 };
    for (const key of ["readyState", "seeking", "duration"] as const) {
      Object.defineProperty(video, key, { configurable: true, get: () => state[key] });
    }
    // Stopped after the file had ended, resumed: `play()` on an ended video would start again at 0.
    act(() => store.actions.setPreviewTime(2_500));
    act(() => { document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click(); });
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
    expect(video.currentTime).toBe(3);
    expect(played).toEqual(["audio"]);

    // Inside the clip it plays as before.
    act(() => { document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click(); });
    played.length = 0;
    act(() => store.actions.setPreviewTime(500));
    act(() => { document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click(); });
    expect(played).toEqual(expect.arrayContaining(["video", "audio"]));
  });

  it("moves the video to the restarted playhead when a trim shortens the running preview", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    // The length follows the clip: 2 to 8 s gives 6 s, 2 to 5 s gives 3 s.
    const lengthDoc: AlertDocument = { ...doc, duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true } };
    const clip = (end: number): EditorMedia => ({ id: 7, kind: "video", name: "Clip", mime: "video/webm", bytes: 1,
      duration_ms: 12_000, url: "/m/clip.webm", trim_start_ms: 2_000, trim_end_ms: end });
    const { store, video, rerender } = editor([clip(8_000), sound], lengthDoc);
    const state = { readyState: 4, seeking: false, duration: 12 };
    for (const key of ["readyState", "seeking", "duration"] as const) {
      Object.defineProperty(video, key, { configurable: true, get: () => state[key] });
    }
    act(() => store.actions.setPreviewTime(5_500));
    video.currentTime = 7.5;
    act(() => { document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click(); });
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });

    // The saved trim ends the scene before the playhead: the preview starts again at 0, the video with it.
    rerender([clip(5_000), sound]);
    expect(store.getTimeSnapshot()).toBe(0);
    expect(video.currentTime).toBe(2);
    expect(store.getSnapshot().preview.playing).toBe(true);
  });

  it("names an empty clip", async () => {
    const trimmed: EditorMedia = { id: 7, kind: "video", name: "Clip", mime: "video/webm", bytes: 1, duration_ms: null,
      url: "/m/clip.webm", trim_start_ms: 5_000, trim_end_ms: 9_000 };
    const { video } = editor([trimmed, sound]);
    expect(document.querySelector("[data-editor-clip-hint]")).toBeNull();
    Object.defineProperty(video, "duration", { configurable: true, get: () => 3 });
    Object.defineProperty(video, "readyState", { configurable: true, get: () => 1 });
    act(() => { video.dispatchEvent(new Event("loadedmetadata")); });
    await waitFor(() => expect(document.querySelector("[data-editor-clip-hint]")?.textContent)
      .toBe("Der Ausschnitt liegt hinter dem Ende des Videos."));
  });
});

describe("CanvasStage with the example voice", () => {
  const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
  const text = animatedDoc.layers[0]!;
  const speaker = { id: "speaker", name: "Sprechanzeige", type: "speaking" as const, style: "bars" as const, color: "#e9a23b",
    x: 0, y: 0, w: 10, h: 10, z: 5, opacity: 1, states: ["normal" as const], enter: none, exit: none };
  const clip = { id: "clip", name: "Clip", type: "video" as const, x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 0.5,
    states: ["normal" as const], enter: none, exit: { type: "fade" as const, delay_ms: 0, duration_ms: 4_000 }, media_id: 7, audio: false,
    loop: false, fit: "contain" as const, start: "after_voice" as const };
  // Stimme 0 bis 5 s, danach ein 1-s-Video mit 4 s Ausblendung: zusammen 6 s.
  const voiceDoc: AlertDocument = { ...animatedDoc, tts: { ...animatedDoc.tts, enabled: true },
    duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true },
    layers: [{ ...text, enter: { type: "fade", delay_ms: 0, duration_ms: 200 }, exit: none, end: "with_voice" } as AlertDocument["layers"][number], speaker, clip] };
  const media: EditorMedia[] = [{ id: 7, kind: "video", name: "Clip", mime: "video/webm", bytes: 1, duration_ms: 1_000, url: "/m/clip.webm" }];

  function stage(doc: AlertDocument = voiceDoc) {
    const store = createEditorStore({ doc });
    renderDashboard(<CanvasStage store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} />);
    const layer = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-canvas] [data-layer-id="${id}"]`)!;
    const shown = (): string[] => ["motion", "speaker", "clip"].filter((id) => layer(id).style.visibility !== "hidden");
    const at = (ms: number) => act(() => store.actions.setPreviewTime(ms));
    return { store, layer, shown, at };
  }

  it("shows every layer in full while the playhead rests at 0", () => {
    const { store, layer, shown, at } = stage();
    expect(shown()).toEqual(["motion", "speaker", "clip"]);
    at(3_000);
    expect(shown()).toEqual(["motion", "speaker"]);
    at(0);
    expect(shown()).toEqual(["motion", "speaker", "clip"]);
    expect(layer("motion").style.opacity).toBe("1");
    // Beim Abspielen beginnt der Durchlauf mit dem Anfangszustand.
    act(() => store.actions.setPreview({ playing: true }));
    expect(shown()).toEqual(["motion", "speaker"]);
    expect(layer("motion").style.opacity).toBe("0");
  });

  it("shows the speaking layer only during the voice", () => {
    const { shown, at } = stage();
    at(4_990); expect(shown()).toContain("speaker");
    at(5_000); expect(shown()).toEqual(["clip"]);
  });

  it("starts the exit of a short late video at the transition", () => {
    const { layer, at } = stage();
    at(5_000); expect(layer("clip").style.opacity).toBe("0.5");
    at(5_500); expect(Number(layer("clip").style.opacity)).toBeCloseTo(0.5 * (1 - 500 / 4_000), 5);
  });

  it("keeps the outline and handles of a selected layer that is not visible", () => {
    const { store, layer, at } = stage();
    act(() => store.actions.setSelectedLayer("clip"));
    expect(layer("clip").classList.contains("is-ghost")).toBe(false);
    at(2_000);
    expect(layer("clip").style.visibility).toBe("hidden");
    expect(layer("clip").classList.contains("is-ghost")).toBe(true);
    const frame = document.querySelector<HTMLElement>('[data-selection-for="clip"]')!;
    expect(frame.style.opacity).toBe("1");
    expect(["left", "top", "width", "height"].map((side) => frame.style.getPropertyValue(side)))
      .toEqual(["left", "top", "width", "height"].map((side) => layer("clip").style.getPropertyValue(side)));
    expect(frame.querySelectorAll("[data-resize]")).toHaveLength(8);
    act(() => store.actions.setSelectedLayer("motion"));
    expect(layer("clip").classList.contains("is-ghost")).toBe(false);
    expect(layer("motion").classList.contains("is-ghost")).toBe(false);
  });

  it("keeps the outline of a selected layer that has faded out, but not while playing", () => {
    const { store, layer, at } = stage();
    act(() => store.actions.setSelectedLayer("motion"));
    act(() => store.actions.mutate((doc) => { doc.layers[0]!.enter = { type: "fade", delay_ms: 1_000, duration_ms: 200 }; }));
    at(500);
    expect(layer("motion").classList.contains("is-ghost")).toBe(true);
    act(() => store.actions.setPreview({ playing: true }));
    expect(layer("motion").classList.contains("is-ghost")).toBe(false);
    expect(layer("motion").style.opacity).toBe("0");
  });

  it("drops an entrance that still waits when the voice ends", () => {
    const waiting = structuredClone(voiceDoc);
    waiting.layers[0]!.enter = { type: "fade", delay_ms: 5_000, duration_ms: 0 };
    waiting.layers[0]!.exit = { type: "fade", delay_ms: 0, duration_ms: 500 };
    const { store, shown, layer, at } = stage(waiting);
    act(() => store.actions.setSelectedLayer("speaker"));
    at(4_900); expect(layer("motion").style.opacity).toBe("0");
    at(5_100); expect(shown()).not.toContain("motion");
  });

  it("follows the preview event", () => {
    const { store, shown, at } = stage({ ...voiceDoc, tts: { ...voiceDoc.tts, text: "{message}", read_user_text: true } });
    act(() => store.actions.setPreview({ type: "channel.subscription.message" }));
    at(500); expect(shown()).toEqual(["motion", "speaker"]);
    act(() => store.actions.setPreview({ type: "channel.raid" }));
    expect(shown()).toEqual(["motion", "clip"]);
  });

  describe("with parts of speech", () => {
    const orderDoc = (announcement: "before" | "with" | "after", message: "before" | "with" | "after"): AlertDocument => ({ ...voiceDoc,
      tts: { ...voiceDoc.tts, read_user_text: true, order: { announcement, message } },
      duration: { mode: "fixed", min_ms: 6_000, max_ms: 6_000 },
      layers: [{ ...text, enter: none, exit: none }, speaker, { ...clip, exit: none, start: undefined, opacity: 1 }] as AlertDocument["layers"] });

    it("shows the speaking layer during every part and not in between", () => {
      const { store, shown, at } = stage(orderDoc("with", "after"));
      act(() => store.actions.setPreview({ type: "channel.subscription.message" }));
      // Ansage 0 bis 2 s, Video 0 bis 1 s, Nachricht 2 bis 5 s; mit „vor“ davor liegt das Video dazwischen.
      at(1_900); expect(shown()).toContain("speaker");
      at(4_900); expect(shown()).toContain("speaker");
      at(5_000); expect(shown()).toEqual(["motion", "clip"]);
      act(() => store.actions.mutate((doc) => { doc.tts.order = { announcement: "before", message: "after" }; }));
      at(1_900); expect(shown()).toEqual(["motion", "speaker"]);
      at(2_500); expect(shown()).toEqual(["motion", "clip"]);
      at(3_100); expect(shown()).toEqual(["motion", "speaker", "clip"]);
      at(6_000); expect(shown()).toEqual(["motion", "clip"]);
      at(0); expect(shown()).toEqual(["motion", "speaker", "clip"]);
    });

    it("drives the effects by the real window of a layer", () => {
      const panel = { ...speaker, id: "glow", type: "shape" as const, shape: "rounded" as const, radius_pct: 8, fill: { color: "#17181b" },
        border: null, glow: null, w: 40, h: 30, start: "after_voice" as const,
        fx: { type: "aurora" as const, color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 6_000, direction: "forward" as const } };
      vi.stubGlobal("CSS", { supports: () => true });
      try {
        const doc = orderDoc("with", "after");
        doc.layers.push(panel as unknown as AlertDocument["layers"][number]);
        const { store, layer, at } = stage(doc);
        act(() => store.actions.setPreview({ type: "channel.subscription.message" }));
        const phase = () => Number(layer("glow").querySelector<HTMLElement>("[data-fx-sheet]")?.dataset.fxPhase);
        // Einsatz bei 5 s: Der Effekt beginnt dort, nicht am Start der Szene.
        at(5_000); expect(phase()).toBe(0);
        at(6_500); expect(phase()).toBeCloseTo(0.25, 4);
      } finally { vi.unstubAllGlobals(); }
    });
  });
});
