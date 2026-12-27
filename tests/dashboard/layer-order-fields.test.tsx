import { PropertyInput } from "../../src/dashboard/editor/PropertyInput";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Inspector } from "../../src/dashboard/editor/Inspector";
import { anchorLocked, isAnchored, setLayerAnchor } from "../../src/dashboard/editor/layer-order";
import { createEditorStore, type EditorStore } from "../../src/dashboard/editor/store";
import type { AlertDocument, CompositionLayer } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

afterEach(cleanup);

const OFF_HINT = "Die Sprachausgabe ist aus, die Einstellung wirkt erst mit ihr.";
const VOICE_END_HINT = "Sprachende: wenn die Stimme fertig ist, in der Zeitleiste die gestrichelte Linie.";
const LATE_HINT = "Zählt ab dem Ende der Sprachausgabe.";
const VIDEO_HINT = "Die Stimme spricht über den Ton des Videos.";

const none = { type: "none", delay_ms: 0, duration_ms: 0 } as const;
const common = { x: 10, y: 10, w: 40, h: 20, opacity: 1, enter: none, exit: none, states: ["normal", "neutral"] as ("normal" | "neutral")[] };
const video: CompositionLayer = { ...common, id: "v", name: "Clip", z: 1, type: "video", media_id: 3, audio: true,
  loop: false, fit: "cover" };
/** Eine Ebene, deren Start und Ende an ihr selbst wählbar sind; am Video entscheidet die Einstellung des Alerts. */
const picture: CompositionLayer = { ...common, id: "v", name: "Bild", z: 1, type: "image", media_id: 1, fit: "cover" };
const speaking: CompositionLayer = { ...common, id: "s", name: "Sprecher", z: 2, type: "speaking", style: "bars", color: "#ffffff" };

function makeDoc(layers: CompositionLayer[] = [video, speaking], options: { tts?: boolean; fixed?: boolean } = {}): AlertDocument {
  return {
    v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: options.tts ?? true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: { mode: options.fixed ? "fixed" : "media", min_ms: 4_000, max_ms: 15_000 },
    layers: structuredClone(layers)
  };
}

function setup(doc = makeDoc()): EditorStore {
  const store = createEditorStore();
  store.actions.setDocument(doc, "Alert", { id: 1, recordId: "r", revision: 1 });
  renderDashboard(<Inspector store={store} media={[]} savedSceneSize={{ w: 1920, h: 1080 }} channelId="1234" />);
  return store;
}

const select = (name: "start" | "end"): HTMLSelectElement =>
  document.querySelector(`[data-property="${name}"]`) as unknown as HTMLSelectElement;
const choose = (name: "start" | "end", value: string): void => { act(() => { fireEvent.change(select(name), { target: { value } }); }); };
const layer = (store: EditorStore, id = "v") => store.getSnapshot().doc!.layers.find((item) => item.id === id)!;
const texts = (name: "start" | "end") => [...document.querySelectorAll<HTMLOptionElement>(`[data-property="${name}"] option`)]
  .map((option) => [option.textContent, option.disabled]);
const orderHint = (): HTMLElement => document.querySelector<HTMLElement>("[data-order-hint]")!;
const panel = (name: "layer" | "alert"): HTMLElement => document.querySelector<HTMLElement>(`[data-editor-panel="${name}"]`)!;

describe("Gruppe „Ablauf“", () => {
  it("sits directly above „Animation“ for a layer without media list", () => {
    setup(makeDoc([{ ...common, id: "f", name: "Fläche", z: 1, type: "shape", shape: "rect", fill: null, border: null, glow: null }]));
    const titles = [...panel("layer").querySelectorAll(".property-group-title")].map((item) => item.textContent);
    expect(titles.indexOf("Ablauf")).toBe(titles.indexOf("Animation") - 1);
    expect(document.querySelector("[data-layer-order]")!.nextElementSibling!.textContent).toBe("Animation");
  });

  it("sits before the media list of a video, with the two fields and their defaults", () => {
    setup();
    const group = document.querySelector("[data-layer-order]")!;
    const media = document.querySelector("[data-media-checklist]")!;
    expect(group.compareDocumentPosition(media) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Start" })).toBe(select("start"));
    expect(screen.getByRole("combobox", { name: "Ende" })).toBe(select("end"));
    expect(texts("start")).toEqual([["Sofort", false], ["Am Sprachende", false]]);
    expect(texts("end")).toEqual([["Am Ende des Alerts", false], ["Am Sprachende", false]]);
    expect(select("start").selectedOptions[0]!.textContent).toBe("Sofort");
    expect(select("end").selectedOptions[0]!.textContent).toBe("Am Ende des Alerts");
  });

  it("is missing for the speaking layer", () => {
    const store = setup();
    act(() => { store.actions.setSelectedLayer("s"); });
    expect(document.querySelector("[data-layer-order]")).toBeNull();
    expect(panel("layer").textContent).not.toContain("Ablauf");
  });

  it.each([["start", "after_voice"], ["end", "with_voice"]] as const)(
    "stores %s as %s and removes the key for the default, with undo", (key, value) => {
      const store = setup(makeDoc([picture]));
      const fallback = select(key).value;
      choose(key, value);
      expect(layer(store)[key]).toBe(value);
      expect(store.getSnapshot().dirty).toBe(true);
      choose(key, fallback);
      expect(layer(store)).not.toHaveProperty(key);
      expect(store.getSnapshot().dirty).toBe(false);
      act(() => { store.actions.undo(); });
      expect(layer(store)[key]).toBe(value);
      expect(select(key).value).toBe(value);
      act(() => { store.actions.undo(); });
      expect(layer(store)).not.toHaveProperty(key);
    });

  it("locks the matching option of the other field and changes nothing by itself", () => {
    const store = setup(makeDoc([picture]));
    choose("start", "after_voice");
    expect(texts("end")).toEqual([["Am Ende des Alerts", false], ["Am Sprachende", true]]);
    expect(texts("start")).toEqual([["Sofort", false], ["Am Sprachende", false]]);
    expect(layer(store)).not.toHaveProperty("end");
    choose("start", select("start").options[0]!.value);
    choose("end", "with_voice");
    expect(texts("start")).toEqual([["Sofort", false], ["Am Sprachende", true]]);
    expect(layer(store)).not.toHaveProperty("start");
  });

  it("stays usable with the voice off and describes both fields by the reserved line", () => {
    const store = setup(makeDoc([picture], { tts: false }));
    expect(orderHint().textContent).toBe(OFF_HINT);
    for (const name of ["start", "end"] as const) {
      expect(select(name).disabled).toBe(false);
      expect(select(name)).toHaveAccessibleDescription(OFF_HINT);
    }
    choose("start", "after_voice");
    expect(layer(store).start).toBe("after_voice");
    act(() => { store.actions.mutate((doc) => { doc.tts.enabled = true; }); });
    expect(orderHint().textContent).toBe(VOICE_END_HINT);
    expect(select("start").getAttribute("aria-describedby")).toBe(orderHint().id);
  });

  it("keeps all alert settings out of the layer tab", () => {
    setup();
    for (const name of ["duration.mode", "volume", "sound_media_id", "tts.enabled", "ai.enabled"]) {
      expect(panel("layer").querySelector(`[data-property="${name}"]`)).toBeNull();
      expect(panel("alert").querySelector(`[data-property="${name}"]`)).not.toBeNull();
    }
  });
});

describe("Hinweise unter „Alert“", () => {
  const late: CompositionLayer = { ...video, start: "after_voice" };
  const durationSelect = (): HTMLElement => document.querySelector<HTMLElement>('[data-property="duration.mode"]')!;

  it.each([
    ["fixed with a late layer", [late], true, true],
    ["fixed without a late layer", [video], true, false],
    ["media with a late layer", [late], false, false]
  ])("shows the hint at the duration only when %s", (_name, layers, fixed, shown) => {
    setup(makeDoc(layers, { fixed }));
    expect(panel("alert").textContent!.includes(LATE_HINT)).toBe(shown);
    if (shown) expect(durationSelect()).toHaveAccessibleDescription(LATE_HINT);
    else expect(durationSelect().hasAttribute("aria-describedby")).toBe(false);
  });

  it("keeps the duration field in place when the hint appears", () => {
    const store = setup(makeDoc([video], { fixed: true }));
    const before = durationSelect();
    act(() => { store.actions.mutate((doc) => { doc.layers[0]!.start = "after_voice"; }); });
    expect(durationSelect()).toBe(before);
    expect(panel("alert").textContent).toContain(LATE_HINT);
  });

  it("warns about the video sound only while the audible video starts at once", () => {
    const store = setup(makeDoc([video]));
    expect(panel("alert").textContent).toContain(VIDEO_HINT);
    act(() => { store.actions.mutate((doc) => { doc.layers[0]!.start = "after_voice"; }); });
    expect(panel("alert").textContent).not.toContain(VIDEO_HINT);
  });
});

describe("layer-order", () => {
  it("setLayerAnchor writes, removes and refuses", () => {
    const doc = makeDoc([picture, speaking]);
    for (const [edge, value, other] of [["start", "after_voice", "end"], ["end", "with_voice", "start"]] as const) {
      const target = structuredClone(picture);
      expect(isAnchored(target, edge)).toBe(false);
      setLayerAnchor(doc, target, edge, true);
      expect(target[edge]).toBe(value);
      expect(isAnchored(target, edge)).toBe(true);
      expect(anchorLocked(target, other)).toBe(true);
      expect(anchorLocked(target, edge)).toBe(false);
      const locked = structuredClone(target);
      setLayerAnchor(doc, target, other, true);
      setLayerAnchor(doc, target, other, false);
      expect(target).toEqual(locked);
      setLayerAnchor(doc, target, edge, false);
      expect(target).toEqual(picture);
      expect(target).not.toHaveProperty(edge);
      const voice = structuredClone(speaking);
      setLayerAnchor(doc, voice, edge, true);
      expect(voice).toEqual(speaking);
      expect(voice).not.toHaveProperty(edge);
    }
  });
});

describe("PropertyInput", () => {
  it("links the describing text to text, number and multiline fields", () => {
    renderDashboard(<>
      <PropertyInput label="Name" name="name" value="a" describedBy="hint" onCommit={() => undefined} />
      <PropertyInput label="Zahl" name="z" type="number" value={1} describedBy="hint" onCommit={() => undefined} />
      <PropertyInput label="Text" name="text" value="a" multiline describedBy="hint" onCommit={() => undefined} />
    </>);
    for (const name of ["name", "z", "text"]) {
      expect(document.querySelector(`[data-property="${name}"]`)!.getAttribute("aria-describedby")).toBe("hint");
    }
  });
});
