import { describe, expect, it } from "vitest";
import { newAlertDocument } from "../../src/dashboard/editor/AlertsSection";
import { duplicateLayer } from "../../src/dashboard/editor/layer-actions";
import { setLayerMedia, speaksOverVideo } from "../../src/dashboard/editor/media-selection";
import type { EditorMedia } from "../../src/dashboard/editor/preview";
import { createEditorStore } from "../../src/dashboard/editor/store";
import {
  changeMediaLayers, hidesMainText, readVoiceSetting, removesMessageFromText, setVoicePosition, videoEdges, voiceMayBeCut, voiceSummary
} from "../../src/dashboard/editor/voice-setting";
import { validateComposition } from "../../src/shared/compose";
import type { AlertDocument, CompositionLayer, ImageLayer, TextLayer, VideoLayer, VoiceOrder, VoicePosition } from "../../src/shared/types";

const none = { type: "none", delay_ms: 0, duration_ms: 0 } as const;
const base = { x: 0, y: 0, w: 50, h: 50, z: 0, opacity: 1, enter: none, exit: none, states: ["normal" as const] };
const video = (id: string, patch: Partial<VideoLayer> = {}): VideoLayer => ({ ...base, id, name: id, type: "video", media_id: 3,
  audio: false, loop: false, fit: "contain", ...patch });
const image = (id: string, patch: Partial<ImageLayer> = {}): ImageLayer => ({ ...base, id, name: id, type: "image", media_id: 1, fit: "contain", ...patch });
const text = (patch: Partial<TextLayer> = {}): TextLayer => ({ ...base, id: "text", name: "Text", type: "text", text: "{name} ist da", role: "main",
  font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle",
  max_lines: 2, bg: null, ...patch });
const late = { start: "after_voice" } as const;
const leaving = { end: "with_voice" } as const;

function makeDoc(layers: CompositionLayer[], order?: VoiceOrder, tts: Partial<AlertDocument["tts"]> = {}): AlertDocument {
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: true, ...tts, ...(order ? { order } : {}) },
    duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true }, layers: structuredClone(layers) };
}

const item = (id: number, kind: EditorMedia["kind"], duration_ms: number | null = null): EditorMedia =>
  ({ id, kind, name: `m${String(id)}`, mime: "x/y", bytes: 1, duration_ms, url: `/m/${String(id)}` });
const media = [item(1, "image"), item(2, "image"), item(3, "video", 10_000), item(4, "video", 29_000), item(5, "audio", 4_000)];
const kinds = new Map(media.map((entry) => [entry.id, entry.kind]));
const size = { w: 1920, h: 1080 };

const POSITIONS: VoicePosition[] = ["before", "with", "after"];
const PAIRS = POSITIONS.flatMap((announcement) => POSITIONS.map((message): VoiceOrder => ({ announcement, message })));
const named = (pair: VoiceOrder) => `${pair.announcement}, ${pair.message}`;
const layerOf = (doc: AlertDocument, id: string) => doc.layers.find((layer) => layer.id === id)!;
const edges = (doc: AlertDocument, id: string) => [layerOf(doc, id).start, layerOf(doc, id).end];
const valid = (doc: AlertDocument) => expect(validateComposition(doc, kinds).errors).toEqual([]);

function choose(doc: AlertDocument, pair: VoiceOrder): void {
  setVoicePosition(doc, "announcement", pair.announcement);
  setVoicePosition(doc, "message", pair.message);
}

describe("Einstellung lesen und schreiben", () => {
  it.each(PAIRS.map((pair) => [named(pair), pair] as const))("schreibt und liest %s", (_name, pair) => {
    for (const from of [undefined, ...PAIRS]) {
      const doc = makeDoc([video("a"), video("b"), text(leaving)]);
      if (from) choose(doc, from);
      choose(doc, pair);
      expect(readVoiceSetting(doc)).toEqual({ order: pair, hasVideo: true });
      const start = pair.announcement === "before" || pair.message === "before" ? "after_voice" : undefined;
      expect(edges(doc, "a")).toEqual([start, undefined]);
      expect(edges(doc, "b")).toEqual([start, undefined]);
      // Der Haupttext behält seinen Anker.
      expect(edges(doc, "text")).toEqual([undefined, "with_voice"]);
      const isDefault = pair.announcement === pair.message && pair.message !== "after";
      expect(doc.tts.order).toEqual(isDefault ? undefined : pair);
      expect("order" in doc.tts).toBe(!isDefault);
      valid(doc);
    }
  });

  it("liest den Bestand ohne Feld und stellt ein gültiges Feld über den Anker", () => {
    expect(readVoiceSetting(makeDoc([video("a"), image("b", late)])).order).toEqual({ announcement: "with", message: "with" });
    expect(readVoiceSetting(makeDoc([video("a", late), image("b")])).order).toEqual({ announcement: "before", message: "before" });
    expect(readVoiceSetting(makeDoc([video("a", late), video("b")]))).toEqual({ order: null, hasVideo: true });
    expect(readVoiceSetting(makeDoc([video("a", late), video("b")], { announcement: "after", message: "with" })).order)
      .toEqual({ announcement: "after", message: "with" });
    // Eine Medienliste ist „das Video“, auch wenn sie nur Bilder hat.
    expect(readVoiceSetting(makeDoc([image("a", { media_list: { ids: [1, 2] }, ...late })])))
      .toEqual({ order: { announcement: "before", message: "before" }, hasVideo: true });
  });

  it("gleicht „Gemischt“ erst mit einer Auswahl an, der andere Teil steht dann auf „zum“", () => {
    for (const part of ["announcement", "message"] as const) for (const at of POSITIONS) {
      const doc = makeDoc([video("a", late), video("b", leaving)]);
      setVoicePosition(doc, part, at);
      expect(readVoiceSetting(doc).order).toEqual({ announcement: "with", message: "with", [part]: at });
      valid(doc);
    }
  });

  it("behält das Ende am Video bei „zum, zum“ und nimmt es sonst weg", () => {
    const doc = makeDoc([video("a", leaving), video("b", late)]);
    setVoicePosition(doc, "message", "with");
    expect([edges(doc, "a"), edges(doc, "b")]).toEqual([[undefined, "with_voice"], [undefined, undefined]]);
    setVoicePosition(doc, "announcement", "before");
    expect(edges(doc, "a")).toEqual(["after_voice", undefined]);
    // Ein liegen gebliebenes Ende neben `tts.order` wirkt nicht und lebt nicht wieder auf.
    const stale = makeDoc([video("a", leaving)], { announcement: "with", message: "after" });
    setVoicePosition(stale, "message", "with");
    expect(edges(stale, "a")).toEqual([undefined, undefined]);
  });

  it("ändert ohne Video und bei derselben Auswahl nichts", () => {
    const empty = makeDoc([image("a")], { announcement: "after", message: "after" });
    expect(readVoiceSetting(empty)).toEqual({ order: { announcement: "after", message: "after" }, hasVideo: false });
    expect(readVoiceSetting(makeDoc([image("a", late)]))).toEqual({ order: { announcement: "with", message: "with" }, hasVideo: false });
    const stale = makeDoc([video("a", late)], { announcement: "with", message: "after" });
    for (const [doc, part, at] of [[empty, "announcement", "before"], [stale, "message", "after"]] as const) {
      const before = structuredClone(doc);
      setVoicePosition(doc, part, at);
      expect(doc).toEqual(before);
    }
  });

  it("ist je Auswahl ein Schritt, dieselbe Wahl keiner", () => {
    const store = createEditorStore({ doc: makeDoc([video("a", leaving)]) });
    const set = (at: VoicePosition) => store.actions.mutate((doc) => setVoicePosition(doc, "announcement", at));
    set("with");
    expect(store.getSnapshot().canUndo).toBe(false);
    set("before"); set("before"); set("after");
    store.actions.undo();
    expect(readVoiceSetting(store.getSnapshot().doc!).order).toEqual({ announcement: "before", message: "with" });
    store.actions.undo();
    expect(edges(store.getSnapshot().doc!, "a")).toEqual([undefined, "with_voice"]);
    expect(store.getSnapshot()).toMatchObject({ canUndo: false, dirty: false });
  });
});

describe("Medienebenen", () => {
  const before: VoiceOrder = { announcement: "before", message: "after" };
  const after: VoiceOrder = { announcement: "with", message: "after" };
  const added = (doc: AlertDocument): AlertDocument => { changeMediaLayers(doc, () => { doc.layers.push(video("neu")); }); return doc; };

  it.each([
    ["mit „vor“", before, {}, "after_voice"], ["ohne „vor“", after, {}, undefined],
    ["bei Nr. 1", undefined, late, "after_voice"], ["bei Nr. 5", undefined, {}, undefined]
  ] as const)("gibt einem neuen, einem kopierten und einem umgewandelten Video den Start %s", (_name, order, patch, start) => {
    const layers = [video("a", patch), image("b", { ...leaving })];
    const doc = added(makeDoc(layers, order));
    expect(layerOf(doc, "neu").start).toBe(start);
    valid(doc);

    const store = createEditorStore({ doc: makeDoc(layers, order) });
    duplicateLayer(store, "a");
    expect(store.getSnapshot().doc!.layers.at(-1)!.start).toBe(start);
    valid(store.getSnapshot().doc!);

    const list = makeDoc([video("a", patch)], order);
    setLayerMedia(list, "a", [3, 1], media);
    expect(layerOf(list, "a")).toMatchObject({ media_list: { ids: [3, 1] } });
    expect(layerOf(list, "a").start).toBe(start);
    valid(list);

    const turned = makeDoc(layers, order);
    setLayerMedia(turned, "b", [4], media);
    expect(layerOf(turned, "b")).toMatchObject({ type: "video", media_id: 4 });
    expect(layerOf(turned, "b").start).toBe(start);
    valid(turned);

    // Durch ein Bild ersetzt behält die Ebene den wirksamen Start, und zurück gilt wieder die Einstellung.
    const swapped = makeDoc([video("a", patch)], order);
    setLayerMedia(swapped, "a", [1], media);
    expect(layerOf(swapped, "a")).toMatchObject({ type: "image" });
    expect(layerOf(swapped, "a").start).toBe(start);
    expect(swapped.tts.order).toEqual(order);
    valid(swapped);
    setLayerMedia(swapped, "a", [3], media);
    expect(layerOf(swapped, "a")).toMatchObject({ type: "video" });
    expect(layerOf(swapped, "a").start).toBe(start);
    valid(swapped);
  });

  it("startet ein neues Video bei „Gemischt“ sofort und lässt die anderen in Ruhe", () => {
    const doc = added(makeDoc([video("a", late), video("b")]));
    expect([edges(doc, "a")[0], edges(doc, "b")[0], edges(doc, "neu")[0]]).toEqual(["after_voice", undefined, undefined]);
    setLayerMedia(doc, "a", [4], media);
    expect(layerOf(doc, "a")).toMatchObject({ media_id: 4, start: "after_voice" });
  });

  it("lässt das einzige Video ohne Feld seinen Start behalten", () => {
    const doc = makeDoc([image("a", late)]);
    setLayerMedia(doc, "a", [3], media);
    expect(edges(doc, "a")).toEqual(["after_voice", undefined]);
  });

  it("rechnet beim Wechsel zum Bild mit der Einstellung, nicht mit einem alten Anker", () => {
    for (const [order, stale, start] of [[after, late, undefined], [before, leaving, "after_voice"]] as const) {
      const direct = makeDoc([video("a", stale)], order);
      const louder = structuredClone(direct);
      louder.volume = 0.3;
      setLayerMedia(direct, "a", [1], media);
      setLayerMedia(louder, "a", [1], media);
      expect(edges(direct, "a")).toEqual([start, undefined]);
      expect({ ...louder, volume: 0.8 }).toEqual(direct);
    }
  });

  it("ändert nichts, wenn eine zweite Liste abgelehnt wird", () => {
    const doc = makeDoc([video("a", { media_list: { ids: [3, 4] }, ...late }), image("b")], after);
    const stored = structuredClone(doc);
    setLayerMedia(doc, "b", [1, 2], media);
    expect(doc).toEqual(stored);
  });

  it("beginnt einen neuen Alert mit Video, Ansage, Nachricht", () => {
    const doc = newAlertDocument();
    expect(doc.tts.order).toEqual({ announcement: "after", message: "after" });
    valid(added(doc));
    expect(edges(doc, "neu")).toEqual([undefined, undefined]);
    expect(readVoiceSetting(doc)).toEqual({ order: { announcement: "after", message: "after" }, hasVideo: true });
  });
});

describe("Start und Ende am Video", () => {
  it("nennt, was gilt, auch neben einem alten Anker", () => {
    const start = (order: VoiceOrder | undefined, patch: Partial<VideoLayer>) => videoEdges(makeDoc([video("a", patch)], order), video("a", patch))!;
    expect(start({ announcement: "before", message: "after" }, {})).toEqual({ start: "Nach der Ansage", end: undefined, endFree: false });
    expect(start({ announcement: "after", message: "before" }, {}).start).toBe("Nach der Nachricht");
    expect(start({ announcement: "with", message: "after" }, { ...late })).toEqual({ start: null, end: undefined, endFree: false });
    expect(start({ announcement: "with", message: "after" }, { ...leaving }).end).toBeUndefined();
    expect(start(undefined, late)).toEqual({ start: "Nach der Sprachausgabe", end: undefined, endFree: false });
    expect(start(undefined, leaving)).toEqual({ start: null, end: "with_voice", endFree: true });
    const mixed = makeDoc([video("a", leaving), video("b", late)]);
    expect(videoEdges(mixed, layerOf(mixed, "a"))).toEqual({ start: null, end: "with_voice", endFree: false });
    expect(videoEdges(mixed, image("c"))).toBeNull();
  });
});

describe("Sätze und Hinweise", () => {
  it.each([
    ["before", "before", "Erst die Ansage, dann die Nachricht, dann das Video.", "Erst die Ansage, dann das Video."],
    ["before", "with", "Erst die Ansage, dann das Video mit der Nachricht.", "Erst die Ansage, dann das Video."],
    ["before", "after", "Erst die Ansage, dann das Video, dann die Nachricht.", "Erst die Ansage, dann das Video."],
    ["with", "before", "Erst die Nachricht, dann das Video mit der Ansage.", "Die Ansage läuft zum Video."],
    ["with", "with", "Ansage und Nachricht laufen nacheinander zum Video.", "Die Ansage läuft zum Video."],
    ["with", "after", "Erst das Video mit der Ansage, dann die Nachricht.", "Die Ansage läuft zum Video."],
    ["after", "before", "Erst die Nachricht, dann das Video, dann die Ansage.", "Erst das Video, dann die Ansage."],
    ["after", "with", "Erst das Video mit der Nachricht, dann die Ansage.", "Erst das Video, dann die Ansage."],
    ["after", "after", "Erst das Video, dann die Ansage, dann die Nachricht.", "Erst das Video, dann die Ansage."]
  ] as const)("fasst %s, %s zusammen", (announcement, message, sentence, unread) => {
    const doc = makeDoc([video("a")]);
    choose(doc, { announcement, message });
    expect(voiceSummary(doc)).toBe(sentence);
    doc.tts.read_user_text = false;
    expect(voiceSummary(doc)).toBe(unread);
  });

  it("nennt gemischte Starts und das fehlende Video", () => {
    expect(voiceSummary(makeDoc([video("a"), video("b", late)]))).toBe("Die Videos starten zu verschiedenen Zeiten.");
    expect(voiceSummary(makeDoc([image("a")], { announcement: "after", message: "after" })))
      .toBe("Dieser Alert hat kein Video. Die Teile werden nacheinander gesprochen.");
  });

  it("meldet Stimme über Videoton nur für einen gesprochenen Teil „zum Video“", () => {
    const over = (order: VoiceOrder | undefined, patch: Partial<VideoLayer> = {}, read = true) =>
      speaksOverVideo(makeDoc([video("a", { audio: true, ...patch })], order, { read_user_text: read }));
    expect(over({ announcement: "with", message: "after" })).toBe(true);
    expect(over({ announcement: "after", message: "with" })).toBe(true);
    expect(over({ announcement: "after", message: "with" }, {}, false)).toBe(false);
    expect(over({ announcement: "after", message: "after" })).toBe(false);
    expect(over({ announcement: "before", message: "after" })).toBe(false);
    expect(over({ announcement: "with", message: "after" }, late)).toBe(true);
    expect(over({ announcement: "with", message: "after" }, { audio: false })).toBe(false);
    expect(over(undefined)).toBe(true);
    expect(over(undefined, late)).toBe(false);
  });

  it("nennt die herausgenommene Nachricht nur mit Feld, Vorlage und Vorlesen", () => {
    const order: VoiceOrder = { announcement: "with", message: "after" };
    const removes = (template: string, tts: Partial<AlertDocument["tts"]> = {}, set: VoiceOrder | undefined = order) =>
      removesMessageFromText(makeDoc([video("a"), text({ text: template })], set, tts));
    expect(removes("{name}: {message}")).toBe(true);
    expect(removes("{ARGS}")).toBe(true);
    expect(removes("{name}")).toBe(false);
    expect(removes("{message}", { read_user_text: false })).toBe(false);
    expect(removes("{message}", { text: "{name} ist da" })).toBe(false);
    expect(removes("{name}", { text: "{message}" })).toBe(true);
    const plain = makeDoc([video("a"), text({ text: "{message}" })]);
    expect(removesMessageFromText(plain)).toBe(false);
  });

  it("nennt einen Haupttext, der an der Sprachausgabe hängt", () => {
    expect(hidesMainText(makeDoc([text()]))).toBe(false);
    expect(hidesMainText(makeDoc([text(late)]))).toBe(true);
    expect(hidesMainText(makeDoc([text(leaving)]))).toBe(true);
    expect(hidesMainText(makeDoc([text({ role: null, ...late })]))).toBe(false);
  });

  it("warnt mit 15 s Sprache auf dem letzten Teil vor einem zu langen Alert", () => {
    const after: VoiceOrder = { announcement: "after", message: "after" };
    // 56 s mit Startreserve: 41 s Video und 15 s Sprache passen gerade.
    const long = media.map((entry) => entry.id === 4 ? { ...entry, duration_ms: 59_000 } : entry);
    const cut = (ms: number, order?: VoiceOrder, tts: Partial<AlertDocument["tts"]> = {}) =>
      voiceMayBeCut({ ...makeDoc([video("a", { media_id: 4 }), text()], order, tts), duration: { mode: "media", min_ms: 1_000, max_ms: ms } }, long, size);
    expect(cut(41_000, after)).toBe(false);
    expect(cut(42_000, after)).toBe(true);
    // Ohne Feld wird keine Sprache abgeschnitten, und „zum Video“ wartet auf kein Ende.
    expect(cut(58_000)).toBe(false);
    expect(cut(58_000, { announcement: "with", message: "before" })).toBe(false);
    // Die letzte Stelle zählt nur, wenn die Nachricht vorgelesen wird.
    expect(cut(50_000, { announcement: "with", message: "after" })).toBe(true);
    expect(cut(50_000, { announcement: "with", message: "after" }, { read_user_text: false })).toBe(false);
  });

  it("prüft jeden Eintrag der Medienliste, nicht nur den längsten", () => {
    const entries = [item(1, "image"), item(3, "video", 5_000), item(4, "video", 50_000)];
    const listed = (ids: number[]): AlertDocument => ({
      ...makeDoc([video("a", { media_id: 3, media_list: { ids } }), text()], { announcement: "after", message: "after" }),
      duration: { mode: "media", min_ms: 1_000, max_ms: 60_000 } });
    expect(voiceMayBeCut(listed([3, 1]), entries, size)).toBe(false);
    expect(voiceMayBeCut(listed([3, 1, 4]), entries, size)).toBe(true);
    // Das Bild steht 42 s und passt bis 58 s; das kürzere Video braucht die Startreserve und hat nur 56 s.
    const reserve = [item(1, "image"), item(4, "video", 41_500)];
    const fixed = (ids: number[]): AlertDocument => ({ ...listed(ids), duration: { mode: "fixed", min_ms: 42_000, max_ms: 42_000 } });
    expect(voiceMayBeCut(fixed([1]), reserve, size)).toBe(false);
    expect(voiceMayBeCut(fixed([1, 4]), reserve, size)).toBe(true);
  });
});
