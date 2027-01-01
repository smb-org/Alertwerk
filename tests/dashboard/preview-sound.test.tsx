import { act, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertEditor } from "../../src/dashboard/editor/AlertEditor";
import type { EditorMedia } from "../../src/dashboard/editor/preview";
import { createEditorStore } from "../../src/dashboard/editor/store";
import { clearToast, getToastSnapshot } from "../../src/dashboard/shell/toast";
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
      alertReloading={false} testSending={false}
      onSendTest={() => undefined} savedSceneSize={{ w: 1920, h: 1080 }} backgroundPending={false}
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

  describe("vom Browser blockiert", () => {
    /** Was der Browser ablehnt. */
    const refuse = (name: string, match: string): void => {
      vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
        started.push(this);
        return this.matches(match) ? Promise.reject(new DOMException("", name)) : Promise.resolve();
      });
    };
    const settle = () => act(async () => { for (let turn = 0; turn < 5; turn += 1) await Promise.resolve(); });
    beforeEach(() => clearToast());
    afterEach(() => clearToast());

    it.each([
      ["Sound ohne Stimme", "audio", () => quiet()],
      ["Video", "video", () => quiet({ sound_media_id: null, layers: [video("clip", 3, { audio: true })] })],
      // Ein Grund, eine Meldung.
      ["beides", "audio,video", () => quiet({ layers: [video("clip", 3, { audio: true })] })]
    ])("%s: sagt es einmal je Abspielen", async (_name, match, make) => {
      refuse("NotAllowedError", match);
      const { store, toggle } = editor(make());
      toggle();
      await settle();
      expect(getToastSnapshot()).toMatchObject({ kind: "hint",
        content: "Der Browser hat den Ton blockiert. Klick noch einmal auf „Abspielen“." });
      const shown = getToastSnapshot();
      act(() => store.actions.mutate((next) => { next.volume = 0.3; }));
      await settle();
      expect(getToastSnapshot()).toBe(shown);
      expect(store.getSnapshot().preview.playing).toBe(true);
      act(() => clearToast());
      toggle(); toggle();
      await settle();
      expect(getToastSnapshot()).not.toBeNull();
    });

    it("schweigt, wenn das eigene Anhalten den Start abbricht oder schon angehalten ist", async () => {
      refuse("AbortError", "audio,video");
      const first = editor(quiet());
      first.toggle();
      await settle();
      expect(getToastSnapshot()).toBeNull();
      first.view.unmount();
      refuse("NotAllowedError", "audio,video");
      const { toggle } = editor(quiet());
      toggle(); toggle();
      await settle();
      expect(getToastSnapshot()).toBeNull();
    });
  });

  it("keeps the sound running when the document changes", () => {
    const { store, toggle, frame } = editor(quiet({ layers: [main({ exit: { type: "fade", delay_ms: 0, duration_ms: 400 } })] }));
    toggle(); frame(0); frame(1_000);
    const [sound] = sounds();
    const seeks = vi.fn();
    Object.defineProperty(sound!, "currentTime", { configurable: true, get: () => 1, set: seeks });
    act(() => store.actions.mutate((next) => { next.volume = 0.3; }));
    // Ein Zug am Balken in der Zeitleiste.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.matches(".timeline-track-column") ? new DOMRect(100, 0, 800, 100) : new DOMRect(0, 0, 0, 0);
    });
    const list = document.querySelector<HTMLElement>("[data-timeline]")!;
    const handle = document.querySelector('[data-timeline-layer="main"][data-timeline-field="exit"] .timeline-end-handle')!;
    act(() => { fireEvent.pointerDown(handle, { pointerId: 1, clientX: 500 }); });
    act(() => { fireEvent.pointerMove(list, { pointerId: 1, clientX: 520 }); });
    frame(1_050);
    act(() => { fireEvent.pointerMove(list, { pointerId: 1, clientX: 540 }); fireEvent.pointerUp(list, { pointerId: 1 }); });
    expect(store.getSnapshot().doc!.layers[0]!.exit.duration_ms).toBe(800);
    expect(store.getSnapshot().preview.playing).toBe(true);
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

  // Werte, bei denen `playhead + frameTime - frameTime` durch Rundung unter `playhead` liegt.
  it.each([[1_033.3, 20_016.7], [1_016.7, 54_321.3], [1_316.7, 33_333.3]])(
    "does not take rounding for a new round when the clock restarts at %s ms", (playhead, frameTime) => {
      expect(playhead + frameTime - frameTime).toBeLessThan(playhead);
      const { store, toggle, frame } = editor(quiet());
      toggle(); frame(0); frame(playhead);
      const [sound] = sounds();
      // Eine andere Länge startet die Uhr der Zeitleiste am Abspielkopf neu.
      act(() => store.actions.mutate((next) => { next.duration.min_ms = 9_000; next.duration.max_ms = 9_000; }));
      frame(frameTime);
      expect(store.getTimeSnapshot()).toBe(playhead);
      frame(frameTime + 16.7);
      expect(store.getTimeSnapshot()).toBeCloseTo(playhead + 16.7, 5);
      expect(sounds()).toEqual([sound]);
      expect(playing.has(sound!)).toBe(true);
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
      alertReloading={false} testSending={false}
      onSendTest={() => undefined} savedSceneSize={{ w: 1920, h: 1080 }} backgroundPending={false}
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

  describe("video that ends with the voice", () => {
    /** Die Stimme endet bei 5 s, die Szene bei 13 s. */
    const ending = () => editor(doc([main(), video("film", 20, { end: "with_voice", audio: true } as Partial<CompositionLayer>),
      video("spaet", 20, { start: "after_voice" })]));

    it("stops and mutes it at the end of its layer", () => {
      const { store, toggle, frame, clip, shown } = ending();
      toggle(); frame(0); frame(4_900);
      expect(playing).toContain(clip("film"));
      expect(clip("film").muted).toBe(false);
      frame(7_000);
      expect(shown()).toEqual(["main", "spaet"]);
      expect(playing).not.toContain(clip("film"));
      expect(clip("film").muted).toBe(true);
      expect(playing).toContain(clip("spaet"));
      // Eine Änderung am Dokument startet es nicht wieder.
      const plays = started.filter((element) => element === clip("film")).length;
      act(() => store.actions.mutate((next) => { next.volume = 0.3; }));
      frame(7_100);
      expect(started.filter((element) => element === clip("film"))).toHaveLength(plays);
    });

    it("does not play it when the preview starts or seeks behind its end", () => {
      const { store, toggle, frame, clip } = ending();
      act(() => store.actions.setPreviewTime(7_000));
      expect(clip("film").muted).toBe(true);
      toggle(); frame(0); frame(100);
      expect(started).not.toContain(clip("film"));
      expect(playing).toContain(clip("spaet"));
      act(() => store.actions.mutate((next) => { next.volume = 0.3; }));
      expect(started).not.toContain(clip("film"));
      act(() => store.actions.setPreviewTime(1_000));
      expect(playing).toContain(clip("film"));
      act(() => store.actions.setPreviewTime(8_000));
      expect(playing).not.toContain(clip("film"));
      expect(clip("film").muted).toBe(true);
    });

    it("puts it at its place when the playhead goes back into its window", () => {
      const { store, toggle, frame, clip } = ending();
      toggle(); frame(0); frame(7_000);
      expect(playing).not.toContain(clip("film"));
      clip("film").currentTime = 5.01;
      act(() => store.actions.setPreviewTime(2_000));
      expect(clip("film").currentTime).toBe(2);
      expect(playing).toContain(clip("film"));
      expect(clip("film").muted).toBe(false);
    });

    it("follows a change of the end while playing", () => {
      const { store, toggle, frame, clip } = ending();
      toggle(); frame(0); frame(7_000);
      expect(playing).not.toContain(clip("film"));
      clip("film").currentTime = 5.01;
      act(() => store.actions.mutate((next) => { delete next.layers[1]!.end; }));
      expect(clip("film").currentTime).toBeCloseTo(store.getTimeSnapshot() / 1_000, 5);
      expect(playing).toContain(clip("film"));
      expect(clip("film").muted).toBe(false);
      act(() => store.actions.mutate((next) => { next.layers[1]!.end = "with_voice" as never; }));
      expect(playing).not.toContain(clip("film"));
      expect(clip("film").muted).toBe(true);
    });

    it("leaves a video that runs to the end of the scene alone", () => {
      const { store, toggle, frame, clip } = editor(doc([main(), video("film", 20, { audio: true } as Partial<CompositionLayer>),
        video("spaet", 20, { start: "after_voice" })]));
      toggle(); frame(0); frame(12_900);
      expect(playing).toContain(clip("film"));
      toggle();
      act(() => store.actions.setPreviewTime(13_000));
      expect(clip("film").muted).toBe(false);
    });
  });

  describe("Ablauf nach tts.order", () => {
    type Order = NonNullable<AlertDocument["tts"]["order"]>;
    const RESUB = "channel.subscription.message";
    const loud = (id: string, mediaId: number, patch: Partial<CompositionLayer> = {}) =>
      video(id, mediaId, { audio: true, ...patch } as Partial<CompositionLayer>);
    /** Ansage 2 s, Nachricht 3 s. Das Video zählt höchstens die feste Dauer von 8 s. */
    function ordered(announcement: Order["announcement"], message: Order["message"], layers = [main(), loud("film", 20)],
      patch: Partial<AlertDocument> = {}) {
      const value = doc(layers, patch);
      value.tts = { ...value.tts, read_user_text: true, order: { announcement, message } };
      // Die Videos sind bereit, sonst hielte die Startreserve die Uhr an.
      vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(4);
      const view = editor(value);
      act(() => view.store.actions.setPreview({ type: RESUB }));
      return view;
    }
    const press = (key: string, shiftKey = false) =>
      act(() => { fireEvent.keyDown(document.querySelector("[data-timeline-playhead]")!, { key, shiftKey }); });

    // Nr. 3: Ansage 0 bis 2 s, Video 2 bis 10 s, Nachricht 10 bis 13 s, Ende 15 s.
    describe("Video nach der Ansage (Nr. 3)", () => {
      it("startet beim Abspielen nach der Ansage von vorn", () => {
        const { toggle, frame, clip, shown } = ordered("before", "after");
        const film = clip("film");
        toggle(); frame(0); frame(1_900);
        expect(shown()).toEqual(["main"]);
        expect([film.muted, playing.has(film), film.currentTime]).toEqual([true, false, 0]);
        frame(2_050);
        expect(shown()).toEqual(["film", "main"]);
        expect([film.muted, playing.has(film), film.currentTime]).toEqual([false, true, 0]);
      });

      it("steht beim Vorspulen und mit den Pfeiltasten an derselben Stelle", () => {
        const { store, clip, shown } = ordered("before", "after");
        const film = clip("film");
        // Bei 0 zeigt der Editor zum Bearbeiten alles.
        expect(shown()).toEqual(["film", "main"]);
        press("ArrowRight");
        expect(store.getTimeSnapshot()).toBe(50);
        expect([shown(), film.muted, film.currentTime]).toEqual([["main"], true, 0]);
        act(() => store.actions.setPreviewTime(5_000));
        expect([shown(), film.muted, film.currentTime]).toEqual([["film", "main"], false, 3]);
        act(() => store.actions.setPreviewTime(1_950));
        expect([shown(), film.muted, film.currentTime]).toEqual([["main"], true, 0]);
        press("ArrowRight");
        expect([shown(), film.muted, film.currentTime]).toEqual([["film", "main"], false, 0]);
        press("Home");
        expect(shown()).toEqual(["film", "main"]);
        expect(playing.size).toBe(0);
      });

      it("hält das Video in jeder Runde wieder zurück", () => {
        const { store, toggle, frame, clip, shown } = ordered("before", "after");
        const film = clip("film");
        act(() => store.actions.setPreview({ loop: true }));
        toggle(); frame(0); frame(3_000);
        film.currentTime = 1;
        expect(playing.has(film)).toBe(true);
        act(() => { vi.advanceTimersByTime(15_000); });
        expect(store.getTimeSnapshot()).toBe(0);
        expect([shown(), film.muted, playing.has(film), film.currentTime]).toEqual([["main"], true, false, 0]);
        frame(3_000); frame(5_100);
        expect([shown(), film.muted, playing.has(film), film.currentTime]).toEqual([["film", "main"], false, true, 0]);
      });

      it("wartet mit dem Start der Uhr nicht auf das zurückgehaltene Video", () => {
        const { store, toggle, clip } = ordered("before", "after");
        Object.defineProperty(clip("film"), "readyState", { configurable: true, get: () => 1 });
        toggle();
        expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
        expect(playing.size).toBe(0);
      });
    });

    // Nr. 9: Video 0 bis 8 s, Ansage 8 bis 10 s, Nachricht 10 bis 13 s, Ende 15 s.
    describe("Stimme nach dem Video (Nr. 9)", () => {
      it("lässt das letzte Bild stumm stehen", () => {
        const { toggle, frame, clip, shown } = ordered("after", "after");
        const film = clip("film");
        toggle(); frame(0); frame(7_900);
        expect([film.muted, playing.has(film)]).toEqual([false, true]);
        frame(8_050);
        expect([shown(), film.muted, playing.has(film), film.currentTime]).toEqual([["film", "main"], true, false, 8]);
        frame(12_000);
        expect([shown(), film.muted, playing.has(film), film.currentTime]).toEqual([["film", "main"], true, false, 8]);
      });

      it("bleibt beim Vorspulen und mit den Pfeiltasten am letzten Bild und kommt beim Zurückspulen wieder", () => {
        const { store, toggle, clip, shown } = ordered("after", "after");
        const film = clip("film");
        act(() => store.actions.setPreviewTime(12_000));
        expect([shown(), film.muted, film.currentTime]).toEqual([["film", "main"], true, 8]);
        press("ArrowRight", true);
        expect([film.muted, film.currentTime]).toEqual([true, 8]);
        // Abspielen hinter dem Ende startet es nicht.
        toggle();
        expect([playing.has(film), film.currentTime]).toEqual([false, 8]);
        toggle();
        act(() => store.actions.setPreviewTime(5_000));
        expect([film.muted, film.currentTime]).toEqual([false, 5]);
        toggle();
        expect([playing.has(film), film.muted]).toEqual([true, false]);
      });

      it("spielt in der nächsten Runde wieder mit Bild und Ton", () => {
        const { store, toggle, frame, clip } = ordered("after", "after");
        const film = clip("film");
        act(() => store.actions.setPreview({ loop: true }));
        toggle(); frame(0); frame(9_000);
        expect(playing.has(film)).toBe(false);
        act(() => { vi.advanceTimersByTime(15_000); });
        expect(store.getTimeSnapshot()).toBe(0);
        expect([film.muted, playing.has(film), film.currentTime]).toEqual([false, true, 0]);
      });

      it("lässt ein wiederholtes Video stumm weiterlaufen", () => {
        const { store, toggle, frame, clip } = ordered("after", "after", [main(), loud("film", 3, { loop: true } as Partial<CompositionLayer>)]);
        const film = clip("film");
        toggle(); frame(0); frame(7_900);
        expect(film.muted).toBe(false);
        frame(8_100);
        expect([film.muted, playing.has(film)]).toEqual([true, true]);
        toggle();
        act(() => store.actions.setPreviewTime(10_000));
        expect([film.muted, film.currentTime]).toEqual([true, 1]);
      });

      it("hält ein kürzeres Video neben einem längeren an seinem eigenen Ende an", () => {
        const { toggle, frame, clip } = ordered("after", "after", [main(), loud("film", 3), video("lang", 20)]);
        toggle(); frame(0); frame(4_000);
        expect([clip("film").muted, playing.has(clip("film")), clip("film").currentTime]).toEqual([true, false, 3]);
        expect(playing.has(clip("lang"))).toBe(true);
      });
    });

    it("hält die Uhr an, bis ein sofort startendes Video ohne Zuschnitt bereit ist, höchstens 2 s", () => {
      const { store, toggle, frame, clip } = ordered("after", "after");
      const film = clip("film");
      let ready = 1;
      Object.defineProperty(film, "readyState", { configurable: true, get: () => ready });
      toggle(); frame(0); frame(1_000);
      expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: true });
      expect([store.getTimeSnapshot(), playing.has(film)]).toEqual([0, false]);
      ready = 4;
      act(() => { film.dispatchEvent(new Event("canplay")); });
      expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
      expect(playing.has(film)).toBe(true);
      toggle();
      ready = 1;
      toggle();
      act(() => { vi.advanceTimersByTime(1_990); });
      expect(store.getSnapshot().preview.waiting).toBe(true);
      act(() => { vi.advanceTimersByTime(20); });
      expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
    });

    it("lässt Uhr und Sound bei einem neuen Ablauf weiterlaufen", () => {
      const { store, toggle, frame, clip } = ordered("after", "after", undefined, { sound_media_id: 9 });
      const film = clip("film");
      const change = (announcement: Order["announcement"], message: Order["message"]) =>
        act(() => store.actions.mutate((next) => { next.tts.order = { announcement, message }; }));
      toggle(); frame(0); frame(1_000);
      const [sound] = sounds();
      film.currentTime = 1;
      // Der Sound dauert 4 s, danach spricht die Ansage: Das Video wartet bis 6 s.
      change("before", "after");
      expect(store.getTimeSnapshot()).toBe(1_000);
      expect([film.muted, playing.has(film), film.currentTime]).toEqual([true, false, 0]);
      frame(1_000); frame(1_100);
      expect(store.getTimeSnapshot()).toBe(1_100);
      change("with", "after");
      expect(film.currentTime).toBeCloseTo(1.1, 5);
      expect([film.muted, playing.has(film)]).toEqual([false, true]);
      expect(sounds()).toEqual([sound]);
      expect(playing.has(sound!)).toBe(true);
    });
  });

  it("leaves neither sound nor timers behind when it is removed while playing", () => {
    const alert = quiet({ layers: [main(), video("sofort", 20)], duration: { mode: "fixed", min_ms: 3_000, max_ms: 3_000, exact: true } });
    const { store, view, toggle, frame, clip } = editor(alert);
    act(() => store.actions.setPreview({ loop: true }));
    toggle(); frame(0); frame(1_000);
    const [sound] = sounds();
    const film = clip("sofort");
    expect(playing).toEqual(new Set([sound, film]));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    const before = started.length;
    view.unmount();
    expect(playing.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    act(() => { vi.advanceTimersByTime(20_000); });
    act(() => store.actions.setPreviewTime(0));
    expect(started).toHaveLength(before);
  });

  it("switches the sound off and on again at the playhead", () => {
    const { store, toggle, frame } = editor(quiet());
    const button = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>("[data-preview-sound]")!;
    toggle(); frame(0); frame(1_000);
    act(() => { button().click(); });
    expect(playing.size).toBe(0);
    expect(store.getSnapshot().preview.playing).toBe(true);
    frame(1_100); frame(2_100);
    expect(sounds()).toHaveLength(1);
    const at = store.getTimeSnapshot();
    expect(at).toBeGreaterThan(1_500);
    act(() => { button().click(); });
    expect(sounds()).toHaveLength(2);
    expect(sounds()[1]!.currentTime).toBeCloseTo(at / 1_000, 5);
    expect([...playing]).toEqual([sounds()[1]]);
  });

  it("stops at the playhead when an arrow key moves it", () => {
    const { store, toggle, frame, clip } = editor(quiet({ layers: [main(), video("sofort", 20)] }));
    toggle(); frame(0); frame(1_000);
    expect(playing.size).toBe(2);
    act(() => { fireEvent.keyDown(document.querySelector("[data-timeline-playhead]")!, { key: "ArrowRight" }); });
    expect(store.getSnapshot().preview.playing).toBe(false);
    expect(store.getTimeSnapshot()).toBe(1_050);
    expect(playing.size).toBe(0);
    expect(clip("sofort").currentTime).toBeCloseTo(1.05, 5);
    frame(3_000);
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(store.getTimeSnapshot()).toBe(1_050);
    expect(started).toHaveLength(2);
  });

  it("does not start an ended video again when the document changes", () => {
    const { store, toggle, frame, clip } = editor(quiet({ layers: [main(), video("film", 3)] }), false);
    toggle(); frame(0); frame(2_900);
    // Die Datei endet etwas früher als ihre gespeicherte Länge.
    const film = clip("film");
    playing.delete(film);
    Object.defineProperty(film, "ended", { configurable: true, get: () => true });
    film.currentTime = 2.9;
    act(() => store.actions.mutate((next) => { next.volume = 0.3; }));
    expect(playing).not.toContain(film);
    expect(film.currentTime).toBe(2.9);
    // Mit Wiederholung läuft es weiter, auch wenn der Browser noch das alte Ende meldet.
    act(() => store.actions.mutate((next) => { (next.layers[1] as { loop: boolean }).loop = true; }));
    expect(playing).toContain(film);
  });

  it("moves an untrimmed video when its repetition is switched", () => {
    const { store, toggle, frame, clip } = editor(quiet({ layers: [main(), video("film", 3), video("andere", 20)] }), false);
    const repeat = (loop: boolean) => act(() => store.actions.mutate((next) => { (next.layers[1] as { loop: boolean }).loop = loop; }));
    // Im Stillstand: Das 3-s-Video steht bei 5 s auf 2 s, ohne Wiederholung an seinem Ende.
    act(() => store.actions.setPreviewTime(5_000));
    expect(clip("film").currentTime).toBe(3);
    repeat(true);
    expect(clip("film").currentTime).toBe(2);
    repeat(false);
    expect(clip("film").currentTime).toBe(3);

    toggle(); frame(0);
    expect(playing).not.toContain(clip("film"));
    clip("andere").currentTime = 1.23;
    repeat(true);
    expect(clip("film").currentTime).toBeCloseTo(2, 5);
    expect(playing).toContain(clip("film"));
    repeat(false);
    expect(clip("film").currentTime).toBe(3);
    expect(playing).not.toContain(clip("film"));
    expect(clip("andere").currentTime).toBe(1.23);
  });
});
