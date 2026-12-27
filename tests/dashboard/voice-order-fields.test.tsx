import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Inspector } from "../../src/dashboard/editor/Inspector";
import type { EditorMedia } from "../../src/dashboard/editor/preview";
import { createEditorStore, type EditorStore } from "../../src/dashboard/editor/store";
import type { AlertDocument, CompositionLayer, TextLayer, VideoLayer, VoiceOrder } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

afterEach(cleanup);

const none = { type: "none", delay_ms: 0, duration_ms: 0 } as const;
const base = { x: 10, y: 10, w: 40, h: 20, z: 0, opacity: 1, enter: none, exit: none, states: ["normal"] as "normal"[] };
const video = (id = "v", patch: Partial<VideoLayer> = {}): VideoLayer =>
  ({ ...base, id, name: "Clip", type: "video", media_id: 3, audio: false, loop: false, fit: "cover", ...patch });
const text = (patch: Partial<TextLayer> = {}): TextLayer => ({ ...base, id: "t", name: "Text", type: "text", text: "{name} ist da", role: "main",
  font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle",
  max_lines: 2, bg: null, ...patch });
const media: EditorMedia[] = [{ id: 3, kind: "video", name: "Clip", mime: "video/webm", bytes: 1, duration_ms: 55_000, url: "/m/3" },
  { id: 4, kind: "video", name: "Kurz", mime: "video/webm", bytes: 1, duration_ms: 5_000, url: "/m/4" },
  { id: 5, kind: "image", name: "Bild", mime: "image/png", bytes: 1, duration_ms: null, url: "/m/5" }];

function makeDoc(layers: CompositionLayer[], order?: VoiceOrder, tts: Partial<AlertDocument["tts"]> = {}): AlertDocument {
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: true, ...tts, ...(order ? { order } : {}) },
    duration: { mode: "media", min_ms: 1_000, max_ms: 10_000 }, layers: structuredClone(layers) };
}

function setup(doc: AlertDocument): EditorStore {
  const store = createEditorStore();
  store.actions.setDocument(doc, "Alert", { id: 1, recordId: "r", revision: 1 });
  store.actions.setPanelTab("alert");
  renderDashboard(<Inspector store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} channelId="1234" />);
  return store;
}

const field = (name: string) => document.querySelector(`[data-property="${name}"]`) as unknown as HTMLSelectElement | null;
const announcement = () => field("tts.order.announcement")!;
const message = () => field("tts.order.message")!;
const choose = (select: HTMLSelectElement, value: string) => act(() => { fireEvent.change(select, { target: { value } }); });
const options = (select: HTMLSelectElement) => [...select.options].map((option) => [option.textContent, option.disabled]);
const settings = () => document.querySelector<HTMLElement>(".alert-voice-settings")!;
const after: VoiceOrder = { announcement: "after", message: "after" };

const SUMMARY = "Erst das Video, dann die Ansage, dann die Nachricht.";
const READ_HINT = "Nachricht: Wirkt nur, wenn die Nachricht vorgelesen wird.";
const NO_VIDEO = "Dieser Alert hat kein Video. Die Teile werden nacheinander gesprochen.";
const TOO_LONG = "Dieser Alert kann zu lang werden. Dann wird die Sprachausgabe am Ende abgeschnitten.";
const REMOVED = "Die Nachricht wird aus dem gesprochenen Text herausgenommen und einzeln vorgelesen.";
const HIDDEN_TEXT = "Der Haupttext ist nicht die ganze Zeit zu sehen, weil seine Ebene an der Sprachausgabe hängt.";
const OVER_SOUND = "Die Stimme spricht über den Ton des Videos.";
const LOCK_HINT = "Richtet sich nach Alert → Sprachausgabe.";

describe("Felder „Ansage“ und „Nachricht des Zuschauers“", () => {
  it("stehen mit drei Stellen unter dem Vorlesen und schreiben das Paar", () => {
    const store = setup(makeDoc([video(), text()]));
    expect(screen.getByRole("combobox", { name: "Ansage" })).toBe(announcement());
    expect(screen.getByRole("combobox", { name: "Nachricht des Zuschauers" })).toBe(message());
    expect(field("tts.read_user_text")!.compareDocumentPosition(announcement()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const select of [announcement(), message()]) {
      expect(options(select)).toEqual([["Vor dem Video", false], ["Zum Video", false], ["Nach dem Video", false]]);
      expect(select.value).toBe("with");
    }
    choose(announcement(), "after");
    choose(message(), "after");
    expect(store.getSnapshot().doc!.tts.order).toEqual(after);
    expect(announcement()).toHaveAccessibleDescription(SUMMARY);
    expect(message()).toHaveAccessibleDescription(SUMMARY);
    act(() => { store.actions.undo(); });
    expect([announcement().value, message().value]).toEqual(["after", "with"]);
    act(() => { store.actions.undo(); });
    expect(store.getSnapshot()).toMatchObject({ dirty: false, canUndo: false });
  });

  it("erscheinen nur mit Sprachausgabe", () => {
    const store = setup(makeDoc([video(), text()], after, { enabled: false }));
    expect(announcement()).toBeNull();
    act(() => store.actions.mutate((doc) => { doc.tts.enabled = true; }));
    expect(announcement().value).toBe("after");
  });

  it("lassen die Nachricht bedienbar, wenn sie nicht vorgelesen wird", () => {
    const store = setup(makeDoc([video(), text()], after, { read_user_text: false }));
    expect(message().disabled).toBe(false);
    expect(message()).toHaveAccessibleDescription(`Erst das Video, dann die Ansage. ${READ_HINT}`);
    expect(announcement()).toHaveAccessibleDescription("Erst das Video, dann die Ansage.");
    choose(message(), "before");
    expect(store.getSnapshot().doc!.tts.order).toEqual({ announcement: "after", message: "before" });
    act(() => { fireEvent.click(field("tts.read_user_text")!); });
    expect(settings().textContent).not.toContain(READ_HINT);
  });

  it("sind ohne Video gesperrt und zeigen das Gespeicherte", () => {
    const store = setup(makeDoc([text()], after));
    for (const select of [announcement(), message()]) {
      expect(select.disabled).toBe(true);
      expect(select.value).toBe("after");
      expect(select).toHaveAccessibleDescription(NO_VIDEO);
    }
    act(() => store.actions.mutate((doc) => { doc.layers.push(video()); }));
    expect(announcement().disabled).toBe(false);
    expect(store.getSnapshot().doc!.tts.order).toEqual(after);
  });

  it("zeigen „Gemischt“ nur bei gemischtem Bestand und nicht wählbar", () => {
    setup(makeDoc([video("a", { start: "after_voice" }), video("b"), text()]));
    for (const select of [announcement(), message()]) {
      expect(options(select)[0]).toEqual(["Gemischt", true]);
      expect(select.selectedOptions[0]!.textContent).toBe("Gemischt");
      expect(select).toHaveAccessibleDescription("Die Videos starten zu verschiedenen Zeiten.");
    }
    choose(announcement(), "before");
    expect([announcement().value, message().value]).toEqual(["before", "with"]);
    expect(options(announcement())).toHaveLength(3);
  });
});

describe("Hinweise zum Ablauf", () => {
  const long = { duration: { mode: "media" as const, min_ms: 1_000, max_ms: 50_000 } };
  it.each([
    [TOO_LONG, { ...makeDoc([video(), text()], after), ...long }, makeDoc([video(), text()], after)],
    [TOO_LONG, { ...makeDoc([video(), text()], after), ...long }, { ...makeDoc([video(), text()]), ...long }],
    [REMOVED, makeDoc([video(), text({ text: "{name}: {message}" })], after), makeDoc([video(), text()], after)],
    [REMOVED, makeDoc([video(), text({ text: "{message}" })], after),
      makeDoc([video(), text({ text: "{message}" })], after, { read_user_text: false })],
    [HIDDEN_TEXT, makeDoc([video(), text({ start: "after_voice" })], after), makeDoc([video(), text()], after)],
    [OVER_SOUND, makeDoc([video("v", { audio: true }), text()]), makeDoc([video("v", { audio: true }), text()], after)]
  ])("%s", (hint, shown, hidden) => {
    const store = setup(shown);
    expect(settings().textContent).toContain(hint);
    // Unter Feldern und Satz, damit sich die Felder nicht verschieben.
    const element = [...settings().querySelectorAll("p")].find((item) => item.textContent === hint)!;
    expect(message().compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => store.actions.setDocument(hidden, "Alert", { id: 1, recordId: "r", revision: 1 }));
    expect(settings().textContent).not.toContain(hint);
  });

  it("warnt auch, wenn schon die Beispielstimme abgeschnitten wird", () => {
    // Nur die Vorschau zeigt das lange Video: Die Liste selbst passt.
    const store = setup({ ...makeDoc([video("v", { media_id: 4, media_list: { ids: [4, 5] } }), text()], after),
      duration: { mode: "media", min_ms: 1_000, max_ms: 60_000 } });
    expect(settings().textContent).not.toContain(TOO_LONG);
    act(() => store.actions.setPreview({ media: { layerId: "v", mediaId: 3 } }));
    expect(settings().textContent).toContain(TOO_LONG);
  });
});

describe("Start und Ende am Video", () => {
  const select = (name: "start" | "end") => field(name)!;
  function open(layers: CompositionLayer[], order?: VoiceOrder, tts: Partial<AlertDocument["tts"]> = {}): EditorStore {
    const store = setup(makeDoc(layers, order, tts));
    act(() => store.actions.setSelectedLayer(layers[0]!.id));
    return store;
  }
  const shown = (name: "start" | "end") => select(name).selectedOptions[0]!.textContent;

  it.each([
    ["Sofort", {}, after], ["Sofort", { start: "after_voice" }, after],
    ["Nach der Ansage", {}, { announcement: "before", message: "after" }],
    ["Nach der Nachricht", { start: "after_voice" }, { announcement: "after", message: "before" }],
    ["Nach der Sprachausgabe", { start: "after_voice" }, undefined], ["Sofort", {}, undefined]
  ] as const)("zeigt gesperrt „%s“ (%o, %o)", (label, patch, order) => {
    const store = open([video("v", patch), text()], order);
    const stored = store.getSnapshot().doc;
    expect(select("start").disabled).toBe(true);
    expect(shown("start")).toBe(label);
    expect(select("start")).toHaveAccessibleDescription(LOCK_HINT);
    choose(select("start"), label === "Sofort" ? "after_voice" : "");
    expect(store.getSnapshot().doc).toBe(stored);
  });

  it("gibt das Ende nur bei „zum, zum“ frei", () => {
    const store = open([video("v", { end: "with_voice" }), text()]);
    expect([select("end").disabled, shown("end")]).toEqual([false, "Mit der Sprachausgabe"]);
    choose(select("end"), "");
    expect(store.getSnapshot().doc!.layers[0]).not.toHaveProperty("end");
    choose(announcement(), "after");
    expect([select("end").disabled, shown("end")]).toEqual([true, "Am Schluss"]);
  });

  it("bleibt auch ohne Sprachausgabe gesperrt, andere Ebenen behalten beides", () => {
    const store = open([video(), text()], undefined, { enabled: false });
    expect(select("start").disabled).toBe(true);
    expect(select("end").disabled).toBe(false);
    expect(select("start")).toHaveAccessibleDescription(`${LOCK_HINT} Die Sprachausgabe ist aus, die Einstellung wirkt erst mit ihr.`);
    act(() => store.actions.setSelectedLayer("t"));
    expect([select("start").disabled, select("end").disabled]).toEqual([false, false]);
    choose(select("start"), "after_voice");
    expect(store.getSnapshot().doc!.layers[1]!.start).toBe("after_voice");
  });
});

describe("Hinweis zur festen Dauer", () => {
  const LATE_HINT = "Zählt ab dem Ende der Sprachausgabe.";
  it.each([
    ["abgeleiteter Start am Video", [video("v", { start: "after_voice" }), text()], { announcement: "before", message: "after" }, false],
    ["andere späte Ebene", [video("v", { start: "after_voice" }), text({ start: "after_voice" })], { announcement: "before", message: "after" }, true],
    ["Nr. 1", [video("v", { start: "after_voice" }), text()], undefined, true]
  ] as const)("%s", (_name, layers, order, hint) => {
    setup({ ...makeDoc([...layers], order), duration: { mode: "fixed", min_ms: 8_000, max_ms: 8_000 } });
    expect(document.querySelector(".alert-duration")!.textContent!.includes(LATE_HINT)).toBe(hint);
  });
});
