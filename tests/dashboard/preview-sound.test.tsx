import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertEditor } from "../../src/dashboard/editor/AlertEditor";
import type { EditorMedia } from "../../src/dashboard/editor/preview";
import { createEditorStore } from "../../src/dashboard/editor/store";
import type { AlertDocument, CompositionLayer, LayerAnimation } from "../../src/shared/types";
import { sceneAlert } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

const none: LayerAnimation = { type: "none", delay_ms: 0, duration_ms: 0 };
const video = (id: string, media_id: number, patch: Partial<CompositionLayer> = {}): CompositionLayer => ({ id, name: id,
  type: "video", x: 0, y: 0, w: 50, h: 50, z: 0, opacity: 1, states: ["normal"], enter: none, exit: none, media_id,
  audio: false, loop: false, fit: "contain", ...patch } as CompositionLayer);
const main = (patch: Partial<CompositionLayer> = {}): CompositionLayer => ({ ...sceneAlert().doc.layers[0]!, ...patch } as CompositionLayer);
const media: EditorMedia[] = [
  { id: 3, kind: "video", name: "drei", mime: "video/webm", bytes: 1, duration_ms: 3_000, url: "/m/3" },
  { id: 4, kind: "video", name: "eins", mime: "video/webm", bytes: 1, duration_ms: 1_000, url: "/m/4" },
  { id: 20, kind: "video", name: "lang", mime: "video/webm", bytes: 1, duration_ms: 20_000, url: "/m/20" },
  { id: 9, kind: "audio", name: "Ton", mime: "audio/wav", bytes: 1, duration_ms: 4_000, url: "/m/9" },
  { id: 10, kind: "audio", name: "Ton 2", mime: "audio/wav", bytes: 1, duration_ms: 4_000, url: "/m/10" }
];

/** Stimme von 0 bis 5 s; späte Ebenen laufen danach 8 s, zusammen 13 s. */
function doc(layers: CompositionLayer[], patch: Partial<AlertDocument> = {}): AlertDocument {
  const base = sceneAlert().doc;
  return { ...base, tts: { ...base.tts, enabled: true }, duration: { mode: "fixed", min_ms: 8_000, max_ms: 8_000 }, layers, ...patch };
}

const quiet = (patch: Partial<AlertDocument> = {}): AlertDocument => {
  const value = doc([main()], { sound_media_id: 9, ...patch });
  value.tts.enabled = false;
  return value;
};

describe("Vorschau: Ton und Videos", () => {
  let frames: FrameRequestCallback[] = [];
  let playing = new Set<HTMLMediaElement>();
  let started: HTMLMediaElement[] = [];
  const sounds = (): HTMLMediaElement[] => started.filter((element) => element.tagName === "AUDIO");

  beforeEach(() => {
    frames = []; playing = new Set(); started = [];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
      playing.add(this); started.push(this); return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { playing.delete(this); });
    vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(function (this: HTMLMediaElement) { return !playing.has(this); });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  function editor(alertDoc: AlertDocument, sound = true) {
    const store = createEditorStore({ doc: alertDoc });
    store.actions.setPreview({ sound });
    const view = renderDashboard(<AlertEditor store={store} media={media} voices={[]} onClose={() => undefined}
      onOpenScene={() => undefined} onPreviewTypeChange={() => undefined} onReloadAlert={() => undefined}
      onReloadConfig={() => undefined} alertReloading={false} configReloading={false} testSending={false}
      onSendTest={() => undefined} savedSceneSize={{ w: 1920, h: 1080 }} sceneSizeDraft={false} backgroundPending={false}
      onBackgroundChange={() => undefined} />);
    const layer = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-canvas] [data-layer-id="${id}"]`)!;
    return {
      store, view, layer,
      clip: (id: string): HTMLVideoElement => layer(id).querySelector("video")!,
      toggle: () => act(() => { document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click(); }),
      frame: (time: number) => act(() => { for (const callback of frames.splice(0)) callback(time); }),
      shown: (): string[] => [...document.querySelectorAll<HTMLElement>("[data-canvas] .aw-layer")]
        .filter((element) => element.style.visibility !== "hidden").map((element) => element.dataset.layerId!).sort()
    };
  }

  it("keeps the sound running when the document changes", () => {
    const { store, toggle, frame } = editor(quiet());
    toggle(); frame(0); frame(1_000);
    const [sound] = sounds();
    const seeks = vi.fn();
    Object.defineProperty(sound!, "currentTime", { configurable: true, get: () => 1, set: seeks });
    act(() => store.actions.mutate((next) => { next.volume = 0.3; }));
    act(() => { store.actions.beginHistoryTransaction();
      store.actions.mutate((next) => { next.layers[0]!.exit = { type: "fade", delay_ms: 0, duration_ms: 400 }; }, "none");
      store.actions.commitHistoryTransaction(); });
    frame(1_100); frame(1_200);
    expect(sounds()).toEqual([sound]);
    expect(playing.has(sound!)).toBe(true);
    expect(sound!.volume).toBeCloseTo(0.3, 5);
    expect(seeks).not.toHaveBeenCalled();
    // Ein anderer Sound beginnt an der Stelle des Abspielkopfs.
    const at = store.getTimeSnapshot() / 1_000;
    act(() => store.actions.mutate((next) => { next.sound_media_id = 10; }));
    expect(playing.has(sound!)).toBe(false);
    expect(sounds()).toHaveLength(2);
    expect(sounds()[1]!.currentTime).toBeCloseTo(at, 5);
  });

  it("starts the sound at the playhead and stays silent behind its end", () => {
    const { store, toggle } = editor(quiet());
    toggle();
    expect(sounds()).toHaveLength(1);
    expect(sounds()[0]!.currentTime).toBe(0);
    toggle();
    expect(playing.size).toBe(0);
    act(() => store.actions.setPreviewTime(3_000));
    toggle();
    expect(sounds()).toHaveLength(2);
    expect(sounds()[1]!.currentTime).toBe(3);
    toggle();
    act(() => store.actions.setPreviewTime(4_000));
    toggle();
    expect(sounds()).toHaveLength(2);
  });

  it("starts the sound again with every round and when the scene gets shorter", () => {
    const { store, toggle, frame } = editor(quiet());
    act(() => store.actions.setPreview({ loop: true }));
    toggle(); frame(0); frame(7_000);
    // Der Zeitgeber der Schleife und die Uhr der Zeitleiste ergeben zusammen genau eine neue Runde.
    act(() => { vi.advanceTimersByTime(8_000); });
    expect(store.getTimeSnapshot()).toBe(0);
    expect(sounds()).toHaveLength(2);
    expect(sounds()[1]!.currentTime).toBe(0);
    expect(playing.has(sounds()[0]!)).toBe(false);
    frame(7_990); frame(8_100);
    expect(store.getTimeSnapshot()).toBe(110);
    expect(sounds()).toHaveLength(2);

    frame(12_000);
    act(() => store.actions.mutate((next) => { next.duration.min_ms = 2_000; next.duration.max_ms = 2_000; }));
    expect(store.getTimeSnapshot()).toBe(0);
    expect(sounds()).toHaveLength(3);
    expect(sounds()[2]!.currentTime).toBe(0);
  });

  it("wraps the clock itself without a second round from the timer", () => {
    const { store, toggle, frame } = editor(quiet());
    act(() => store.actions.setPreview({ loop: true }));
    toggle(); frame(0); frame(7_990); frame(8_030);
    expect(store.getTimeSnapshot()).toBe(30);
    expect(sounds()).toHaveLength(2);
    act(() => { vi.advanceTimersByTime(7_900); });
    expect(sounds()).toHaveLength(2);
  });

  it("moves only videos whose start changed", () => {
    const { store, toggle, frame, clip } = editor(doc([main(), video("sofort", 20), video("wechselt", 20)]), false);
    toggle(); frame(0); frame(1_000);
    expect(playing).toContain(clip("sofort"));
    expect(playing).toContain(clip("wechselt"));
    clip("sofort").currentTime = 1.23;
    clip("wechselt").currentTime = 1.23;
    const plays = started.filter((element) => element === clip("sofort")).length;

    // Neuer Start hinter dem Abspielkopf: zurück an den Startpunkt, still und unsichtbar.
    act(() => store.actions.mutate((next) => { next.layers[2]!.start = "after_voice" as never; }));
    expect(clip("wechselt").currentTime).toBe(0);
    expect(playing).not.toContain(clip("wechselt"));
    expect(clip("sofort").currentTime).toBe(1.23);
    expect(playing).toContain(clip("sofort"));

    // Am Übergang läuft es los.
    frame(1_000); frame(5_100);
    expect(store.getTimeSnapshot()).toBeGreaterThan(5_000);
    expect(playing).toContain(clip("wechselt"));
    expect(clip("wechselt").currentTime).toBe(0);

    // Neuer Start vor dem Abspielkopf: an die Stelle, die zu ihm gehört.
    act(() => store.actions.mutate((next) => { delete next.layers[2]!.start; }));
    expect(clip("wechselt").currentTime).toBeCloseTo(store.getTimeSnapshot() / 1_000, 5);
    expect(playing).toContain(clip("wechselt"));
    expect(clip("sofort").currentTime).toBe(1.23);
    expect(started.filter((element) => element === clip("sofort"))).toHaveLength(plays);
  });

  it("shows the same layers and video positions when playing, seeking and looping", () => {
    const alert = doc([main({ end: "with_voice" }), video("spaet", 3, { start: "after_voice", loop: true }), video("sofort", 3, { loop: true })]);
    const { store, toggle, frame, clip, shown } = editor(alert, false);
    const states = new Map<number, unknown>();
    const state = () => ({ shown: shown(), spaet: clip("spaet").currentTime, sofort: clip("sofort").currentTime });
    for (const at of [1_000, 4_900, 5_000, 10_000, 12_900]) {
      act(() => store.actions.setPreviewTime(at));
      states.set(at, state());
    }
    expect(states.get(1_000)).toEqual({ shown: ["main", "sofort"], spaet: 0, sofort: 1 });
    expect(states.get(5_000)).toEqual({ shown: ["sofort", "spaet"], spaet: 0, sofort: 2 });
    // Ohne Zuschnitt: 5 s nach dem Start steht das wiederholte 3-s-Video bei 2 s.
    expect(states.get(10_000)).toEqual({ shown: ["sofort", "spaet"], spaet: 2, sofort: 1 });

    // Abspielen ab diesen Stellen zeigt dasselbe Bild.
    for (const [at, expected] of states) {
      act(() => store.actions.setPreviewTime(at));
      clip("spaet").currentTime = 9; clip("sofort").currentTime = 9;
      toggle();
      expect(state(), String(at)).toEqual(expected);
      expect(playing.has(clip("spaet"))).toBe(at >= 5_000);
      toggle();
    }

    // Der zweite Durchlauf beginnt wie der erste.
    act(() => store.actions.setPreviewTime(0));
    act(() => store.actions.setPreview({ loop: true }));
    toggle(); frame(0);
    const first = state();
    expect(first).toEqual({ shown: ["main", "sofort"], spaet: 0, sofort: 0 });
    frame(6_000);
    clip("spaet").currentTime = 1; clip("sofort").currentTime = 0.5;
    expect(playing).toContain(clip("spaet"));
    act(() => { vi.advanceTimersByTime(13_000); });
    expect(store.getTimeSnapshot()).toBe(0);
    expect(state()).toEqual(first);
    expect(playing).not.toContain(clip("spaet"));
    expect(playing).toContain(clip("sofort"));
  });

  it("waits at the start only for immediate videos", () => {
    const trimmed = media.map((item) => item.id === 3 ? { ...item, trim_start_ms: 1_000 } : item);
    const store = createEditorStore({ doc: doc([main(), video("spaet", 3, { start: "after_voice" }), video("sofort", 4)],
      { duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true } }) });
    renderDashboard(<AlertEditor store={store} media={trimmed} voices={[]} onClose={() => undefined}
      onOpenScene={() => undefined} onPreviewTypeChange={() => undefined} onReloadAlert={() => undefined}
      onReloadConfig={() => undefined} alertReloading={false} configReloading={false} testSending={false}
      onSendTest={() => undefined} savedSceneSize={{ w: 1920, h: 1080 }} sceneSizeDraft={false} backgroundPending={false}
      onBackgroundChange={() => undefined} />);
    act(() => { document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click(); });
    // Nur das späte Video ist geschnitten: Die Uhr läuft sofort.
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
    expect([...playing].map((element) => element.parentElement?.dataset.layerId)).toEqual(["sofort"]);
  });

  it("mutes an audible late video until it starts", () => {
    const { toggle, frame, clip } = editor(doc([main(), video("spaet", 20, { start: "after_voice", audio: true } as Partial<CompositionLayer>)]));
    toggle(); frame(0); frame(1_000);
    expect(clip("spaet").muted).toBe(true);
    frame(5_100);
    expect(clip("spaet").muted).toBe(false);
  });
});
