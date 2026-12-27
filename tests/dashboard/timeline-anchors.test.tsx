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

const mark = (id: string, edge: "start" | "end"): HTMLButtonElement | null =>
  document.querySelector<HTMLButtonElement>(`button[data-timeline-anchor="${edge}"][data-timeline-anchor-layer="${id}"]`);
const marks = (): string[] => [...document.querySelectorAll<HTMLElement>("[data-timeline-anchor]")]
  .map((element) => `${element.dataset.timelineAnchorLayer!}:${element.dataset.timelineAnchor!}`);
const click = (element: Element | null): void => act(() => { fireEvent.click(element!); });
const layerOf = (store: ReturnType<typeof createEditorStore>, id: string): CompositionLayer =>
  store.getSnapshot().doc!.layers.find((layer) => layer.id === id)!;
const select = (name: "start" | "end"): HTMLSelectElement =>
  document.querySelector(`[data-properties] [data-property="${name}"]`) as unknown as HTMLSelectElement;
const fade = (duration_ms: number): LayerAnimation => ({ type: "fade", delay_ms: 0, duration_ms });
const bar = (id: string, field: "enter" | "exit"): HTMLElement =>
  document.querySelector<HTMLElement>(`button[data-timeline-layer="${id}"][data-timeline-field="${field}"]`)!;

describe("Marken am Video", () => {
  const press = (button: HTMLButtonElement): void => {
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.disabled).toBe(false);
    expect(button.tabIndex).toBe(0);
    for (const key of ["Enter", " "]) act(() => { fireEvent.keyDown(button, { key }); fireEvent.keyUp(button, { key }); });
    click(button);
  };
  const HINT = "Gesperrt. Richtet sich nach Alert → Sprachausgabe.";

  it.each([
    ["Sofort", {}, undefined], ["Nach der Sprachausgabe", { start: "after_voice" }, undefined],
    ["Sofort", { start: "after_voice" }, { announcement: "after", message: "after" }],
    ["Nach der Ansage", {}, { announcement: "before", message: "after" }],
    ["Nach der Nachricht", {}, { announcement: "with", message: "before" }]
  ] as const)("sperrt den Start „%s“ (%o, %o) mit Grund", (label, patch, order) => {
    const doc = alertDoc([main(), video(patch as Partial<CompositionLayer>)]);
    const store = editor({ ...doc, tts: { ...doc.tts, ...(order ? { order } : {}) } });
    const before = store.getSnapshot().doc;
    const start = mark("clip", "start")!;
    expect(start.getAttribute("aria-disabled")).toBe("true");
    expect(start.title).toBe(`Video, Start: ${label}. ${HINT}`);
    expect(start.getAttribute("aria-label")).toBe(start.title);
    press(start);
    expect(store.getSnapshot().doc).toBe(before);
    const end = mark("clip", "end")!;
    if (order || "start" in patch) {
      expect(end.title).toBe(`Video, Ende: Am Schluss. ${HINT}`);
      press(end);
      expect(store.getSnapshot().doc).toBe(before);
    } else {
      expect(end.hasAttribute("aria-disabled")).toBe(false);
      click(end);
      expect(layerOf(store, "clip").end).toBe("with_voice");
    }
  });
});

describe("Anker-Marken", () => {
  it("toggles start and end by click", () => {
    const store = editor();
    click(mark("clip", "start"));
    expect(layerOf(store, "clip").start).toBe("after_voice");
    expect(store.getSnapshot().dirty).toBe(true);
    click(mark("clip", "start"));
    expect("start" in layerOf(store, "clip")).toBe(false);
    expect(store.getSnapshot().dirty).toBe(false);
    click(mark("clip", "end"));
    expect(layerOf(store, "clip").end).toBe("with_voice");
    click(mark("clip", "end"));
    expect("end" in layerOf(store, "clip")).toBe(false);
    expect(store.getSnapshot().dirty).toBe(false);
  });

  it("orders each row as start mark, animation bars, end mark", () => {
    editor(alertDoc([main(), video({ enter: fade(500), exit: fade(500) })]));
    const buttons = [...document.querySelectorAll<HTMLElement>('[data-timeline-track="clip"] button')];
    expect(buttons.map((button) => button.dataset.timelineAnchor ?? button.dataset.timelineField))
      .toEqual(["start", "enter", "exit", "end"]);
    for (const button of [buttons[0]!, buttons[3]!]) {
      expect(button.hasAttribute("data-timeline-layer")).toBe(false);
      expect(button.hasAttribute("data-timeline-field")).toBe(false);
    }
  });

  it("undoes and redoes one toggle as one step", () => {
    const store = editor();
    act(() => store.actions.mutate((next) => { next.volume = 0.3; }, "debounced"));
    const start = mark("clip", "start")!;
    start.focus();
    click(start);
    expect(mark("clip", "start")).toBe(start);
    expect(document.activeElement).toBe(start);
    act(() => { store.actions.undo(); });
    expect("start" in layerOf(store, "clip")).toBe(false);
    expect(store.getSnapshot().doc!.volume).toBe(0.3);
    expect(document.activeElement).toBe(start);
    act(() => { store.actions.redo(); });
    expect(layerOf(store, "clip").start).toBe("after_voice");
    expect(document.activeElement).toBe(start);
    act(() => { store.actions.undo(); });
    act(() => { store.actions.undo(); });
    expect(store.getSnapshot().doc!.volume).not.toBe(0.3);
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("ignores anchors while a drag is open", () => {
    const store = editor(alertDoc([main(), still({ exit: fade(400) })]));
    const list = document.querySelector<HTMLElement>("[data-timeline]")!;
    const start = mark("clip", "start")!;
    start.focus();
    act(() => { fireEvent.pointerDown(bar("clip", "exit"), { pointerId: 1, clientX: 500 }); });
    act(() => { fireEvent.pointerMove(list, { pointerId: 1, clientX: 540 }); });
    const half = structuredClone(store.getSnapshot().doc);
    click(start);
    expect(store.getSnapshot().doc).toEqual(half);
    act(() => { fireEvent.pointerUp(list, { pointerId: 1 }); });
    expect("start" in layerOf(store, "clip")).toBe(false);
    click(start);
    expect(layerOf(store, "clip").start).toBe("after_voice");
    act(() => { store.actions.undo(); });
    expect("start" in layerOf(store, "clip")).toBe(false);
    expect(store.getSnapshot().doc).toEqual(half);
    act(() => { store.actions.undo(); });
    expect(layerOf(store, "clip").exit.delay_ms).toBe(0);
    expect(store.getSnapshot().canUndo).toBe(false);

    // Ein Zug auf der Leinwand.
    act(() => store.actions.setGeometry("clip", { x: 5, y: 5, w: 50, h: 50 }, { transient: true }));
    click(mark("clip", "start"));
    expect("start" in layerOf(store, "clip")).toBe(false);
    act(() => store.actions.commitGeometryDrag());
    click(mark("clip", "start"));
    expect(layerOf(store, "clip").start).toBe("after_voice");
    act(() => { store.actions.undo(); });
    expect(layerOf(store, "clip").x).toBe(5);
    expect("start" in layerOf(store, "clip")).toBe(false);
  });

  it("drops the click after the pointer has moved away, until the next press or key", () => {
    const store = editor();
    const start = mark("clip", "start")!;
    const press = () => act(() => { fireEvent.pointerDown(start, { pointerId: 1, button: 0, clientX: 300, clientY: 40 }); });
    const move = (clientX: number) => act(() => { fireEvent.pointerMove(window, { pointerId: 1, clientX, clientY: 40 }); });
    const release = (clientX: number) => act(() => { fireEvent.pointerUp(window, { pointerId: 1, clientX, clientY: 40 }); });
    press(); move(305); move(300); release(300); click(start);
    expect("start" in layerOf(store, "clip")).toBe(false);
    press(); release(310); click(start);
    expect("start" in layerOf(store, "clip")).toBe(false);
    press(); move(304); release(304); click(start);
    expect(layerOf(store, "clip").start).toBe("after_voice");
    press(); move(320); release(320);
    act(() => { fireEvent.keyDown(start, { key: "Enter" }); });
    click(start);
    expect("start" in layerOf(store, "clip")).toBe(false);
  });

  it("counts a click that comes well after the drag, without a new press", async () => {
    const store = editor();
    const start = mark("clip", "start")!;
    act(() => { fireEvent.pointerDown(start, { pointerId: 1, button: 0, clientX: 300, clientY: 40 }); });
    act(() => { fireEvent.pointerUp(window, { pointerId: 1, clientX: 360, clientY: 40 }); });
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    click(start);
    expect(layerOf(store, "clip").start).toBe("after_voice");
  });

  it("does not choose the layer when a press on a mark is released on its track", () => {
    const store = editor();
    act(() => store.actions.setSelectedLayer("main"));
    act(() => store.actions.setPanelTab("alert"));
    const track = document.querySelector('[data-timeline-track="clip"]')!;
    // The browser sends the click to the common ancestor of press and release: the track.
    act(() => { fireEvent.pointerDown(mark("clip", "start")!, { pointerId: 1, button: 0, clientX: 300, clientY: 40 }); });
    act(() => { fireEvent.pointerUp(track, { pointerId: 1, clientX: 380, clientY: 40 }); });
    click(track);
    expect(store.getSnapshot()).toMatchObject({ selectedLayerId: "main", panelTab: "alert" });
    act(() => { fireEvent.pointerDown(track, { pointerId: 1, button: 0, clientX: 380, clientY: 40 }); });
    click(track);
    expect(store.getSnapshot()).toMatchObject({ selectedLayerId: "clip", panelTab: "layer" });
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
    click(mark("clip", "start"));
    expect(layerOf(store, "clip").start).toBe("after_voice");
    act(() => { store.actions.undo(); });
    act(() => { store.actions.undo(); });
    expect(layerOf(store, "clip").x).toBe(x);
    expect(store.getSnapshot().canUndo).toBe(false);
    expect(errors).not.toHaveBeenCalled();
  });

  it("suppresses the repetition of a held key", () => {
    editor();
    const start = mark("clip", "start")!;
    for (const key of ["Enter", " "]) {
      expect(fireEvent.keyDown(start, { key })).toBe(true);
      expect(fireEvent.keyDown(start, { key, repeat: true })).toBe(false);
    }
  });

  it("locks the contradictory anchor in both directions", () => {
    const store = editor(alertDoc([main(), still({ end: "with_voice" }), still({ id: "spaet", name: "Spät", start: "after_voice" })]));
    const cases = [[mark("clip", "start")!, "Bild, Start: Sofort. Gesperrt, weil die Ebene mit der Sprachausgabe endet"],
      [mark("spaet", "end")!, "Spät, Ende: Am Schluss. Gesperrt, weil die Ebene nach der Sprachausgabe startet"]] as const;
    const before = store.getSnapshot().doc;
    for (const [button, text] of cases) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("aria-label")).toBe(text);
      expect(button.title).toBe(text);
      click(button);
    }
    expect(store.getSnapshot().doc).toBe(before);
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("shares the value with the panel", () => {
    const store = editor();
    act(() => store.actions.setSelectedLayer("clip"));
    click(mark("clip", "start"));
    expect(select("start").value).toBe("after_voice");
    expect((select("end").querySelector('[value="with_voice"]') as unknown as HTMLOptionElement).disabled).toBe(true);
    expect(mark("clip", "end")!.getAttribute("aria-disabled")).toBe("true");
    act(() => { fireEvent.change(select("start"), { target: { value: "" } }); });
    expect(mark("clip", "end")!.hasAttribute("aria-disabled")).toBe(false);
    act(() => { fireEvent.change(select("end"), { target: { value: "with_voice" } }); });
    expect(mark("clip", "end")!.getAttribute("aria-label")).toContain("Ende: Mit der Sprachausgabe.");
    expect(mark("clip", "start")!.getAttribute("aria-disabled")).toBe("true");
  });

  it("names every anchor state", () => {
    editor();
    const text = (edge: "start" | "end"): string => {
      const button = mark("clip", edge)!;
      expect(button.title).toBe(button.getAttribute("aria-label"));
      return button.title;
    };
    expect(text("start")).toBe("Bild, Start: Sofort. Umschalten auf: Nach der Sprachausgabe");
    expect(text("end")).toBe("Bild, Ende: Am Schluss. Umschalten auf: Mit der Sprachausgabe");
    click(mark("clip", "start"));
    expect(text("start")).toBe("Bild, Start: Nach der Sprachausgabe. Umschalten auf: Sofort");
    expect(text("end")).toBe("Bild, Ende: Am Schluss. Gesperrt, weil die Ebene nach der Sprachausgabe startet");
    click(mark("clip", "start"));
    click(mark("clip", "end"));
    expect(text("end")).toBe("Bild, Ende: Mit der Sprachausgabe. Umschalten auf: Am Schluss");
    expect(text("start")).toBe("Bild, Start: Sofort. Gesperrt, weil die Ebene mit der Sprachausgabe endet");
  });

  it("keeps tab and selection when toggling", () => {
    const store = editor();
    act(() => store.actions.setSelectedLayer("main"));
    act(() => store.actions.setPanelTab("alert"));
    click(mark("clip", "start"));
    expect(store.getSnapshot()).toMatchObject({ selectedLayerId: "main", panelTab: "alert" });
    click(document.querySelector('[data-timeline-track="clip"]'));
    expect(store.getSnapshot()).toMatchObject({ selectedLayerId: "clip", panelTab: "layer" });
  });

  it("has no anchors without a voice and keeps the stored fields", () => {
    const store = editor(alertDoc([main({ end: "with_voice" }), video({ start: "after_voice", states: ["normal", "neutral"] })]));
    const all = marks();
    expect(all).toEqual(["main:start", "main:end", "clip:start", "clip:end"]);
    const stored = structuredClone(store.getSnapshot().doc);
    const voice = (enabled: boolean) => act(() => store.actions.mutate((next) => { next.tts.enabled = enabled; }));
    voice(false);
    expect(marks()).toEqual([]);
    voice(true);
    expect(marks()).toEqual(all);
    act(() => store.actions.setPreview({ state: "neutral" }));
    expect(marks()).toEqual([]);
    act(() => store.actions.setPreview({ state: "normal" }));
    act(() => store.actions.mutate((next) => { (next.layers[0] as { role: null }).role = null; }));
    expect(marks()).toEqual([]);
    act(() => store.actions.mutate((next) => { (next.layers[0] as { role: "main" }).role = "main"; }));
    expect(marks()).toEqual(all);
    expect(store.getSnapshot().doc).toEqual(stored);
  });

  it("has no anchors on the speaking layer and on layers without a bar", () => {
    editor(alertDoc([main(),
      { ...base, id: "speaker", name: "Sprecher", type: "speaking", style: "bars", color: "#ffffff" } as CompositionLayer,
      video({ states: ["neutral"] })]));
    expect(document.querySelector('[data-timeline-track="speaker"] [data-timeline-visible]')).not.toBeNull();
    expect(marks()).toEqual(["main:start", "main:end"]);
  });

  it("keeps anchors of hidden and locked layers usable", () => {
    const store = editor();
    act(() => { store.actions.toggleHiddenLayer("clip"); store.actions.toggleLockedLayer("clip"); });
    click(mark("clip", "start"));
    expect(layerOf(store, "clip").start).toBe("after_voice");
  });

  it("moves the resting playhead to the new end", () => {
    const store = editor(alertDoc([main(), still({ start: "after_voice" })]));
    act(() => store.actions.setPreviewTime(13_000));
    click(mark("clip", "start"));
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
