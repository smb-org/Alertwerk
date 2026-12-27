import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertEditor } from "../../src/dashboard/editor/AlertEditor";
import { previewSpeech, resolveTimedScene, voiceKey, type EditorVoiceInput, type VoiceAudios } from "../../src/dashboard/editor/preview";
import { VOICE_WAIT_MS } from "../../src/dashboard/editor/preview-voice";
import { createEditorStore } from "../../src/dashboard/editor/store";
import { getToastSnapshot } from "../../src/dashboard/shell/toast";
import type { AlertDocument, VoiceOrder } from "../../src/shared/types";
import { sceneAlert } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

const RESUB = "channel.subscription.message";
const size = { w: 1920, h: 1080 };

/** Spricht „Mara ist da!“ und beim Resub die Nachricht „Hallo zusammen!“. */
function voiceDoc(order?: VoiceOrder, tts: Partial<AlertDocument["tts"]> = {}): AlertDocument {
  const { doc } = sceneAlert();
  return { ...doc, volume: 0.4, tts: { ...doc.tts, enabled: true, read_user_text: true, ...(order ? { order } : {}), ...tts } };
}

describe("Sprechtext der Vorschau", () => {
  const input = (patch: Partial<EditorVoiceInput> = {}): EditorVoiceInput => ({ type: RESUB, state: "normal", blockTerms: [], ...patch });
  const speech = (doc: AlertDocument, patch: Partial<EditorVoiceInput> = {}) => {
    const all = input(patch);
    return previewSpeech(resolveTimedScene(doc, [], size, { type: all.type, state: all.state, media: null, extreme: all.extreme },
      all.blockTerms, all.audios), doc, all);
  };
  const texts = (doc: AlertDocument, patch: Partial<EditorVoiceInput> = {}) => speech(doc, patch).parts.map(({ text }) => text);

  it("teilt wie der Stream: getrennt nach Stelle, an derselben Stelle und ohne Ablauf ein Audio", () => {
    expect(texts(voiceDoc({ announcement: "before", message: "after" }))).toEqual(["Mara ist da!", "Hallo zusammen!"]);
    expect(texts(voiceDoc({ announcement: "after", message: "with" }))).toEqual(["Hallo zusammen!", "Mara ist da!"]);
    expect(texts(voiceDoc({ announcement: "after", message: "after" }))).toEqual(["Mara ist da! Hallo zusammen!"]);
    expect(texts(voiceDoc())).toEqual(["Mara ist da! Hallo zusammen!"]);
    expect(speech(voiceDoc(undefined, { voice: "de-DE-Neural2-D" })).parts[0]!.voice).toBe("de-DE-Neural2-D");
  });

  it("bleibt still ohne Sprachausgabe und ohne Namen und meldet nur die Text-Richtlinie", () => {
    for (const order of [undefined, { announcement: "before", message: "after" } as const]) {
      expect(speech(voiceDoc(order, { enabled: false }))).toEqual({ parts: [], rejected: false });
      expect(speech(voiceDoc(order), { state: "neutral" })).toEqual({ parts: [], rejected: false });
      expect(speech(voiceDoc(order), { blockTerms: ["ist da"] })).toEqual({ parts: [], rejected: true });
    }
    // Fällt nur die Nachricht durch, spricht wie im Stream die Ansage allein.
    expect(texts(voiceDoc({ announcement: "before", message: "after" }), { blockTerms: ["zusammen"] })).toEqual(["Mara ist da!"]);
  });

  it("behandelt einen leeren Sprechtext als „nichts zu sagen“", () => {
    const onlyMessage = { text: "{message}", read_user_text: false };
    expect(speech(voiceDoc(undefined, onlyMessage))).toEqual({ parts: [], rejected: false });
    expect(speech(voiceDoc({ announcement: "before", message: "after" }, onlyMessage))).toEqual({ parts: [], rejected: false });
    expect(speech(voiceDoc(undefined, { ...onlyMessage, read_user_text: true }), { blockTerms: ["zusammen"] })).toEqual({ parts: [], rejected: true });
  });

  it("spricht mit „Extremwerte“, was zu sehen ist, höchstens 200 Zeichen", () => {
    const [text] = texts(voiceDoc(), { extreme: true });
    expect(text).toMatch(/^Superlanger_Anzeigename_X ist da! Eine sehr lange Nachricht/u);
    expect(text!.length).toBeLessThanOrEqual(200);
  });

  it("rechnet mit den echten Längen und teilt ein gemeinsames Audio nach der Textlänge", () => {
    const audios = (...entries: Array<[string, number]>): VoiceAudios => new Map(entries.map(([text, ms]) =>
      [voiceKey("de-DE-Neural2-B", text), { url: `/tts/${text}`, ms }]));
    const apart = speech(voiceDoc({ announcement: "before", message: "after" }), { audios: audios(["Mara ist da!", 1_200], ["Hallo zusammen!", 1_700]) });
    expect(apart.parts.map(({ span }) => span)).toEqual([{ startMs: 0, endMs: 1_200 }, { startMs: 1_200, endMs: 2_900 }]);
    const joined = speech(voiceDoc({ announcement: "after", message: "after" }), { audios: audios(["Mara ist da! Hallo zusammen!", 2_701]) });
    expect(joined.parts.map(({ span }) => span)).toEqual([{ startMs: 0, endMs: 2_701 }]);
    // Unbekannter Text: weiter die angenommene Länge.
    expect(speech(voiceDoc(), { audios: audios(["Mara ist da!", 1_200]) }).parts[0]).toMatchObject({ audio: null, span: { startMs: 0, endMs: 5_000 } });
  });
});

describe("Stimme beim Abspielen", () => {
  let frames: FrameRequestCallback[] = [];
  let playing = new Set<HTMLMediaElement>();
  let started: Array<{ url: string; at: number; volume: number }> = [];
  let calls: Array<{ text: string; voice: string; reply: (status: number, body: unknown) => Promise<void> }> = [];
  let now = 0;
  let released: HTMLMediaElement[] = [];
  let loaded = new Map<string, HTMLMediaElement>();
  /** Dateien, die noch laden. */
  let slow = new Set<string>();
  let refuse: string | null = null;

  beforeEach(() => {
    frames = []; playing = new Set(); started = []; calls = []; now = 0; slow = new Set(); refuse = null; released = []; loaded = new Map();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => new Promise<Response>((resolve) => {
      const body = JSON.parse(String(init.body)) as { text: string; voice: string };
      calls.push({ ...body, reply: async (status, answer) => {
        await act(async () => {
          resolve(Response.json(answer, { status }));
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
        });
      } });
    }));
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
      const url = this.getAttribute("src");
      // Ohne Datei: nur die Freigabe im Klick.
      if (!url) { released.push(this); return Promise.reject(new DOMException("", "AbortError")); }
      if (refuse) return Promise.reject(new DOMException("", refuse));
      playing.add(this);
      started.push({ url, at: this.currentTime, volume: this.volume });
      return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) { loaded.set(this.getAttribute("src")!, this); });
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockImplementation(function (this: HTMLMediaElement) {
      const url = this.getAttribute("src");
      return url && !slow.has(url) ? 4 : 0;
    });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { playing.delete(this); });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  function editor(doc = voiceDoc({ announcement: "before", message: "after" }), preview: { sound?: boolean; loop?: boolean } = {}, blockTerms: string[] = []) {
    const store = createEditorStore({ doc, box: { blockTerms } });
    store.actions.setPreview({ sound: true, type: RESUB, ...preview });
    const view = renderDashboard(<AlertEditor store={store} media={[]} voices={[]} channelId="fixture" onClose={() => undefined}
      onOpenScene={() => undefined} onPreviewTypeChange={() => undefined} onReloadAlert={() => undefined}
      onReloadConfig={() => undefined} alertReloading={false} configReloading={false} testSending={false}
      onSendTest={() => undefined} savedSceneSize={size} sceneSizeDraft={false} backgroundPending={false}
      onBackgroundChange={() => undefined} />);
    return { store, view,
      toggle: () => act(() => { document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click(); }),
      /** Lässt die Uhr um `ms` weiterlaufen. */
      run: (ms: number) => {
        act(() => { for (const callback of frames.splice(0)) callback(now); });
        now += ms;
        act(() => { for (const callback of frames.splice(0)) callback(now); });
      } };
  }
  const audio = (url: string, ms: number) => ({ url, ms, cache_hit: false });
  const heard = (): string[] => started.map(({ url }) => url);
  const audible = (): Array<string | null> => [...playing].map((element) => element.getAttribute("src"));
  const status = (): string | null => document.querySelector("[data-timeline-voice-status]")!.textContent;
  const labels = (): Array<string | null> => [...document.querySelectorAll(".timeline-voice-label")].map((label) => label.textContent);
  const answerBoth = async (): Promise<void> => {
    await calls[0]!.reply(200, audio("/tts/a", 1_000));
    await calls[1]!.reply(200, audio("/tts/b", 1_500));
  };

  it("wartet auf beide Teile, spielt sie nacheinander und zeigt die echten Längen", async () => {
    const { store, toggle, run } = editor();
    expect(labels()).toEqual(["Ansage · 2,0 s", "Nachricht · 3,0 s"]);
    toggle();
    expect(calls.map(({ text, voice }) => [text, voice])).toEqual([["Mara ist da!", "de-DE-Neural2-B"], ["Hallo zusammen!", "de-DE-Neural2-B"]]);
    expect(status()).toBe("Stimme wird geladen …");
    await calls[0]!.reply(200, audio("/tts/a", 1_000));
    expect(store.getSnapshot().preview.waiting).toBe(true);
    expect(heard()).toEqual([]);
    await calls[1]!.reply(200, audio("/tts/b", 1_500));
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
    expect(status()).toBe("");
    expect(labels()).toEqual(["Ansage · 1,0 s", "Nachricht · 1,5 s"]);
    expect(started).toEqual([{ url: "/tts/a", at: 0, volume: 0.4 }]);
    run(990);
    expect(audible()).toEqual(["/tts/a"]);
    run(20);
    expect(audible()).toEqual(["/tts/b"]);
    expect(heard()).toEqual(["/tts/a", "/tts/b"]);
    expect(getToastSnapshot()).toBeNull();
  });

  it("holt dieselben Texte nie zweimal: erneutes Abspielen, Schleife, zurückgenommene Änderung", async () => {
    const { store, toggle, run } = editor(undefined, { loop: true });
    toggle();
    await answerBoth();
    act(() => { vi.advanceTimersByTime(4_600); });
    expect(heard()).toEqual(["/tts/a", "/tts/a"]);
    run(1_100);
    toggle();
    expect(playing.size).toBe(0);
    act(() => store.actions.setPreviewTime(0));
    toggle();
    expect(store.getSnapshot().preview.waiting).toBe(false);
    toggle();
    act(() => store.actions.mutate((doc) => { doc.tts.text = "Anders"; }));
    expect(labels()).toEqual(["Ansage · 2,0 s", "Nachricht · 1,5 s"]);
    act(() => { store.actions.undo(); });
    expect(labels()).toEqual(["Ansage · 1,0 s", "Nachricht · 1,5 s"]);
    toggle();
    expect(calls).toHaveLength(2);
  });

  it("ruft ohne Ton und ohne Sprachausgabe nichts auf und nichts beim Tippen", () => {
    const { store, toggle } = editor(undefined, { sound: false });
    toggle();
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
    toggle();
    act(() => store.actions.setPreview({ sound: true }));
    act(() => store.actions.mutate((doc) => { doc.tts.text = "Getippt"; }));
    act(() => store.actions.mutate((doc) => { doc.tts.enabled = false; }));
    toggle();
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
    expect(calls).toEqual([]);
    expect(getToastSnapshot()).toBeNull();
  });

  it("setzt an der Stelle des Abspielkopfs ein, Ton aus und Anhalten beenden die Stimme", async () => {
    const { store, toggle } = editor();
    act(() => store.actions.setPreviewTime(400));
    toggle();
    await answerBoth();
    expect(started).toMatchObject([{ url: "/tts/a", at: 0.4 }]);
    act(() => store.actions.setPreview({ sound: false }));
    expect(playing.size).toBe(0);
    act(() => store.actions.setPreview({ sound: true }));
    expect(audible()).toEqual(["/tts/a"]);
    toggle();
    expect(playing.size).toBe(0);
    act(() => store.actions.setPreviewTime(1_600));
    toggle();
    expect(started.at(-1)).toMatchObject({ url: "/tts/b", at: 0.6 });
    expect(calls).toHaveLength(2);
  });

  it("spielt nach Anhalten, Schließen und Textwechsel keine veraltete Antwort", async () => {
    const { store, toggle, view } = editor();
    toggle(); toggle();
    await answerBoth();
    expect(heard()).toEqual([]);
    // Geholt ist geholt: Das nächste Abspielen nutzt die Antwort.
    toggle();
    expect(heard()).toEqual(["/tts/a"]);
    toggle();
    act(() => store.actions.mutate((doc) => { doc.tts.text = "Neu"; }));
    toggle();
    expect(calls.map(({ text }) => text)).toEqual(["Mara ist da!", "Hallo zusammen!", "Neu"]);
    // Beim Warten weitergetippt: Der halbe Text wird nicht geholt, die Vorschau läuft ohne ihn los.
    act(() => store.actions.mutate((doc) => { doc.tts.text = "Neuer Te"; }));
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
    await calls[2]!.reply(200, audio("/tts/neu", 900));
    expect(heard()).not.toContain("/tts/neu");
    expect(calls).toHaveLength(3);
    toggle(); toggle();
    expect(calls[3]!.text).toBe("Neuer Te");
    view.unmount();
    await calls[3]!.reply(500, { error: "voice_preview_failed" });
    expect(getToastSnapshot()).toBeNull();
    expect(playing.size).toBe(0);
  });

  it("holt einen geänderten Text in der Schleife erst, wenn er ruht", async () => {
    const { store, toggle } = editor(voiceDoc(), { loop: true });
    toggle();
    await calls[0]!.reply(200, audio("/tts/a", 1_000));
    act(() => { vi.advanceTimersByTime(3_500); });
    act(() => store.actions.mutate((doc) => { doc.tts.text = "Halb"; }));
    // Der Durchlauf beginnt gleich nach dem Tippen: stumm.
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(calls).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(12_000); });
    expect(calls.map(({ text }) => text)).toEqual(["Mara ist da! Hallo zusammen!", "Halb Hallo zusammen!"]);
  });

  it.each([
    [429, "rate_limited", "Zu viele neue Texte in kurzer Zeit. Bitte warte eine Minute."],
    [400, "voice_policy_rejected", "Der Text enthält einen Sperrbegriff oder einen Link."],
    [403, "forbidden", "Du hast keinen Zugriff auf diesen Kanal."],
    [502, "voice_preview_failed", "Sie ließ sich nicht erzeugen."]
  ])("läuft bei %i %s stumm weiter und nennt den Grund einmal", async (code, error, reason) => {
    const { store, toggle } = editor(voiceDoc(), { loop: true });
    toggle();
    await calls[0]!.reply(code, { error });
    expect(getToastSnapshot()).toMatchObject({ kind: "hint", content: `Stimme fehlt in der Vorschau: ${reason}` });
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
    expect(labels()).toEqual(["Beispielstimme · 5,0 s"]);
    const shown = getToastSnapshot();
    act(() => { vi.advanceTimersByTime(9_000); });
    expect(getToastSnapshot()).toBe(shown);
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(getToastSnapshot()).toBeNull();
    expect(calls).toHaveLength(1);
    toggle(); toggle();
    expect(calls).toHaveLength(2);
  });

  it("nennt einen Sperrbegriff ohne Aufruf", () => {
    const { store, toggle } = editor(voiceDoc(), {}, ["ist da"]);
    toggle();
    expect(getToastSnapshot()?.content).toBe("Stimme fehlt in der Vorschau: Der Text enthält einen Sperrbegriff oder einen Link.");
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
    expect(calls).toEqual([]);
  });

  it("startet nach der Frist stumm; eine späte Antwort gilt erst danach", async () => {
    const { store, toggle } = editor(voiceDoc());
    toggle();
    act(() => { vi.advanceTimersByTime(VOICE_WAIT_MS); });
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
    expect(getToastSnapshot()?.content).toBe("Stimme fehlt in der Vorschau: Sie braucht gerade zu lange.");
    await calls[0]!.reply(200, audio("/tts/a", 1_000));
    expect(labels()).toEqual(["Beispielstimme · 5,0 s"]);
    expect(heard()).toEqual([]);
    toggle();
    expect(labels()).toEqual(["Beispielstimme · 1,0 s"]);
    toggle();
    expect(heard()).toEqual(["/tts/a"]);
    expect(calls).toHaveLength(1);
  });

  it("holt eine Stimme neu, deren Datei sich nicht laden ließ", async () => {
    const { toggle } = editor(voiceDoc());
    toggle();
    await calls[0]!.reply(200, audio("/tts/a", 1_000));
    const [element] = [...playing];
    act(() => { element!.dispatchEvent(new Event("error")); });
    expect(getToastSnapshot()?.content).toBe("Stimme fehlt in der Vorschau: Sie ließ sich nicht laden.");
    toggle(); toggle();
    expect(calls).toHaveLength(2);
  });

  it("wartet, bis die Dateien spielbar sind, auch bei schon geholten Stimmen", async () => {
    const { store, toggle } = editor();
    slow = new Set(["/tts/a", "/tts/b"]);
    const ready = (url: string): void => act(() => { slow.delete(url); loaded.get(url)!.dispatchEvent(new Event("canplay")); });
    toggle();
    await answerBoth();
    expect(store.getSnapshot().preview).toMatchObject({ waiting: true, loadingVoice: true });
    ready("/tts/a");
    expect(store.getSnapshot().preview.waiting).toBe(true);
    ready("/tts/b");
    expect(store.getSnapshot().preview.waiting).toBe(false);
    expect(heard()).toEqual(["/tts/a"]);
    toggle();
    slow.add("/tts/a");
    toggle();
    expect(store.getSnapshot().preview.waiting).toBe(true);
    ready("/tts/a");
    expect(heard()).toEqual(["/tts/a", "/tts/a"]);
    expect(calls).toHaveLength(2);
  });

  it("zählt Holen und Laden in einer Frist und startet dann ohne den fehlenden Teil", async () => {
    const { store, toggle, run } = editor();
    slow = new Set(["/tts/a"]);
    toggle();
    act(() => { vi.advanceTimersByTime(4_000); });
    await answerBoth();
    act(() => { vi.advanceTimersByTime(VOICE_WAIT_MS - 4_001); });
    expect(store.getSnapshot().preview.waiting).toBe(true);
    act(() => { vi.advanceTimersByTime(1); });
    expect(store.getSnapshot().preview).toMatchObject({ playing: true, waiting: false });
    expect(getToastSnapshot()?.content).toBe("Stimme fehlt in der Vorschau: Sie braucht gerade zu lange.");
    expect(heard()).toEqual([]);
    run(1_100);
    expect(heard()).toEqual(["/tts/b"]);
  });

  it("gibt die Audioelemente im Klick auf Abspielen oder Ton frei und verwendet sie wieder", async () => {
    const { store, toggle } = editor(undefined, { sound: false });
    toggle();
    expect(released).toHaveLength(0);
    act(() => {
      store.actions.setPreview({ sound: true });
      // Noch im selben Aufruf, nicht erst in einem Effekt.
      expect(released).toHaveLength(2);
    });
    toggle(); toggle();
    await answerBoth();
    expect(released).toHaveLength(2);
    expect([...loaded.values()].every((element) => released.includes(element))).toBe(true);
  });

  it("meldet eine Ablehnung des Browsers, aber keinen Abbruch", async () => {
    const { toggle } = editor();
    refuse = "AbortError";
    toggle();
    await answerBoth();
    expect(getToastSnapshot()).toBeNull();
    toggle();
    refuse = "NotAllowedError";
    toggle();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(getToastSnapshot()?.content).toBe("Stimme fehlt in der Vorschau: Der Browser hat sie blockiert. Klick noch einmal auf „Abspielen“.");
    // Der nächste Klick gibt beide Elemente erneut frei.
    const play = vi.mocked(HTMLMediaElement.prototype.play);
    toggle();
    play.mockClear();
    refuse = null;
    toggle();
    expect(new Set(play.mock.contexts).size).toBe(2);
    expect(audible()).toEqual(["/tts/a"]);
  });

  it("meldet einen Ladefehler nach dem Anhalten nicht, holt die Stimme aber neu", async () => {
    const { toggle } = editor(voiceDoc());
    slow = new Set(["/tts/a"]);
    toggle();
    await calls[0]!.reply(200, audio("/tts/a", 1_000));
    toggle();
    act(() => { loaded.get("/tts/a")!.dispatchEvent(new Event("error")); });
    expect(getToastSnapshot()).toBeNull();
    toggle();
    expect(calls).toHaveLength(2);
  });

  it("startet die erste Ansage beim Schleifenwechsel nur einmal", async () => {
    const { toggle, run } = editor(undefined, { loop: true });
    toggle();
    await answerBoth();
    run(1_100);
    expect(heard()).toEqual(["/tts/a", "/tts/b"]);
    act(() => { vi.advanceTimersByTime(4_600); });
    expect(heard()).toEqual(["/tts/a", "/tts/b", "/tts/a"]);
  });
});
