import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timeline } from "../../src/dashboard/editor/Timeline";
import { createEditorStore } from "../../src/dashboard/editor/store";
import { clearToast } from "../../src/dashboard/shell/toast";
import { renderDashboard } from "./test-utils";
import { sceneAlert } from "./scene-test-utils";
import type { EditorMedia } from "../../src/dashboard/editor/preview";
import type { AlertDocument, CompositionLayer, LayerAnimation } from "../../src/shared/types";

afterEach(() => { vi.unstubAllGlobals(); clearToast(); });

describe("Zeitleisten-Abspielkopf", () => {
  it("moves vertically through every layer row while playing, loops, and stops at the end", async () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callbacks.push(callback); return callbacks.length; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const store = createEditorStore({ doc: sceneAlert().doc });
    renderDashboard(<Timeline store={store} media={[]} savedSceneSize={{ w: 1920, h: 1080 }} />);
    const playhead = document.querySelector<HTMLElement>("[data-timeline-playhead]")!;
    const trackColumn = document.querySelector<HTMLElement>(".timeline-track-column")!;
    expect(playhead.parentElement?.classList.contains("timeline-markers")).toBe(true);
    expect(playhead.parentElement?.parentElement).toBe(trackColumn);

    fireEvent.click(document.querySelector<HTMLInputElement>("[data-preview-loop]")!);
    fireEvent.click(screen.getByRole("button", { name: "Abspielen" }));
    await waitFor(() => expect(callbacks.length).toBeGreaterThan(0));
    act(() => callbacks.shift()!(0));
    act(() => callbacks.shift()!(4_500));
    expect(playhead.style.left).not.toBe("0%");
    expect(playhead.getAttribute("aria-valuenow")).toBe("500");

    fireEvent.click(screen.getByRole("button", { name: "Stoppen" }));
    fireEvent.click(document.querySelector<HTMLInputElement>("[data-preview-loop]")!);
    callbacks.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Abspielen" }));
    await waitFor(() => expect(callbacks.length).toBeGreaterThan(0));
    act(() => callbacks.shift()!(0));
    act(() => callbacks.shift()!(5_000));
    expect(playhead.getAttribute("aria-valuenow")).toBe("4000");
  });

  it("shows the length of the previewed list entry and falls back to the default entry", () => {
    const alert = sceneAlert();
    const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
    alert.doc.layers.push({ id: "clip", name: "Clip", type: "video", x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1,
      enter: none, exit: none, states: ["normal"], media_id: 3, audio: true, loop: false, fit: "cover",
      media_list: { ids: [3, 2] } });
    alert.doc.duration = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
    const media = [
      { id: 2, kind: "image" as const, name: "b", mime: "image/png", bytes: 1, duration_ms: null, url: "/m/2" },
      { id: 3, kind: "video" as const, name: "v", mime: "video/webm", bytes: 1, duration_ms: 12_000, url: "/m/3" }
    ];
    const store = createEditorStore({ doc: alert.doc });
    renderDashboard(<Timeline store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} />);
    const readout = (): string => document.querySelector("[data-timeline-readout]")?.textContent ?? "";
    expect(readout()).toContain("sichtbar 12,0 s");
    act(() => store.actions.setPreview({ media: { layerId: "clip", mediaId: 2 } }));
    expect(readout()).toContain("sichtbar 6,0 s");
    act(() => store.actions.setPreview({ media: { layerId: "gone", mediaId: 2 } }));
    expect(readout()).toContain("sichtbar 12,0 s");
  });

  it("sizes the timeline by the clip", () => {
    const alert = sceneAlert();
    const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
    alert.doc.layers.push({ id: "clip", name: "Clip", type: "video", x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1,
      enter: none, exit: none, states: ["normal"], media_id: 3, audio: true, loop: false, fit: "cover" });
    alert.doc.duration = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
    const video = { id: 3, kind: "video" as const, name: "v", mime: "video/webm", bytes: 1, duration_ms: 12_000, url: "/m/3" };
    const readout = (): string => document.querySelector("[data-timeline-readout]")?.textContent ?? "";

    const trimmed = renderDashboard(<Timeline store={createEditorStore({ doc: alert.doc })}
      media={[{ ...video, trim_start_ms: 2_000, trim_end_ms: 5_500 }]} savedSceneSize={{ w: 1920, h: 1080 }} />);
    expect(readout()).toContain("sichtbar 3,5 s");
    trimmed.unmount();

    renderDashboard(<Timeline store={createEditorStore({ doc: alert.doc })}
      media={[{ ...video, trim_start_ms: null, trim_end_ms: null }]} savedSceneSize={{ w: 1920, h: 1080 }} />);
    expect(readout()).toContain("sichtbar 12,0 s");
  });
});

describe("Zeitleiste mit Beispielstimme", () => {
  const none: LayerAnimation = { type: "none", delay_ms: 0, duration_ms: 0 };
  const fade = (duration_ms: number, delay_ms = 0): LayerAnimation => ({ type: "fade", delay_ms, duration_ms });
  const base = { x: 0, y: 0, w: 50, h: 50, z: 0, opacity: 1, states: ["normal" as const], enter: none, exit: none };
  const media: EditorMedia[] = [
    { id: 3, kind: "video", name: "v", mime: "video/webm", bytes: 1, duration_ms: 12_000, url: "/m/3" },
    { id: 4, kind: "video", name: "kurz", mime: "video/webm", bytes: 1, duration_ms: 1_000, url: "/m/4" },
    { id: 9, kind: "audio", name: "Ton", mime: "audio/wav", bytes: 1, duration_ms: 1_500, url: "/m/9" }
  ];
  const text = (patch: Partial<CompositionLayer> = {}): CompositionLayer =>
    ({ ...sceneAlert().doc.layers[0]!, ...patch } as CompositionLayer);
  const clip = (patch: Partial<CompositionLayer> = {}): CompositionLayer => ({ ...base, id: "clip", name: "Video",
    type: "video", media_id: 3, audio: true, loop: false, fit: "contain", ...patch } as CompositionLayer);
  const speaker = (patch: Partial<CompositionLayer> = {}): CompositionLayer => ({ ...base, id: "speaker", name: "Sprecher",
    type: "speaking", style: "bars", color: "#ffffff", ...patch } as CompositionLayer);
  const frame = (patch: Partial<CompositionLayer> = {}): CompositionLayer => ({ ...base, id: "frame", name: "Rahmen",
    type: "shape", shape: "rect", fill: { color: "#000000" }, border: null, glow: null, ...patch } as CompositionLayer);

  function voiceDoc(layers: CompositionLayer[], patch: Partial<AlertDocument> = {}): AlertDocument {
    const { doc } = sceneAlert();
    return { ...doc, tts: { ...doc.tts, enabled: true }, sound_media_id: 9,
      duration: { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true }, layers, ...patch };
  }
  function show(doc: AlertDocument, blockTerms: string[] = []) {
    const store = createEditorStore({ doc, box: { blockTerms } });
    renderDashboard(<Timeline store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} />);
    return store;
  }
  const readout = (): string => document.querySelector("[data-timeline-readout]")?.textContent ?? "";
  const track = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-timeline-track="${id}"]`)!;
  const span = (element: HTMLElement | null): [number, number] | null => element === null ? null
    : [Number.parseFloat(element.style.left), Number.parseFloat(element.style.left) + Number.parseFloat(element.style.width)];
  const visible = (id: string): [number, number] | null => span(track(id).querySelector<HTMLElement>("[data-timeline-visible]"));
  const bar = (id: string, field: "enter" | "exit"): HTMLElement | null =>
    track(id).querySelector<HTMLElement>(`button[data-timeline-field="${field}"]`);
  const line = (): HTMLElement | null => document.querySelector<HTMLElement>("[data-timeline-voice-end]");
  const anchors = (): Array<string | undefined> => [...document.querySelectorAll<HTMLElement>("[data-timeline-anchor]")]
    .map((element) => `${element.closest<HTMLElement>("[data-timeline-track]")!.dataset.timelineTrack!}:${element.dataset.timelineAnchor!}`);
  const near = (actual: [number, number] | null, from: number, to: number, total: number): void => {
    expect(actual).not.toBeNull();
    expect(actual![0]).toBeCloseTo(from / total * 100, 5);
    expect(actual![1]).toBeCloseTo(to / total * 100, 5);
  };

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.matches(".timeline-track-column") ? new DOMRect(100, 0, 1_000, 100) : new DOMRect(0, 0, 0, 0);
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("shows the example voice from its start for 5 s", () => {
    show(voiceDoc([text({ end: "with_voice" }), clip({ start: "after_voice" })]));
    expect(readout()).toContain("sichtbar 18,5 s");
    expect(readout()).not.toContain("TTS ab");
    const voice = track("tts").querySelector<HTMLElement>("[aria-label]")!;
    expect(voice.getAttribute("aria-label")).toBe("Beispielstimme von 1,5 s bis 6,5 s");
    near(span(voice), 1_500, 6_500, 18_500);
    const label = screen.getByTitle("Beispielstimme · 5,0 s");
    expect(label.textContent).toBe("Beispielstimme · 5,0 s");
    near(visible("clip"), 6_500, 18_500, 18_500);
    near(visible("main"), 0, 6_500, 18_500);
  });

  it("starts the example voice at 0 without a sound", () => {
    show(voiceDoc([text()], { sound_media_id: null }));
    expect(track("tts").querySelector("[aria-label]")!.getAttribute("aria-label")).toBe("Beispielstimme von 0,0 s bis 5,0 s");
  });

  it("starts the exit of a layer that ends with the voice at the end of the voice", () => {
    show(voiceDoc([text({ end: "with_voice", exit: fade(1_000) }), clip({ start: "after_voice" })]));
    near(span(bar("main", "exit")), 6_500, 7_500, 18_500);
    near(visible("main"), 0, 7_500, 18_500);
  });

  it("shows one visibility bar per layer", () => {
    show(voiceDoc([text({ end: "with_voice" }), frame({ enter: fade(500), exit: fade(500) }), clip({ start: "after_voice" }),
      frame({ id: "out", end: "with_voice", exit: fade(500) }), speaker({ enter: fade(300), exit: fade(300) }),
      frame({ id: "neutral", states: ["neutral"], enter: fade(500) })]));
    near(visible("main"), 0, 6_500, 18_500);
    near(visible("frame"), 0, 18_500, 18_500);
    near(visible("clip"), 6_500, 18_500, 18_500);
    near(visible("out"), 0, 7_000, 18_500);
    near(visible("speaker"), 1_500, 6_500, 18_500);
    // Die Animationsbalken der Sprechanzeige folgen der Szene und werden nicht auf ihren Balken gekappt.
    near(span(bar("speaker", "enter")), 0, 300, 18_500);
    near(span(bar("speaker", "exit")), 18_000, 18_300, 18_500);
    expect(track("neutral").childElementCount).toBe(0);
    for (const id of ["main", "frame", "clip", "out", "speaker"]) {
      expect(track(id).querySelectorAll("[data-timeline-visible]")).toHaveLength(1);
    }
  });

  it("marks the end of the voice across all rows", () => {
    // Ohne verankerte Ebene: 1,5 s + 5 s Stimme + 2 s Nachlauf.
    const store = show(voiceDoc([text()]));
    expect(readout()).toContain("sichtbar 8,5 s");
    expect(Number.parseFloat(line()!.style.left)).toBeCloseTo(6_500 / 8_500 * 100, 5);
    expect(line()!.textContent).toBe("Sprachende");
    expect(line()!.parentElement!.parentElement!.classList.contains("timeline-track-column")).toBe(true);
    expect(line()!.classList.contains("is-label-left")).toBe(true);
    expect(anchors()).toEqual([]);

    act(() => store.actions.mutate((doc) => { doc.layers.push(clip({ start: "after_voice" })); doc.layers[0]!.end = "with_voice" as never; }));
    expect(line()!.classList.contains("is-label-left")).toBe(false);
    expect(anchors()).toEqual(["main:end", "clip:start"]);
    for (const anchor of document.querySelectorAll<HTMLElement>("[data-timeline-anchor]")) {
      expect(Number.parseFloat(anchor.style.left)).toBeCloseTo(6_500 / 18_500 * 100, 5);
    }
  });

  it("shows every layer in full without a voice", () => {
    const layers = [text({ end: "with_voice" }), clip({ start: "after_voice", states: ["normal", "neutral"] })];
    const off = voiceDoc(layers);
    off.tts.enabled = false;
    const cases: Array<[AlertDocument, "normal" | "neutral", string[]]> = [
      [off, "normal", ["main", "clip"]],
      [voiceDoc(layers), "neutral", ["clip"]],
      [voiceDoc([text({ role: null, end: "with_voice" } as Partial<CompositionLayer>), layers[1]!]), "normal", ["main", "clip"]]
    ];
    for (const [doc, state, ids] of cases) {
      const store = createEditorStore({ doc });
      store.actions.setPreview({ state });
      const view = renderDashboard(<Timeline store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} />);
      expect(document.querySelector('[data-timeline-track="tts"]')).toBeNull();
      expect(line()).toBeNull();
      expect(anchors()).toEqual([]);
      for (const id of ids) near(visible(id), 0, 1, 1);
      expect(store.getSnapshot().doc).toEqual(doc);
      expect(store.getSnapshot().dirty).toBe(false);
      view.unmount();
    }
  });

  it("has no example voice when nothing would be spoken", () => {
    const layers = [text({ end: "with_voice" }), clip({ start: "after_voice" })];
    const doc = voiceDoc(layers);
    doc.tts.text = "{message}";
    const store = show(doc);
    act(() => store.actions.setPreview({ type: "channel.subscription.message" }));
    expect(line()).toBeNull();
    near(visible("clip"), 0, 1, 1);
    // Mit Vorlesen spricht der Resub, der Raid hat keine Nachricht.
    act(() => store.actions.mutate((next) => { next.tts.read_user_text = true; }));
    expect(line()).not.toBeNull();
    near(visible("clip"), 6_500, 18_500, 18_500);
    act(() => store.actions.setPreview({ type: "channel.raid" }));
    expect(line()).toBeNull();
    near(visible("clip"), 0, 1, 1);
    expect(store.getSnapshot().doc!.layers.map((layer) => [layer.start, layer.end])).toEqual([[undefined, "with_voice"], ["after_voice", undefined]]);
  });

  it("speaks {ai} only as the text of the AI", () => {
    // Wie auf dem Server: Der Platzhalter bleibt im Sprechtext leer, der KI-Text braucht einen Haupttext.
    const doc = voiceDoc([text(), clip({ start: "after_voice" })]);
    doc.tts.text = "{ai}";
    const store = show(doc);
    expect(line()).toBeNull();
    near(visible("clip"), 0, 1, 1);
    act(() => store.actions.mutate((next) => { next.ai.enabled = true; }));
    expect(line()).not.toBeNull();
    act(() => store.actions.mutate((next) => { next.layers = next.layers.filter((layer) => layer.id === "clip"); }));
    expect(line()).toBeNull();
    // Übriger Text um den leeren Platzhalter wird gesprochen.
    act(() => store.actions.mutate((next) => { next.tts.text = "Hallo {ai}"; }));
    expect(line()).not.toBeNull();
  });

  it("has no example voice for a blocked text", () => {
    const doc = voiceDoc([text(), clip({ start: "after_voice" })]);
    doc.tts.text = "Pfuiwort";
    show(doc, ["pfuiwort"]);
    expect(line()).toBeNull();
    near(visible("clip"), 0, 1, 1);
  });

  it("keeps animation bars inside the visibility bar", () => {
    // Spätes 1-s-Video, Ausblendung 4 s: Sie beginnt am Übergang. Der Eingang läge ganz hinter dem Ende.
    const store = show(voiceDoc([text(), clip({ start: "after_voice", media_id: 4, enter: fade(500, 3_000), exit: fade(4_000) })]));
    expect(readout()).toContain("sichtbar 7,5 s");
    near(visible("clip"), 6_500, 7_500, 7_500);
    near(span(bar("clip", "exit")), 6_500, 7_500, 7_500);
    const enter = span(bar("clip", "enter"))!;
    expect(enter[1]).toBeCloseTo(100, 5);
    expect((enter[1] - enter[0]) * 10).toBeCloseTo(8, 5);
    // Ziehen ändert die echten Werte: 200 von 1.000 px sind 1,5 s.
    const drag = (target: Element, dx: number): void => {
      const list = document.querySelector<HTMLElement>("[data-timeline]")!;
      act(() => { fireEvent.pointerDown(target, { pointerId: 1, clientX: 500 }); });
      act(() => { fireEvent.pointerMove(list, { pointerId: 1, clientX: 500 + dx }); fireEvent.pointerUp(list, { pointerId: 1 }); });
    };
    drag(bar("clip", "exit")!.querySelector(".timeline-end-handle")!, -200);
    drag(bar("clip", "enter")!, -200);
    const layer = store.getSnapshot().doc!.layers[1]!;
    expect(layer.exit).toEqual(fade(2_500));
    expect(layer.enter).toEqual(fade(500, 1_500));
  });

  it("splits the row when enter and exit overlap", () => {
    const store = show(voiceDoc([text({ enter: fade(500), exit: fade(500) }),
      clip({ start: "after_voice", media_id: 4, enter: fade(4_000), exit: fade(4_000) })]));
    expect(bar("clip", "enter")!.dataset.timelineLane).toBe("top");
    expect(bar("clip", "exit")!.dataset.timelineLane).toBe("bottom");
    expect(bar("main", "enter")!.dataset.timelineLane).toBeUndefined();
    expect(bar("main", "exit")!.dataset.timelineLane).toBeUndefined();
    act(() => store.actions.mutate((doc) => { doc.layers[1]!.enter = fade(300); doc.layers[1]!.exit = fade(300); }));
    expect(bar("clip", "enter")!.dataset.timelineLane).toBeUndefined();
    expect(bar("clip", "exit")!.dataset.timelineLane).toBeUndefined();
  });

  it("moves a resting playhead to the new end", () => {
    const store = show(voiceDoc([text(), clip({ start: "after_voice" })]));
    act(() => store.actions.setPreviewTime(18_000));
    act(() => store.actions.mutate((doc) => { doc.tts.enabled = false; }));
    expect(store.getTimeSnapshot()).toBe(12_000);
    expect(document.querySelector<HTMLElement>("[data-timeline-playhead]")!.style.left).toBe("100%");
  });
});
