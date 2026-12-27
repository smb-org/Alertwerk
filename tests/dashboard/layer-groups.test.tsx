import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AlertEditor } from "../../src/dashboard/editor/AlertEditor";
import { attachDragResize } from "../../src/dashboard/editor/drag";
import { arrowStep, duplicateLayers, groupSelection, moveLayers, refuseLocked, removeLayers, selectLayer, ungroupSelection }
  from "../../src/dashboard/editor/layer-actions";
import { groupNumbers, lockReason, selectionTitle } from "../../src/dashboard/editor/layer-groups";
import { createEditorStore, type EditorStore } from "../../src/dashboard/editor/store";
import { clearToast, getToastSnapshot } from "../../src/dashboard/shell/toast";
import type { AlertDocument, CompositionLayer } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

beforeEach(clearToast);
afterEach(cleanup);

const none = { type: "none", delay_ms: 0, duration_ms: 0 } as const;

function shape(id: string, z: number, x: number, y: number, more: Partial<CompositionLayer> = {}): CompositionLayer {
  return { id, name: id.toUpperCase(), type: "shape", shape: "rect", fill: { color: "#ffffff" }, border: null, glow: null, x, y, w: 10, h: 10, z,
    opacity: 1, enter: { ...none }, exit: { ...none }, states: ["normal", "neutral"], ...more } as CompositionLayer;
}

/** `a` und `c` bilden eine Gruppe, `b` liegt dazwischen. */
function groupedDoc(more: CompositionLayer[] = []): AlertDocument {
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: { mode: "fixed", min_ms: 1_000, max_ms: 1_000 },
    layers: [shape("a", 0, 10, 10, { group: "g" }), shape("b", 1, 31, 12), shape("c", 2, 60, 41.5, { group: "g" }), ...more] };
}

const plainDoc = (): AlertDocument => {
  const doc = groupedDoc();
  for (const layer of doc.layers) delete layer.group;
  return doc;
};
const layerOf = (store: EditorStore, id: string): CompositionLayer => store.getSnapshot().doc!.layers.find((layer) => layer.id === id)!;
const place = (store: EditorStore, id: string): number[] => [layerOf(store, id).x, layerOf(store, id).y];
const chosen = (store: EditorStore): string[] => [...store.getSnapshot().selectedLayerIds].sort();
const groupsOf = (store: EditorStore): (string | undefined)[] => store.getSnapshot().doc!.layers.map((layer) => layer.group);

describe("Auswahl", () => {
  it("nimmt Ebenen dazu und heraus, eine Gruppe immer ganz", () => {
    const store = createEditorStore({ doc: groupedDoc() });
    expect(chosen(store)).toEqual(["a", "c"]);
    expect(store.getSnapshot().selectedLayerId).toBeNull();
    selectLayer(store, "b", "pick");
    expect(store.getSnapshot().selectedLayerId).toBe("b");
    selectLayer(store, "c", "toggle");
    expect(chosen(store)).toEqual(["a", "b", "c"]);
    selectLayer(store, "a", "toggle");
    expect(chosen(store)).toEqual(["b"]);
    selectLayer(store, "b", "toggle");
    expect(chosen(store)).toEqual([]);
  });

  it("wählt mit „single“ die Ebene in der Gruppe und bleibt dort, bis eine andere gewählt wird", () => {
    const store = createEditorStore({ doc: groupedDoc() });
    selectLayer(store, "a", "single");
    selectLayer(store, "a", "pick");
    expect(chosen(store)).toEqual(["a"]);
    selectLayer(store, "c", "pick");
    expect(chosen(store)).toEqual(["a", "c"]);
    selectLayer(store, "c", "switch");
    expect(chosen(store)).toEqual(["c"]);
    selectLayer(store, "c", "switch");
    expect(chosen(store)).toEqual(["a", "c"]);
  });
});

describe("Gruppieren und Auflösen", () => {
  it("fasst die Auswahl zusammen, löst sie auf und lässt die Reihenfolge, wie sie ist", () => {
    const store = createEditorStore({ doc: plainDoc() });
    groupSelection(store);
    expect(getToastSnapshot()?.content).toContain("mindestens zwei");
    selectLayer(store, "c", "toggle");
    groupSelection(store);
    expect(groupsOf(store)).toEqual(["group_1", undefined, "group_1"]);
    expect(store.getSnapshot().doc!.layers.map((layer) => layer.z)).toEqual([0, 1, 2]);
    expect(selectionTitle(store.getSnapshot().doc!, store.getSnapshot().selectedLayerIds)).toBe("Gruppe 1 · 2 Ebenen gewählt");
    groupSelection(store);
    store.actions.undo();
    expect(groupsOf(store)).toEqual([undefined, undefined, undefined]);
    store.actions.redo();
    expect(chosen(store)).toEqual(["a", "c"]);
    ungroupSelection(store);
    expect(store.getSnapshot().doc).toEqual(plainDoc());
  });

  it("entfernt eine Gruppe, der nur ein Mitglied bleibt, und lässt Dokumente ohne Änderung in Ruhe", () => {
    const store = createEditorStore({ doc: groupedDoc([shape("d", 3, 80, 80)]) });
    // `a` geht in eine neue Gruppe, `c` bliebe allein.
    selectLayer(store, "a", "single");
    store.actions.setSelectedLayers(["a", "d"]);
    groupSelection(store);
    expect(groupsOf(store)).toEqual(["group_1", undefined, undefined, "group_1"]);

    const lonely = createEditorStore({ doc: { ...plainDoc(), layers: [shape("a", 0, 0, 0, { group: "g" })] } });
    lonely.actions.mutate(() => undefined);
    expect(lonely.getSnapshot().dirty).toBe(false);
    expect(groupsOf(lonely)).toEqual(["g"]);
  });

  it("nummeriert Gruppen in der Reihenfolge der Ebenenliste", () => {
    const doc = groupedDoc([shape("d", 3, 0, 0, { group: "x" }), shape("e", 4, 0, 0, { group: "x" })]);
    expect([...groupNumbers(doc)]).toEqual([["x", 1], ["g", 2]]);
  });
});

describe("Gemeinsam verschieben mit Pfeiltasten", () => {
  it("hält die Abstände auch an der Grenze", () => {
    const store = createEditorStore({ doc: groupedDoc() });
    moveLayers(store, ["a", "c"], arrowStep({ key: "ArrowRight", shiftKey: true })!);
    expect([place(store, "a"), place(store, "b"), place(store, "c")]).toEqual([[15, 10], [31, 12], [65, 41.5]]);
    for (let index = 0; index < 30; index += 1) moveLayers(store, ["a", "c"], { dx: 5, dy: 0 });
    expect([place(store, "a")[0], place(store, "c")[0]]).toEqual([100, 150]);
    for (let index = 0; index < 60; index += 1) moveLayers(store, ["a", "c"], { dx: -5, dy: -5 });
    expect([place(store, "a"), place(store, "c")]).toEqual([[-50, -50], [0, -18.5]]);
  });
});

describe("Gesperrte Ebenen", () => {
  it("halten die ganze Auswahl fest und nennen den Grund", () => {
    const store = createEditorStore({ doc: groupedDoc() });
    store.actions.toggleLockedLayer("c");
    moveLayers(store, ["a", "c"], { dx: 1, dy: 0 });
    expect(getToastSnapshot()?.content).toBe("„C“ ist gesperrt: Die Auswahl lässt sich nicht verschieben oder löschen.");
    expect(removeLayers(store, ["a", "c"])).toBe(false);
    expect(store.getSnapshot().doc).toEqual(groupedDoc());
    expect(store.getSnapshot().canUndo).toBe(false);
    expect(refuseLocked(store, ["a"])).toBe(false);
    expect(lockReason(groupedDoc(), ["c"], new Set(["c"]))).toBe("„C“ ist gesperrt und lässt sich nicht verschieben oder löschen.");
  });
});

describe("Löschen und Duplizieren", () => {
  it("löscht alle gewählten in einem Schritt; Rückgängig wählt sie wieder", () => {
    const store = createEditorStore({ doc: groupedDoc() });
    expect(removeLayers(store, ["a", "c"])).toBe(true);
    expect(store.getSnapshot().doc!.layers.map((layer) => layer.id)).toEqual(["b"]);
    expect(chosen(store)).toEqual(["b"]);
    store.actions.undo();
    expect(store.getSnapshot().doc).toEqual(groupedDoc());
    expect(chosen(store)).toEqual(["a", "c"]);
    expect(store.getSnapshot().canUndo).toBe(false);

    removeLayers(store, ["a", "b", "c"]);
    expect(chosen(store)).toEqual([]);
    store.actions.undo();
    expect(chosen(store)).toEqual(["a", "b", "c"]);
  });

  it("löst die Gruppe, wenn nur ein Mitglied übrig bleibt", () => {
    const store = createEditorStore({ doc: groupedDoc() });
    removeLayers(store, ["a"]);
    expect(layerOf(store, "c").group).toBeUndefined();
    store.actions.undo();
    expect(groupsOf(store)).toEqual(["g", undefined, "g"]);
    expect(chosen(store)).toEqual(["a"]);
  });

  it("macht aus den Kopien einer Gruppe eine neue, in gleicher Reihenfolge und mit gleichen Abständen", () => {
    const store = createEditorStore({ doc: groupedDoc() });
    duplicateLayers(store, ["c", "b", "a"]);
    const copies = store.getSnapshot().doc!.layers.slice(3);
    expect(copies.map(({ name, x, y, z, group }) => ({ name, x, y, z, group }))).toEqual([
      { name: "A Kopie", x: 12, y: 12, z: 3, group: "group_1" }, { name: "B Kopie", x: 33, y: 14, z: 4, group: undefined },
      { name: "C Kopie", x: 62, y: 43.5, z: 5, group: "group_1" }]);
    expect(chosen(store)).toEqual(copies.map((layer) => layer.id).sort());
    expect(groupsOf(store).slice(0, 3)).toEqual(["g", undefined, "g"]);
    store.actions.undo();
    expect(store.getSnapshot().doc).toEqual(groupedDoc());

    selectLayer(store, "a", "single");
    duplicateLayers(store, ["a"]);
    expect(store.getSnapshot().doc!.layers.at(-1)!.group).toBeUndefined();
  });

  it("dupliziert an der Obergrenze gar nichts und nennt sie", () => {
    const doc = groupedDoc(Array.from({ length: 20 }, (_, index) => shape(`x${String(index)}`, index + 3, 0, 0)));
    const store = createEditorStore({ doc });
    duplicateLayers(store, ["a", "c"]);
    expect(store.getSnapshot().doc!.layers).toHaveLength(23);
    expect(getToastSnapshot()?.content).toContain("Maximal 24 Ebenen");
    duplicateLayers(store, ["b"]);
    expect(store.getSnapshot().doc!.layers).toHaveLength(24);
  });

  it("dupliziert über vier Videos oder 64 KB hinaus nichts und nennt den Grund", () => {
    const video = (id: string, z: number): CompositionLayer => ({ ...shape(id, z, 0, 0), type: "video", media_id: 3, audio: false, loop: false,
      fit: "cover" } as unknown as CompositionLayer);
    const store = createEditorStore({ doc: groupedDoc([video("v", 3), video("w", 4), video("x", 5)]) });
    duplicateLayers(store, ["b", "v", "w"]);
    expect(store.getSnapshot().doc!.layers).toHaveLength(6);
    expect(getToastSnapshot()?.content).toBe("Maximal 4 Videoebenen sind erlaubt. Es wurde nichts dupliziert.");
    duplicateLayers(store, ["v"]);
    duplicateLayers(store, ["w"]);
    expect(store.getSnapshot().doc!.layers).toHaveLength(7);
    duplicateLayers(store, ["b"]);
    expect(store.getSnapshot().doc!.layers).toHaveLength(8);

    const large = createEditorStore({ doc: groupedDoc([shape("d", 3, 0, 0, { name: "n".repeat(40_000) })]) });
    duplicateLayers(large, ["d"]);
    expect(large.getSnapshot().doc!.layers).toHaveLength(4);
    expect(getToastSnapshot()?.content).toContain("zu groß");
  });

  it("lässt den Haupttext beim Original, auch bei einer einzelnen Kopie", () => {
    const text = { ...shape("t", 3, 0, 0), type: "text", text: "{name}", role: "main", font: "Schibsted Grotesk", weight: 700, size_pct: 8,
      color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle", max_lines: 2, bg: null } as unknown as CompositionLayer;
    const store = createEditorStore({ doc: groupedDoc([text]) });
    duplicateLayers(store, ["t"]);
    expect(layerOf(store, "t")).toMatchObject({ role: "main" });
    expect(store.getSnapshot().doc!.layers.at(-1)).toMatchObject({ name: "T Kopie", role: null });
  });

  it("behandelt Medien wie die einzelne Kopie", () => {
    const store = createEditorStore({ doc: groupedDoc([{ ...shape("v", 3, 0, 0), type: "video", media_id: 3, audio: true, loop: false,
      fit: "cover", media_list: { ids: [3, 4] } } as unknown as CompositionLayer]) });
    duplicateLayers(store, ["v", "b"]);
    const copy = store.getSnapshot().doc!.layers.find((layer) => layer.name === "V Kopie")!;
    expect(copy).toMatchObject({ media_id: 3, audio: false });
    expect(copy).not.toHaveProperty("media_list");
  });
});

describe("Ziehen auf der Bühne", () => {
  function stage(store: EditorStore) {
    const node = document.createElement("div");
    node.getBoundingClientRect = () => ({ width: 1000, height: 1000, left: 0, top: 0, right: 1000, bottom: 1000, x: 0, y: 0, toJSON: () => ({}) });
    let guides: Array<{ axis: string; value: number }> = [];
    let time = 0;
    attachDragResize(node, {
      getLayers: () => store.getSnapshot().doc!.layers.map((layer) => ({ ...layer, locked: store.getSnapshot().lockedLayers.has(layer.id) })),
      getCanvasSize: () => ({ w: 1920, h: 1080 }), getSelection: () => store.getSnapshot().selectedLayerIds,
      onSelect: (id, mode) => selectLayer(store, id, mode), onLocked: (ids) => { refuseLocked(store, ids); },
      onChange: (geometries, next) => { guides = next; store.actions.setGeometries(geometries, { transient: true }); },
      onCommit: () => store.actions.commitGeometryDrag()
    });
    const fire = (name: string, init: MouseEventInit, target: Element = node): void => {
      const event = new MouseEvent(name, { bubbles: true, cancelable: true, ...init });
      Object.defineProperties(event, { pointerId: { value: 1 }, timeStamp: { value: time } });
      target.dispatchEvent(event);
    };
    const press = (id: string, init: MouseEventInit = {}): void => {
      const element = document.createElement("div");
      element.dataset.layerId = id;
      node.replaceChildren(element);
      time += 100;
      fire("pointerdown", { clientX: 0, clientY: 0, ...init }, element);
    };
    return { fire, press, wait: () => { time += 2_000; }, guides: () => guides,
      click: (id: string, init: MouseEventInit = {}) => { press(id, init); fire("pointerup", init); },
      drag: (id: string, dx: number, dy: number, init: MouseEventInit = {}) => {
        press(id, init);
        fire("pointermove", { clientX: dx * 10, clientY: dy * 10, ...init });
        fire("pointerup", init);
      } };
  }

  it("verschiebt alle gewählten in einem Schritt", () => {
    const store = createEditorStore({ doc: plainDoc() });
    const { click, drag } = stage(store);
    click("a");
    click("b", { shiftKey: true });
    click("c", { ctrlKey: true });
    drag("b", 7, 3, { altKey: true });
    expect([place(store, "a"), place(store, "b"), place(store, "c")]).toEqual([[17, 13], [38, 15], [67, 44.5]]);
    expect(chosen(store)).toEqual(["a", "b", "c"]);
    store.actions.undo();
    expect(store.getSnapshot().doc).toEqual(plainDoc());
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("rastet mit der gemeinsamen Umrandung ein, nie an Mitgewählten", () => {
    const store = createEditorStore({ doc: plainDoc() });
    const { press, fire, guides } = stage(store);
    store.actions.setSelectedLayers(["a", "c"]);
    press("c");
    // Die Umrandung reicht von 10 bis 70; ihre linke Kante kommt an die linke Kante von `b` (31).
    fire("pointermove", { clientX: 214, clientY: 200 });
    expect([place(store, "a")[0], place(store, "c")[0]]).toEqual([31, 81]);
    expect(guides()).toContainEqual({ axis: "x", value: 31 });
    // Nur `b` und die Leinwand sind Ziele: Bei 5 liegt keines, wohl aber fast die alte Stelle der Mitgewählten.
    fire("pointermove", { clientX: 46, clientY: 200 });
    expect(place(store, "a")[0]).toBe(14.6);
    expect(guides().filter((guide) => guide.axis === "x")).toEqual([]);
    fire("pointerup", {});
  });

  it("begrenzt den gemeinsamen Versatz am Rand", () => {
    const store = createEditorStore({ doc: groupedDoc() });
    const { drag } = stage(store);
    drag("a", 300, 300);
    expect([place(store, "a"), place(store, "c")]).toEqual([[100, 118.5], [150, 150]]);
    drag("c", -900, -900);
    expect([place(store, "a"), place(store, "c")]).toEqual([[-50, -50], [0, -18.5]]);
  });

  it("wählt bei einem Klick ohne Zug nur die Ebene oder ihre Gruppe, bei einem Doppelklick das Mitglied", () => {
    const store = createEditorStore({ doc: groupedDoc() });
    const { click, wait } = stage(store);
    click("b");
    wait();
    click("a", { shiftKey: true });
    expect(chosen(store)).toEqual(["a", "b", "c"]);
    click("b");
    expect(chosen(store)).toEqual(["b"]);
    click("c");
    expect(chosen(store)).toEqual(["a", "c"]);
    wait();
    click("c");
    expect(chosen(store)).toEqual(["a", "c"]);
    click("c");
    expect(chosen(store)).toEqual(["c"]);
  });

  it("zählt zwei schnelle Klicks nur an derselben Stelle als Doppelklick", () => {
    const store = createEditorStore({ doc: groupedDoc() });
    const { click } = stage(store);
    click("c");
    click("c", { clientX: 60, clientY: 0 });
    expect(chosen(store)).toEqual(["a", "c"]);
    click("c", { clientX: 62, clientY: 1 });
    expect(chosen(store)).toEqual(["c"]);
  });

  it("entfernt eine Gruppe mit nur einem Mitglied erst mit einer echten Bewegung, im selben Schritt", () => {
    const doc = plainDoc();
    doc.layers[0]!.group = "g";
    const store = createEditorStore({ doc });
    const { press, fire, drag } = stage(store);
    press("a");
    fire("pointermove", { clientX: 50, clientY: 50, altKey: true });
    fire("pointermove", { clientX: 0, clientY: 0, altKey: true });
    fire("pointerup", {});
    expect(store.getSnapshot().doc).toEqual(doc);
    expect(store.getSnapshot()).toMatchObject({ dirty: false, canUndo: false });
    drag("a", 5, 5, { altKey: true });
    expect(place(store, "a")).toEqual([15, 15]);
    expect(layerOf(store, "a").group).toBeUndefined();
    store.actions.undo();
    expect(store.getSnapshot().doc).toEqual(doc);
    expect(store.getSnapshot().canUndo).toBe(false);
    store.actions.setGeometry("a", { x: 10, y: 10, w: 20, h: 10 });
    expect(layerOf(store, "a").group).toBeUndefined();
  });

  it("behandelt Umschalt beim Ziehen wie bisher und erst ohne Bewegung als Auswahl", () => {
    const store = createEditorStore({ doc: plainDoc() });
    const { drag, press, fire } = stage(store);
    store.actions.setSelectedLayers(["a"]);
    drag("b", 10, 10, { shiftKey: true, altKey: true });
    expect(chosen(store)).toEqual(["b"]);
    expect([place(store, "a"), place(store, "b")]).toEqual([[10, 10], [41, 22]]);
    press("c", { shiftKey: true });
    expect(chosen(store)).toEqual(["b"]);
    fire("pointermove", { clientX: 1, clientY: 1, shiftKey: true });
    fire("pointerup", { shiftKey: true });
    expect(chosen(store)).toEqual(["b", "c"]);
    expect(place(store, "c")).toEqual([60, 41.5]);
  });

  it("lässt eine Gruppe mit gesperrtem Mitglied stehen und nennt den Grund", () => {
    const store = createEditorStore({ doc: groupedDoc() });
    store.actions.toggleLockedLayer("c");
    const { drag } = stage(store);
    drag("a", 10, 10);
    expect(store.getSnapshot().doc).toEqual(groupedDoc());
    expect(getToastSnapshot()?.content).toContain("„C“ ist gesperrt");
  });
});

describe("Editor", () => {
  function open(doc: AlertDocument): EditorStore {
    const store = createEditorStore({ doc });
    store.actions.setEditorOpen(true);
    renderDashboard(<AlertEditor store={store} media={[]} voices={[]} onClose={() => undefined} onOpenScene={() => undefined}
      onPreviewTypeChange={() => undefined} onReloadAlert={() => undefined} onReloadConfig={() => undefined}
      alertReloading={false} configReloading={false} testSending={false} onSendTest={() => undefined}
      savedSceneSize={{ w: 1920, h: 1080 }} sceneSizeDraft={false} backgroundPending={false} onBackgroundChange={() => undefined} />);
    return store;
  }
  const row = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-layer-list] [data-layer-id="${id}"] .layer-select`)!;
  const click = (target: Element | string, init: MouseEventInit = { detail: 1 }): void => {
    act(() => { fireEvent.click(typeof target === "string" ? document.querySelector(target)! : target, init); });
  };
  const key = (target: Element, name: string, init: KeyboardEventInit = {}): boolean => {
    let isFree = true;
    act(() => { isFree = fireEvent.keyDown(target, { key: name, ...init }); });
    return isFree;
  };

  it("zeigt bei mehreren keine Einzeleinstellungen und Griffe nur bei einer Ebene", () => {
    const store = open(groupedDoc());
    const frames = () => document.querySelectorAll(".selection-frame").length;
    const handles = () => document.querySelectorAll("[data-resize]").length;
    expect(document.querySelector("[data-selection-panel] h4")!.textContent).toBe("Gruppe 1 · 2 Ebenen gewählt");
    expect(document.querySelector('[data-editor-panel="layer"] [data-property]')).toBeNull();
    expect([frames(), handles()]).toEqual([2, 0]);
    expect(row("a").getAttribute("aria-label")).toBe("A, Form · Fläche, Gruppe 1");
    expect(row("b").getAttribute("aria-label")).toBe("B, Form · Fläche");
    click(row("b"));
    expect(document.querySelector("[data-selection-panel]")).toBeNull();
    expect([frames(), handles()]).toEqual([1, 8]);
    click(row("a"), { detail: 1, shiftKey: true });
    expect(document.querySelector("[data-selection-panel] h4")!.textContent).toBe("3 Ebenen gewählt");
    click('[data-selection-action="ungroup"]');
    click('[data-selection-action="group"]');
    expect(new Set(groupsOf(store))).toEqual(new Set(["group_1"]));
    act(() => store.actions.toggleLockedLayer("b"));
    expect(document.querySelector("[data-selection-locked]")!.textContent).toContain("„B“ ist gesperrt");
    expect(document.querySelector<HTMLButtonElement>('[data-selection-action="remove"]')!.disabled).toBe(true);
  });

  it("wählt in der Liste mit Tastatur, Doppelklick und „Mehrere wählen“", () => {
    const store = open(groupedDoc());
    // Ein Klick per Tastatur hat `detail` 0.
    click(row("b"), { detail: 0 });
    click(row("a"), { detail: 0 });
    expect(chosen(store)).toEqual(["a", "c"]);
    click(row("a"), { detail: 0 });
    expect(chosen(store)).toEqual(["a"]);
    key(row("b"), "Enter", { ctrlKey: true });
    expect(chosen(store)).toEqual(["a", "b"]);
    key(row("b"), " ", { shiftKey: true });
    expect(chosen(store)).toEqual(["a"]);

    click(row("c"));
    act(() => { fireEvent.doubleClick(row("c")); });
    expect(chosen(store)).toEqual(["c"]);
    expect(document.querySelector(".layer-row input")).toBeNull();
    act(() => { fireEvent.doubleClick(row("c")); });
    expect(document.querySelector(".layer-row input")).not.toBeNull();

    click("[data-pick-several]");
    click(row("b"));
    expect(chosen(store)).toEqual(["b", "c"]);
  });

  it("wählt in der Zeitleiste wie auf der Bühne", () => {
    const store = open(groupedDoc());
    const track = (id: string) => document.querySelector(`[data-timeline-track="${id}"]`)!;
    click(track("b"));
    click(track("a"));
    expect(chosen(store)).toEqual(["a", "c"]);
    act(() => { fireEvent.doubleClick(track("a")); });
    expect(chosen(store)).toEqual(["a"]);
    click(track("b"), { detail: 1, ctrlKey: true });
    expect(chosen(store)).toEqual(["a", "b"]);
  });

  it("bewegt, gruppiert und löscht mit Tasten, aber nicht in Textfeldern und während eines Zugs", () => {
    const store = open(plainDoc());
    act(() => store.actions.setSelectedLayers(["a", "c"]));
    key(row("a"), "ArrowRight");
    key(document.body, "ArrowDown");
    expect([place(store, "a"), place(store, "c")]).toEqual([[10.5, 10.5], [60.5, 42]]);
    // Eine Zeile außerhalb der Auswahl bewegt nur ihre Ebene.
    key(row("b"), "ArrowRight");
    expect([place(store, "a")[0], place(store, "b")[0]]).toEqual([10.5, 31.5]);

    expect(key(document.querySelector("[data-alert-name]")!, "g", { ctrlKey: true })).toBe(true);
    act(() => store.actions.beginHistoryTransaction());
    expect(key(document.body, "g", { ctrlKey: true })).toBe(false);
    act(() => store.actions.commitHistoryTransaction());
    expect(groupsOf(store)).toEqual([undefined, undefined, undefined]);
    expect(key(document.body, "g", { ctrlKey: true })).toBe(false);
    expect(groupsOf(store)).toEqual(["group_1", undefined, "group_1"]);
    key(document.body, "G", { metaKey: true, shiftKey: true });
    expect(groupsOf(store)).toEqual([undefined, undefined, undefined]);
    key(document.body, "Delete");
    expect(store.getSnapshot().doc!.layers.map((layer) => layer.id)).toEqual(["b"]);
  });
});
