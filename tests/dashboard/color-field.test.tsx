import { act, cleanup, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColorField } from "../../src/dashboard/color/ColorField";
import { Inspector } from "../../src/dashboard/editor/Inspector";
import { LayerToolbar } from "../../src/dashboard/editor/LayerToolbar";
import { attachEditorKeys } from "../../src/dashboard/editor/editor-keys";
import { createEditorStore, type EditorStore } from "../../src/dashboard/editor/store";
import type { AlertDocument, ShapeLayer, TextLayer } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

let detachKeys: (() => void) | undefined;
afterEach(() => { cleanup(); detachKeys?.(); detachKeys = undefined; });

const SIZE = 200;
const query = <T extends HTMLElement = HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const picker = () => document.querySelector<HTMLElement>("[data-color-picker]");
const slider = (name: "area" | "hue" | "alpha") => query(`[data-color-slider="${name}"]`);
const usedColors = () => [...document.querySelectorAll<HTMLElement>("[data-color-used]")].map((item) => item.dataset.colorUsed);

/** happy-dom misst nichts: Jeder Regler ist 200 × 200 px groß und beginnt oben links. */
function point(name: "area" | "hue" | "alpha", type: "Down" | "Move" | "Up" | "Cancel", x = 0, y = 0): void {
  const target = slider(name);
  target.getBoundingClientRect = () => new DOMRect(0, 0, SIZE, SIZE);
  fireEvent[`pointer${type}`](target, { pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y });
}

function press(target: Element, key: string, init: KeyboardEventInit = {}): void {
  fireEvent.keyDown(target, { key, ...init });
}

describe("Farbfeld", () => {
  const calls = { preview: vi.fn<(color: string) => void>(), commit: vi.fn<(color: string) => void>(), cancel: vi.fn<() => void>() };

  function Harness({ start, used, label }: { start: string; used: readonly string[]; label: string }) {
    const [value, setValue] = useState(start);
    const [saved, setSaved] = useState(start);
    return <><ColorField label={label} name="color" value={value} used={used} usedTitle="Schon benutzt"
      onPreview={(color) => { calls.preview(color); setValue(color); }}
      onCommit={(color) => { calls.commit(color); setValue(color); setSaved(color); }}
      onCancel={() => { calls.cancel(); setValue(saved); }} />
    <output>{value}</output><button type="button" data-outside>Daneben</button></>;
  }

  function show(start = "#0000ff80", used: readonly string[] = []) {
    for (const call of Object.values(calls)) call.mockClear();
    const outer = vi.fn<(key: string) => void>();
    const onKeyDown = (event: KeyboardEvent): void => outer(event.key);
    document.addEventListener("keydown", onKeyDown);
    const view = renderDashboard(<Harness start={start} used={used} label="Schriftfarbe" />);
    return { ...view, outer, stop: () => document.removeEventListener("keydown", onKeyDown) };
  }
  const input = () => query<HTMLInputElement>('[data-property="color"]');
  const swatch = () => query("[data-color-open]");
  const value = () => query("output").textContent;

  it("öffnet per Klick ins Feld und lässt den Fokus dort; Fokus allein öffnet nicht", () => {
    show();
    act(() => input().focus());
    expect(picker()).toBeNull();
    fireEvent.click(input());
    expect(picker()).not.toBeNull();
    expect(document.activeElement).toBe(input());
    press(input(), "Escape");
    expect(picker()).toBeNull();
    expect(document.activeElement).toBe(input());
  });

  it("öffnet auf der Farbfläche mit dem Fokus darin, Escape führt zu ihr zurück und dringt nicht nach außen", () => {
    const { outer, stop } = show();
    fireEvent.click(swatch());
    expect(document.activeElement).toBe(slider("area"));
    expect(swatch().getAttribute("aria-expanded")).toBe("true");
    press(slider("area"), "Escape");
    expect(picker()).toBeNull();
    expect(document.activeElement).toBe(swatch());
    expect(outer).not.toHaveBeenCalled();
    stop();
  });

  it.each([["#ff0000", "Farbe"], ["rot", "kein Farbwert"]])("schließt mit Escape im Feld nur den Farbwähler, erst das zweite verwirft „%s“ (%s)", (typed) => {
    show("#0000ff");
    fireEvent.click(swatch());
    act(() => input().focus());
    fireEvent.click(input());
    fireEvent.change(input(), { target: { value: typed } });
    press(input(), "Escape");
    expect(picker()).toBeNull();
    expect(document.activeElement).toBe(input());
    expect(input().value).toBe(typed);
    expect(input().getAttribute("aria-invalid")).toBeNull();
    press(input(), "Escape", { repeat: true });
    expect(input().value).toBe(typed);
    press(input(), "Escape");
    expect(input().value).toBe("#0000ff");
    expect(calls.commit).not.toHaveBeenCalled();
  });

  it("schließt beim Klick daneben und wenn der Fokus weiterwandert", () => {
    show();
    fireEvent.click(swatch());
    fireEvent.pointerDown(slider("hue"));
    expect(picker()).not.toBeNull();
    fireEvent.pointerDown(query("[data-outside]"));
    expect(picker()).toBeNull();
    fireEvent.click(swatch());
    act(() => query("[data-outside]").focus());
    expect(picker()).toBeNull();
  });

  it("zeigt beim Ziehen eine Vorschau und übernimmt am Ende genau einmal; die Deckkraft bleibt", () => {
    show();
    fireEvent.click(swatch());
    point("hue", "Down", SIZE / 3, 0);
    point("hue", "Move", 0, 0);
    expect(value()).toBe("#ff000080");
    expect(calls.commit).not.toHaveBeenCalled();
    point("hue", "Up");
    expect(calls.preview.mock.calls).toEqual([["#00ff0080"], ["#ff000080"]]);
    expect(calls.commit.mock.calls).toEqual([["#ff000080"]]);
    point("alpha", "Down", SIZE, 0);
    point("alpha", "Up");
    expect(value()).toBe("#ff0000");
  });

  it("behält den Farbton über Grau, Schwarz und Weiß hinweg", () => {
    show("#0000ff");
    fireEvent.click(swatch());
    point("area", "Down", 0, 0);
    expect(value()).toBe("#ffffff");
    point("area", "Move", 0, SIZE / 2);
    expect(value()).toBe("#808080");
    point("area", "Move", SIZE, SIZE);
    expect(value()).toBe("#000000");
    point("area", "Up");
    expect(slider("hue").getAttribute("aria-valuetext")).toContain("Blau");
    point("area", "Down", SIZE, 0);
    point("area", "Up");
    expect(value()).toBe("#0000ff");
  });

  it("verwirft mit Escape den laufenden Zug und schließt erst mit dem nächsten", () => {
    show();
    fireEvent.click(swatch());
    point("area", "Down", 10, 10);
    press(slider("area"), "Escape");
    expect(value()).toBe("#0000ff80");
    expect(calls.cancel).toHaveBeenCalledTimes(1);
    point("area", "Move", 90, 90);
    point("area", "Up", 90, 90);
    expect(value()).toBe("#0000ff80");
    expect(calls.commit).not.toHaveBeenCalled();
    expect(picker()).not.toBeNull();
    press(slider("area"), "Escape");
    expect(picker()).toBeNull();
  });

  it("bleibt offen, solange das Escape gehalten wird, das den Zug verworfen hat", () => {
    const { outer, stop } = show();
    fireEvent.click(swatch());
    point("area", "Down", 10, 10);
    press(slider("area"), "Escape");
    for (let count = 0; count < 3; count += 1) press(slider("area"), "Escape", { repeat: true });
    expect(picker()).not.toBeNull();
    expect(outer).not.toHaveBeenCalled();
    press(slider("area"), "Escape");
    expect(picker()).toBeNull();
    stop();
  });

  it("fasst gehaltene Pfeiltasten zu einer Übernahme zusammen, Umschalt macht große Schritte", () => {
    const { outer, stop } = show("#ff0000");
    fireEvent.click(swatch());
    press(slider("area"), "ArrowLeft");
    press(slider("area"), "ArrowLeft", { repeat: true });
    press(slider("area"), "ArrowDown", { shiftKey: true });
    expect(slider("area").getAttribute("aria-valuetext")).toBe("Sättigung 98 %, Helligkeit 90 %");
    fireEvent.keyUp(slider("area"), { key: "ArrowLeft" });
    expect(calls.commit).not.toHaveBeenCalled();
    fireEvent.keyUp(slider("area"), { key: "ArrowDown" });
    expect(calls.commit).toHaveBeenCalledTimes(1);
    for (const key of ["Delete", "Backspace", "ArrowUp"]) press(slider("alpha"), key);
    expect(outer).not.toHaveBeenCalled();
    stop();
  });

  it("lässt mit einer Pfeiltaste die andere Richtung unverändert", () => {
    show("#e9a23b");
    fireEvent.click(swatch());
    press(slider("area"), "ArrowLeft");
    expect(value()).toMatch(/^#e9(?!a23b)/u);
  });

  it("tritt beim Tippen zurück, solange die Bildschirmtastatur keinen Platz neben dem Feld lässt", () => {
    const visible = Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, width: 360, height: 740 });
    vi.stubGlobal("visualViewport", visible);
    const resize = (height: number): void => { act(() => { visible.height = height; visible.dispatchEvent(new Event("resize")); }); };
    show();
    act(() => input().focus());
    fireEvent.click(input());
    Object.defineProperties(picker()!, { offsetWidth: { value: 344 }, offsetHeight: { value: 400 } });
    query(".color-field").getBoundingClientRect = () => new DOMRect(12, 100, 336, 49);
    resize(740);
    expect(picker()!.style.visibility).toBe("");
    resize(420);
    expect(picker()!.style.visibility).toBe("hidden");
    act(() => input().blur());
    resize(740);
    expect(picker()!.style.visibility).toBe("");
    vi.unstubAllGlobals();
  });

  it("zeigt sich im niedrigen Fenster, sobald die Farbfläche statt des Felds an der Reihe ist, und ist nie höher als das Bild", () => {
    vi.stubGlobal("visualViewport", Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, width: 760, height: 370 }));
    show();
    query(".color-field").getBoundingClientRect = () => new DOMRect(18, 192, 724, 51);
    act(() => input().focus());
    fireEvent.click(input());
    Object.defineProperties(picker()!, { offsetWidth: { value: 344 }, offsetHeight: { value: 349 } });
    fireEvent.scroll(document);
    expect(picker()!.style.visibility).toBe("hidden");
    expect(picker()!.style.maxHeight).toBe("354px");
    expect(swatch().getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(swatch());
    expect(picker()!.style.visibility).toBe("");
    expect(document.activeElement).toBe(slider("area"));
    expect(swatch().getAttribute("aria-expanded")).toBe("true");
    act(() => input().focus());
    expect(picker()!.style.visibility).toBe("hidden");
    // Was niemand sieht, muss auch niemand erst schließen.
    fireEvent.change(input(), { target: { value: "#ff0000" } });
    press(input(), "Escape");
    expect(picker()).toBeNull();
    expect(input().value).toBe("#0000ff80");
    expect(calls.commit).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("beendet gehaltene Tasten, wenn der Fokus geht, und nimmt nach Escape keine Wiederholung an", () => {
    show("#ff0000");
    fireEvent.click(swatch());
    press(slider("hue"), "ArrowRight");
    press(slider("hue"), "Escape");
    press(slider("hue"), "ArrowRight", { repeat: true });
    expect(value()).toBe("#ff0000");
    expect(calls.commit).not.toHaveBeenCalled();
    act(() => slider("hue").focus());
    press(slider("hue"), "ArrowRight");
    act(() => slider("alpha").focus());
    expect(calls.commit).toHaveBeenCalledTimes(1);
  });

  it("nennt Name und verständlichen Wert jedes Reglers", () => {
    show("#0000ff80");
    fireEvent.click(swatch());
    expect((["area", "hue", "alpha"] as const).map((name) => [slider(name).getAttribute("aria-label"), slider(name).getAttribute("aria-valuetext")]))
      .toEqual([["Sättigung und Helligkeit", "Sättigung 100 %, Helligkeit 100 %"], ["Farbton", "Blau, 240 Grad"], ["Deckkraft", "50 %"]]);
    expect(picker()!.getAttribute("role")).toBe("dialog");
    expect(document.getElementById(picker()!.getAttribute("aria-labelledby")!)!.textContent).toBe("Schriftfarbe");
  });

  it("übernimmt benutzte Farben samt ihrer Deckkraft mit einem Klick; ohne Farben fehlt der Abschnitt", () => {
    const { unmount } = show("#0000ff80", ["#17181bf0", "#ffffff"]);
    fireEvent.click(swatch());
    expect(usedColors()).toEqual(["#17181bf0", "#ffffff"]);
    expect(picker()!.querySelector("[role=group] h4")!.textContent).toBe("Schon benutzt");
    fireEvent.click(query('[data-color-used="#ffffff"]'));
    fireEvent.click(query('[data-color-used="#17181bf0"]'));
    expect(calls.commit.mock.calls).toEqual([["#ffffff"], ["#17181bf0"]]);
    unmount();
    show();
    fireEvent.click(swatch());
    expect(picker()!.querySelector("[role=group]")).toBeNull();
  });

  it("lässt den gespeicherten Wert ohne Änderung Zeichen für Zeichen stehen", () => {
    show("#AABBCCFF", ["#aabbcc"]);
    fireEvent.click(input());
    fireEvent.click(query('[data-color-used="#aabbcc"]'));
    fireEvent.click(swatch());
    // Hin und zurück in einem Zug.
    press(slider("alpha"), "ArrowDown");
    press(slider("alpha"), "ArrowUp");
    fireEvent.keyUp(slider("alpha"), { key: "ArrowDown" });
    fireEvent.keyUp(slider("alpha"), { key: "ArrowUp" });
    press(slider("alpha"), "Escape");
    expect(value()).toBe("#AABBCCFF");
  });

  it("folgt dem Tippen und übernimmt den getippten Wert vor einem Zug", () => {
    show("#0000ff");
    act(() => input().focus());
    fireEvent.click(input());
    fireEvent.change(input(), { target: { value: "#ff000080" } });
    expect(slider("hue").getAttribute("aria-valuetext")).toContain("Rot");
    expect(slider("alpha").getAttribute("aria-valuetext")).toBe("50 %");
    expect(value()).toBe("#0000ff");
    point("hue", "Down", SIZE / 3, 0);
    point("hue", "Up");
    expect(calls.commit.mock.calls).toEqual([["#ff000080"], ["#00ff0080"]]);
    expect(input().value).toBe("#00ff0080");
  });

  it("behält den Farbton auch, wenn das Grau getippt ist", () => {
    show("#0000ff");
    fireEvent.click(input());
    fireEvent.change(input(), { target: { value: "#808080" } });
    expect(slider("hue").getAttribute("aria-valuetext")).toContain("Blau");
  });

  it("nimmt einen Fehler zurück, sobald der Farbwähler eine Farbe setzt", () => {
    show("#0000ff", ["#ffffff"]);
    act(() => input().focus());
    fireEvent.click(input());
    fireEvent.change(input(), { target: { value: "rot" } });
    fireEvent.blur(input(), { relatedTarget: slider("area") });
    expect(input().getAttribute("aria-invalid")).toBe("true");
    fireEvent.click(query('[data-color-used="#ffffff"]'));
    expect(input().getAttribute("aria-invalid")).toBeNull();
    expect(input().value).toBe("#ffffff");
  });
});

const still = { type: "none", delay_ms: 0, duration_ms: 0 } as const;
const base = { x: 0, y: 0, w: 50, h: 50, opacity: 1, enter: still, exit: still, states: ["normal" as const] };
const text = (id: string, color: string): TextLayer => ({ ...base, id, type: "text", name: id, text: "Hallo", role: id === "a" ? "main" : null,
  font: "Schibsted Grotesk", weight: 700, size_pct: 6, color, stroke: null, shadow: { color: "#17181BCC", blur_pct: 1, dx_pct: 0, dy_pct: 0 },
  align: "left", valign: "top", max_lines: 2, bg: null, z: 0 });
const shape: ShapeLayer = { ...base, id: "s", type: "shape", name: "s", shape: "rect", z: 1, border: null, glow: { color: "#17181bcc", blur_pct: 1, spread_pct: 1 },
  fill: { gradient: { from: "#FFFFFF", to: "#0000ff80", angle: 90 } } };

function editor(layers = [text("a", "#0000ff80"), text("b", "#ffffff"), shape]): EditorStore {
  const doc: AlertDocument = { v: 2, volume: 1, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 }, layers };
  const store = createEditorStore();
  store.actions.setDocument(doc, "Alert", { id: 1, recordId: "r", revision: 1 });
  store.actions.setSelectedLayer("a");
  store.actions.setEditorOpen(true);
  renderDashboard(<div data-editor-workspace className="editor-workspace">
    <LayerToolbar store={store} media={[]} />
    <Inspector store={store} media={[]} savedSceneSize={{ w: 1920, h: 1080 }} channelId="1234" />
  </div>);
  detachKeys = attachEditorKeys(query("[data-editor-workspace]"), store);
  return store;
}

const layerOf = <T,>(store: EditorStore, id: string) => store.getSnapshot().doc!.layers.find((item) => item.id === id) as T;
const open = (name: string): void => { fireEvent.click(query(`[data-property="${name}"]`).closest(".color-field")!.querySelector("[data-color-open]")!); };

describe("Farbwähler im Alert-Editor", () => {
  it("macht aus einem ganzen Zug genau einen Schritt für Rückgängig, mit Vorschau unterwegs", () => {
    const store = editor();
    open("color");
    point("hue", "Down", 0);
    for (const x of [20, 40, SIZE / 3]) point("hue", "Move", x);
    expect(layerOf<TextLayer>(store, "a").color).toBe("#00ff0080");
    expect(store.isDragging()).toBe(true);
    point("hue", "Up");
    expect(store.isDragging()).toBe(false);
    act(() => { store.actions.undo(); });
    expect(layerOf<TextLayer>(store, "a").color).toBe("#0000ff80");
    expect(store.getSnapshot().canUndo).toBe(false);
    expect(slider("hue").getAttribute("aria-valuetext")).toContain("Blau");
  });

  it("macht je einen Schritt aus benutzter Farbe und gehaltenen Pfeiltasten", () => {
    const store = editor();
    open("color");
    fireEvent.click(query('[data-color-used="#17181bcc"]'));
    for (let step = 0; step < 5; step += 1) press(slider("alpha"), "ArrowUp", { repeat: step > 0 });
    fireEvent.keyUp(slider("alpha"), { key: "ArrowUp" });
    expect(layerOf<TextLayer>(store, "a").color).toBe("#17181bd9");
    act(() => { store.actions.undo(); });
    expect(layerOf<TextLayer>(store, "a").color).toBe("#17181bcc");
    act(() => { store.actions.undo(); });
    expect(layerOf<TextLayer>(store, "a").color).toBe("#0000ff80");
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("hinterlässt nach Öffnen, Schließen und verworfenem Zug keine Änderung", () => {
    const store = editor();
    const before = store.getSnapshot().doc;
    open("shadow.color");
    press(slider("area"), "Escape");
    expect(store.getSnapshot().doc).toBe(before);
    open("shadow.color");
    point("area", "Down", 100, 20);
    press(slider("area"), "Escape");
    point("area", "Up");
    expect(store.getSnapshot()).toMatchObject({ dirty: false, canUndo: false, doc: before, selectedLayerId: "a", editorOpen: true });
    expect(store.isDragging()).toBe(false);
  });

  it("nennt die Farben des ganzen Alerts einmal und in fester Reihenfolge", () => {
    editor();
    open("color");
    expect(usedColors()).toEqual(["#0000ff80", "#17181bcc", "#ffffff"]);
    expect(picker()!.querySelector("[role=group] h4")!.textContent).toBe("Im Alert benutzt");
  });

  it("schließt bei anderer Auswahl; der laufende Zug bleibt bei seiner Ebene und wird ihr Schritt", () => {
    const store = editor();
    open("color");
    point("hue", "Down", 0);
    act(() => { store.actions.setSelectedLayer("b"); });
    expect(picker()).toBeNull();
    expect(store.isDragging()).toBe(false);
    expect([layerOf<TextLayer>(store, "a").color, layerOf<TextLayer>(store, "b").color]).toEqual(["#ff000080", "#ffffff"]);
    act(() => { store.actions.undo(); });
    expect(layerOf<TextLayer>(store, "a").color).toBe("#0000ff80");
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("schließt, wenn das Feld verschwindet, der Reiter wechselt oder der Editor zugeht", () => {
    const store = editor();
    const leave: Array<() => void> = [
      () => { fireEvent.click(query('[data-property="shadow.enabled"]')); },
      () => { store.actions.undo(); store.actions.setPanelTab("alert"); },
      () => { store.actions.setPanelTab("layer"); store.actions.setEditorOpen(false); }
    ];
    for (const [index, go] of leave.entries()) {
      open(index === 0 ? "shadow.color" : "color");
      expect(picker(), String(index)).not.toBeNull();
      act(go);
      expect(picker(), String(index)).toBeNull();
      act(() => { store.actions.setPanelTab("layer"); store.actions.setEditorOpen(true); });
      expect(picker(), String(index)).toBeNull();
    }
  });

  it("schreibt nach dem Neuladen des Alerts nichts mehr aus dem alten Zug", () => {
    const store = editor();
    open("color");
    point("hue", "Down", 0);
    act(() => { store.actions.setDocument({ ...store.getSnapshot().doc!, layers: [text("a", "#00ff00")] }, "Alert", { id: 1, recordId: "r", revision: 2 }); });
    point("hue", "Move", 90);
    point("hue", "Up");
    expect(layerOf<TextLayer>(store, "a").color).toBe("#00ff00");
    expect(store.getSnapshot()).toMatchObject({ dirty: false, canUndo: false });
  });

  it("zeigt nach dem Neuladen mitten im Zug die Farbe im Dokument; der nächste Regler ändert nur sich", () => {
    const store = editor();
    open("color");
    point("hue", "Down", 0);
    act(() => { store.actions.setDocument({ ...store.getSnapshot().doc!, layers: [text("a", "#00ff00")] }, "Alert", { id: 1, recordId: "r", revision: 2 }); });
    const shown = () => [slider("hue").getAttribute("aria-valuetext"), slider("alpha").getAttribute("aria-valuetext")];
    expect(shown()).toEqual(["Grün, 120 Grad", "100 %"]);
    point("hue", "Move", 180);
    expect(shown()).toEqual(["Grün, 120 Grad", "100 %"]);
    point("hue", "Up");
    expect(shown()).toEqual(["Grün, 120 Grad", "100 %"]);
    point("alpha", "Down", SIZE / 2);
    point("alpha", "Up");
    expect(layerOf<TextLayer>(store, "a").color).toBe("#00ff0080");
    act(() => { store.actions.undo(); });
    expect(layerOf<TextLayer>(store, "a").color).toBe("#00ff00");
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("lässt Pfeiltasten, Rücktaste und Entf nicht an die Ebene", () => {
    const store = editor();
    open("color");
    for (const target of [slider("area"), query("[data-color-used]"), query("[data-color-open]"), picker()!]) {
      for (const key of ["ArrowLeft", "Delete", "Backspace"]) {
        press(target, key);
        fireEvent.keyUp(target, { key });
      }
    }
    expect(layerOf<TextLayer>(store, "a")).toMatchObject({ x: 0, y: 0 });
    expect(store.getSnapshot().doc!.layers).toHaveLength(3);
    press(slider("area"), "z", { ctrlKey: true });
    expect(layerOf<TextLayer>(store, "a").color).toBe("#0000ff80");
  });

  it("öffnet aus der Leiste denselben Farbwähler für dieselbe Farbe und gibt ihr den Fokus zurück", async () => {
    const store = editor();
    for (const [id, property, title] of [["a", "color", "Schriftfarbe"], ["s", "fill.gradient.from", "Verlauf von"]] as const) {
      act(() => { store.actions.setSelectedLayer(id); store.actions.setPanelTab("alert"); });
      const button = query('[data-toolbar-action="color"]');
      fireEvent.click(button);
      await vi.waitFor(() => {
        expect(picker()).not.toBeNull();
        expect(document.activeElement).toBe(slider("area"));
      });
      expect(store.getSnapshot().panelTab).toBe("layer");
      expect(picker()!.closest(".color-field")!.querySelector(`[data-property="${property}"]`)).not.toBeNull();
      expect(document.getElementById(picker()!.getAttribute("aria-labelledby")!)!.textContent).toBe(title);
      press(slider("area"), "Escape");
      expect(document.activeElement).toBe(button);
    }
  });

  it("schließt mit einem zweiten Klick auf den Knopf der Leiste, der sagt, ob der Farbwähler offen ist", async () => {
    const store = editor();
    const button = query('[data-toolbar-action="color"]');
    const click = (): void => {
      fireEvent.pointerDown(button);
      act(() => button.focus());
      fireEvent.click(button);
    };
    const frame = () => act(() => new Promise<void>((done) => { requestAnimationFrame(() => done()); }));
    expect(button.getAttribute("aria-expanded")).toBe("false");
    for (let round = 0; round < 2; round += 1) {
      click();
      await vi.waitFor(() => expect(document.activeElement).toBe(slider("area")));
      expect(button.getAttribute("aria-expanded")).toBe("true");
      click();
      await frame();
      expect(picker()).toBeNull();
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(button);
    }
    click();
    await vi.waitFor(() => expect(picker()).not.toBeNull());
    act(() => { store.actions.setSelectedLayer("b"); });
    expect(picker()).toBeNull();
    expect(query('[data-toolbar-action="color"]').getAttribute("aria-expanded")).toBe("false");
  });

  it("ändert jede Farbe einer Ebene an ihrer Stelle", () => {
    const store = editor([text("a", "#0000ff80"), { ...shape, fx: { type: "aurora", color_a: "#0000ff", color_b: "#ffffff", period_ms: 6_000, direction: "forward" } }]);
    act(() => { store.actions.setSelectedLayer("s"); });
    for (const name of ["fill.gradient.to", "glow.color", "fx.color_a"]) {
      open(name);
      fireEvent.click(query('[data-color-used="#ffffff"]'));
      press(query("[data-color-used]"), "Escape");
    }
    expect(layerOf<ShapeLayer>(store, "s")).toMatchObject({ glow: { color: "#ffffff", blur_pct: 1 }, fx: { color_a: "#ffffff", color_b: "#ffffff" },
      fill: { gradient: { from: "#FFFFFF", to: "#ffffff", angle: 90 } } });
  });
});
