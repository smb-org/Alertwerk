import { act, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertEditor } from "../../src/dashboard/editor/AlertEditor";
import type { EditorMedia } from "../../src/dashboard/editor/preview";
import { createEditorStore } from "../../src/dashboard/editor/store";
import { setVoicePosition } from "../../src/dashboard/editor/voice-setting";
import type { AlertDocument, CompositionLayer, LayerAnimation } from "../../src/shared/types";
import { sceneAlert } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

const none: LayerAnimation = { type: "none", delay_ms: 0, duration_ms: 0 };
const main = (patch: Partial<CompositionLayer> = {}): CompositionLayer => ({ ...sceneAlert().doc.layers[0]!, ...patch } as CompositionLayer);
const base = { x: 0, y: 0, w: 50, h: 50, z: 0, opacity: 1, states: ["normal" as const], enter: none, exit: none };
const video = (patch: Partial<CompositionLayer> = {}): CompositionLayer => ({ ...base, id: "clip", name: "Video", type: "video",
  media_id: 20, audio: false, loop: false, fit: "contain", ...patch } as CompositionLayer);
/** Eine Ebene, deren Start und Ende an ihr selbst wählbar sind; am Video entscheidet die Einstellung des Alerts. */
const still = (patch: Partial<CompositionLayer> = {}): CompositionLayer => ({ ...base, id: "clip", name: "Bild", type: "image",
  media_id: 21, fit: "contain", ...patch } as CompositionLayer);
const media: EditorMedia[] = [
  { id: 21, kind: "image", name: "bild", mime: "image/png", bytes: 1, duration_ms: null, url: "/m/21" },
  { id: 20, kind: "video", name: "lang", mime: "video/webm", bytes: 1, duration_ms: 20_000, url: "/m/20" },
  { id: 9, kind: "audio", name: "Ton", mime: "audio/wav", bytes: 1, duration_ms: 4_000, url: "/m/9" }
];

/** Stimme von 0 bis 5 s; späte Ebenen laufen danach 8 s. */
function alertDoc(layers: CompositionLayer[] = [main(), still()], patch: Partial<AlertDocument> = {}): AlertDocument {
  const { doc } = sceneAlert();
  return { ...doc, tts: { ...doc.tts, enabled: true }, duration: { mode: "fixed", min_ms: 8_000, max_ms: 8_000 }, layers, ...patch };
}

let frames: FrameRequestCallback[] = [];
let playing = new Set<HTMLMediaElement>();
let started: HTMLMediaElement[] = [];

beforeEach(() => {
  frames = []; playing = new Set(); started = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
  vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    playing.add(this); started.push(this); return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { playing.delete(this); });
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(function (this: HTMLMediaElement) { return !playing.has(this); });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.matches(".timeline-track-column") ? new DOMRect(100, 0, 1_000, 100) : new DOMRect(0, 0, 0, 0);
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const workspace = (store: ReturnType<typeof createEditorStore>, items: EditorMedia[]) => <AlertEditor store={store} media={items}
  voices={[]} onClose={() => undefined} onOpenScene={() => undefined} onPreviewTypeChange={() => undefined}
  onReloadAlert={() => undefined} onReloadConfig={() => undefined} alertReloading={false} configReloading={false}
  testSending={false} onSendTest={() => undefined} savedSceneSize={{ w: 1920, h: 1080 }} sceneSizeDraft={false}
  backgroundPending={false} onBackgroundChange={() => undefined} />;

function editor(doc: AlertDocument = alertDoc()) {
  const store = createEditorStore({ doc });
  renderDashboard(workspace(store, media));
  return store;
}

const click = (element: Element | null): void => act(() => { fireEvent.click(element!); });
const layerOf = (store: ReturnType<typeof createEditorStore>, id: string): CompositionLayer =>
  store.getSnapshot().doc!.layers.find((layer) => layer.id === id)!;
const select = (name: "start" | "end"): HTMLSelectElement =>
  document.querySelector(`[data-properties] [data-property="${name}"]`) as unknown as HTMLSelectElement;
/** Stellt „Start“ oder „Ende“ einer Ebene im Panel ein. */
const choose = (store: ReturnType<typeof createEditorStore>, id: string, name: "start" | "end", value: string): void => {
  act(() => store.actions.setSelectedLayer(id));
  act(() => { fireEvent.change(select(name), { target: { value } }); });
};
const fade = (duration_ms: number): LayerAnimation => ({ type: "fade", delay_ms: 0, duration_ms });

describe("Ablauf und Zeitleiste", () => {
  it("has only the animation bars as buttons in a row", () => {
    editor(alertDoc([main(), video({ enter: fade(500), exit: fade(500) })]));
    const buttons = [...document.querySelectorAll<HTMLElement>('[data-timeline-track="clip"] button')];
    expect(buttons.map((button) => button.dataset.timelineField)).toEqual(["enter", "exit"]);
  });

  it("undoes and redoes one choice as one step", () => {
    const store = editor();
    act(() => store.actions.mutate((next) => { next.volume = 0.3; }, "debounced"));
    choose(store, "clip", "start", "after_voice");
    act(() => { store.actions.undo(); });
    expect("start" in layerOf(store, "clip")).toBe(false);
    expect(store.getSnapshot().doc!.volume).toBe(0.3);
    act(() => { store.actions.redo(); });
    expect(layerOf(store, "clip").start).toBe("after_voice");
    act(() => { store.actions.undo(); });
    act(() => { store.actions.undo(); });
    expect(store.getSnapshot().doc!.volume).not.toBe(0.3);
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("closes a canvas drag that a redraw interrupts", () => {
    const errors = vi.spyOn(console, "error");
    const store = createEditorStore({ doc: alertDoc() });
    const view = renderDashboard(workspace(store, media));
    const canvas = document.querySelector<HTMLElement>("[data-canvas-stage]")!;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 450);
    const x = layerOf(store, "clip").x;
    act(() => { fireEvent.pointerDown(document.querySelector('[data-canvas] [data-layer-id="clip"]')!,
      { pointerId: 1, button: 0, clientX: 100, clientY: 100 }); });
    act(() => { fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 180, clientY: 100, altKey: true }); });
    expect(store.isDragging()).toBe(true);
    // The media are loaded again, so the canvas is set up anew.
    view.rerender(workspace(store, [...media]));
    expect(store.isDragging()).toBe(false);
    expect(layerOf(store, "clip").x).toBeCloseTo(x + 10, 5);
    choose(store, "clip", "start", "after_voice");
    expect(layerOf(store, "clip").start).toBe("after_voice");
    act(() => { store.actions.undo(); });
    act(() => { store.actions.undo(); });
    expect(layerOf(store, "clip").x).toBe(x);
    expect(store.getSnapshot().canUndo).toBe(false);
    expect(errors).not.toHaveBeenCalled();
  });

  it("shows full bars without a voice and keeps the stored fields", () => {
    const store = editor(alertDoc([main({ end: "with_voice" }), video({ start: "after_voice", states: ["normal", "neutral"] })]));
    const bars = (): string[] => [...document.querySelectorAll<HTMLElement>("[data-timeline-visible]")]
      .map((element) => `${element.style.left} ${element.style.width}`);
    const all = bars();
    expect(all).toHaveLength(2);
    expect(all).not.toContain("0% 100%");
    const stored = structuredClone(store.getSnapshot().doc);
    const voice = (enabled: boolean) => act(() => store.actions.mutate((next) => { next.tts.enabled = enabled; }));
    voice(false);
    expect(bars()).toEqual(["0% 100%", "0% 100%"]);
    voice(true);
    expect(bars()).toEqual(all);
    act(() => store.actions.setPreview({ state: "neutral" }));
    expect(bars()).toEqual(["0% 100%"]);
    act(() => store.actions.setPreview({ state: "normal" }));
    act(() => store.actions.mutate((next) => { (next.layers[0] as { role: null }).role = null; }));
    expect(bars()).toEqual(["0% 100%", "0% 100%"]);
    act(() => store.actions.mutate((next) => { (next.layers[0] as { role: "main" }).role = "main"; }));
    expect(bars()).toEqual(all);
    expect(store.getSnapshot().doc).toEqual(stored);
  });

  it("keeps the fields of hidden and locked layers usable", () => {
    const store = editor();
    act(() => { store.actions.toggleHiddenLayer("clip"); store.actions.toggleLockedLayer("clip"); });
    choose(store, "clip", "start", "after_voice");
    expect(layerOf(store, "clip").start).toBe("after_voice");
    expect(document.querySelector<HTMLElement>('[data-timeline-track="clip"] [data-timeline-visible]')!.style.left).not.toBe("0%");
  });

  it("moves the resting playhead to the new end", () => {
    const store = editor(alertDoc([main(), still({ start: "after_voice" })]));
    act(() => store.actions.setPreviewTime(13_000));
    choose(store, "clip", "start", "");
    expect(store.getTimeSnapshot()).toBe(8_000);
    expect(document.querySelector("[data-timeline-playhead]")!.getAttribute("aria-valuenow")).toBe("8000");
    act(() => { store.actions.undo(); });
    expect(layerOf(store, "clip").start).toBe("after_voice");
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("keeps playing with the new times", async () => {
    const store = editor(alertDoc([main(), video()], { sound_media_id: 9 }));
    act(() => store.actions.setPreview({ sound: true }));
    const position = (at: "before" | "with") => act(() => store.actions.mutate((next) => {
      setVoicePosition(next, "announcement", at);
      setVoicePosition(next, "message", at);
    }));
    const frame = (time: number) => act(() => { for (const callback of frames.splice(0)) callback(time); });
    const clip = (): HTMLVideoElement => document.querySelector<HTMLVideoElement>('[data-canvas] [data-layer-id="clip"] video')!;
    click(document.querySelector("[data-editor-play]"));
    frame(0); frame(2_000);
    const sound = started.find((element) => element.tagName === "AUDIO")!;
    const seeks = vi.fn();
    Object.defineProperty(sound, "currentTime", { configurable: true, get: () => 2, set: seeks });
    // Der Start rückt hinter den Abspielkopf: still am Startpunkt.
    position("before");
    expect(clip().currentTime).toBe(0);
    expect(playing.has(clip())).toBe(false);
    frame(2_100); frame(8_100);
    const at = store.getTimeSnapshot();
    expect(at).toBeGreaterThan(5_000);
    // Und zurück: an die Stelle, die zum Abspielkopf gehört.
    position("with");
    expect(clip().currentTime).toBeCloseTo(at / 1_000, 5);
    expect(playing.has(clip())).toBe(true);
    expect(started.filter((element) => element.tagName === "AUDIO")).toEqual([sound]);
    expect(seeks).not.toHaveBeenCalled();

    // Die Szene endet jetzt vor dem Abspielkopf: alles beginnt bei 0.
    position("before");
    frame(8_200); frame(14_000);
    expect(store.getTimeSnapshot()).toBeGreaterThan(8_000);
    position("with");
    expect(store.getTimeSnapshot()).toBe(0);
    expect(clip().currentTime).toBe(0);
    // Das Video ist in happy-dom nie bereit: Die Wartezeit von 0 ms läuft ab.
    await act(() => vi.waitFor(() => expect(store.getSnapshot().preview.waiting).toBe(false)));
    const sounds = started.filter((element) => element.tagName === "AUDIO");
    expect(sounds.at(-1)!.currentTime).toBe(0);
    expect(store.getSnapshot().preview.playing).toBe(true);
  });
});
