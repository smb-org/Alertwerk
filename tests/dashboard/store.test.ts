import { describe, expect, it } from "vitest";
import { createEditorStore } from "../../src/dashboard/editor/store";
import { layerColorEdit } from "../../src/dashboard/editor/layer-colors";
import type { AlertDocument } from "../../src/shared/types";

const doc: AlertDocument = {
  v: 2,
  volume: 0.8,
  sound_media_id: null,
  ai: { enabled: false, prompt: "" },
  tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
  duration: { mode: "fixed", min_ms: 2_000, max_ms: 2_000 },
  layers: [{
    id: "layer_1", name: "Text", type: "text", x: 10, y: 20, w: 30, h: 15, z: 0, opacity: 1,
    enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 },
    states: ["normal"], text: "Hallo", role: null, font: "Schibsted Grotesk", weight: 700, size_pct: 8,
    color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle", max_lines: 2, bg: null
  }]
};

describe("editor store history", () => {
  it("records transient geometry as one history entry per drag", () => {
    const store = createEditorStore({ doc });

    store.actions.setGeometry("layer_1", { x: 12, y: 22, w: 30, h: 15 }, { transient: true });
    store.actions.setGeometry("layer_1", { x: 15, y: 25, w: 30, h: 15 }, { transient: true });
    store.actions.setGeometry("layer_1", { x: 17, y: 27, w: 30, h: 15 }, { transient: true });
    store.actions.commitGeometryDrag();

    expect(store.getSnapshot().doc?.layers[0]).toMatchObject({ x: 17, y: 27, w: 30, h: 15 });
    expect(store.actions.undo()).toBe(true);
    expect(store.getSnapshot().doc?.layers[0]).toMatchObject({ x: 10, y: 20, w: 30, h: 15 });
    expect(store.actions.undo()).toBe(false);
  });

  it("resets layer visibility and locks when a different alert document opens", () => {
    const store = createEditorStore({ doc });
    store.actions.toggleHiddenLayer("layer_1");
    store.actions.toggleLockedLayer("layer_1");

    store.actions.setDocument(doc, "Second alert", { id: 2, recordId: "second", revision: 1 });

    expect(store.getSnapshot().hiddenLayers.has("layer_1")).toBe(false);
    expect(store.getSnapshot().lockedLayers.has("layer_1")).toBe(false);
  });

  it("starts without a preview media choice and keeps it out of dirty and history", () => {
    const store = createEditorStore({ doc });
    expect(store.getSnapshot().preview.media).toBeNull();
    store.actions.setPreview({ media: { layerId: "layer_1", mediaId: 7 } });
    expect(store.getSnapshot().preview.media).toEqual({ layerId: "layer_1", mediaId: 7 });
    expect(store.getSnapshot().dirty).toBe(false);
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("drops the preview choice when undo removes its layer, and keeps it when the layer survives", () => {
    const store = createEditorStore({ doc });
    store.actions.mutate((draft) => { draft.layers.push({ ...structuredClone(draft.layers[0]!), id: "layer_2", name: "Zweit" }); });
    store.actions.setPreview({ media: { layerId: "layer_2", mediaId: 7 } });
    expect(store.getSnapshot().preview.media).toEqual({ layerId: "layer_2", mediaId: 7 });
    expect(store.actions.undo()).toBe(true);
    expect(store.getSnapshot().doc?.layers.map((layer) => layer.id)).toEqual(["layer_1"]);
    expect(store.getSnapshot().preview.media).toBeNull();
    expect(store.actions.redo()).toBe(true);
    expect(store.getSnapshot().preview.media).toBeNull();

    store.actions.setPreview({ media: { layerId: "layer_1", mediaId: 3 } });
    store.actions.mutate((draft) => { draft.layers[0]!.x = 40; });
    expect(store.actions.undo()).toBe(true);
    expect(store.getSnapshot().preview.media).toEqual({ layerId: "layer_1", mediaId: 3 });
  });
});

describe("editor panel tab", () => {
  it("changes to the layer tab on every selection unless the tab is kept", () => {
    const store = createEditorStore({ doc });
    store.actions.setPanelTab("alert");
    store.actions.setSelectedLayer("layer_1", { keepTab: true });
    expect(store.getSnapshot().panelTab).toBe("alert");
    store.actions.setSelectedLayer("layer_1");
    expect(store.getSnapshot().panelTab).toBe("layer");
  });

  it("starts a new alert on the alert tab and keeps the tab out of history and dirty state", () => {
    const store = createEditorStore();
    store.actions.setDocument(doc, "Neu");
    expect(store.getSnapshot().panelTab).toBe("alert");
    store.actions.setPanelTab("layer");
    expect(store.getSnapshot()).toMatchObject({ dirty: false, canUndo: false });
    store.actions.markSaved(doc, "Neu", { id: 3, recordId: "x", revision: 1 });
    expect(store.getSnapshot().panelTab).toBe("layer");
    store.actions.setDocument(doc, "Alt", { id: 3, recordId: "x", revision: 1 });
    expect(store.getSnapshot().panelTab).toBe("layer");
    store.actions.setDocument(null, "Neuer Alert");
    expect(store.getSnapshot().panelTab).toBe("layer");
  });

  it("does not count a different key order as a change", () => {
    const anchored: AlertDocument = { ...doc, layers: [{ start: "after_voice", ...doc.layers[0]! } as AlertDocument["layers"][number]] };
    const store = createEditorStore({ doc: anchored });
    store.actions.mutate((next) => { delete next.layers[0]!.start; });
    expect(store.getSnapshot().dirty).toBe(true);
    store.actions.mutate((next) => { next.layers[0]!.start = "after_voice"; });
    expect(store.getSnapshot().dirty).toBe(false);
  });

  it("reports an open history transaction and an open canvas drag as dragging", () => {
    const store = createEditorStore({ doc });
    expect(store.isDragging()).toBe(false);
    store.actions.beginHistoryTransaction();
    expect(store.isDragging()).toBe(true);
    store.actions.commitHistoryTransaction();
    expect(store.isDragging()).toBe(false);
    store.actions.setGeometry("layer_1", { x: 12, y: 22, w: 30, h: 15 }, { transient: true });
    expect(store.isDragging()).toBe(true);
    store.actions.commitGeometryDrag();
    expect(store.isDragging()).toBe(false);
  });

  it("ends an open history transaction with another document", () => {
    const store = createEditorStore({ doc });
    store.actions.beginHistoryTransaction();
    store.actions.setDocument(doc, "Anderer");
    expect(store.isDragging()).toBe(false);
  });
});

describe("Revision nach dem Platzieren in einer Szene", () => {
  it("zieht nur die Revision desselben Alerts nach und lässt Entwurf und Verlauf stehen", () => {
    const store = createEditorStore({ doc, name: "Alert", alert: { id: 7, recordId: "r", revision: 1 } });
    store.actions.setName("Entwurf");
    store.actions.adoptRevision({ id: 7, recordId: "r", revision: 2 }, 1);
    expect(store.getSnapshot()).toMatchObject({ name: "Entwurf", dirty: true, canUndo: true, alert: { id: 7, recordId: "r", revision: 2 } });
    // Falsche Revision davor, anderer Alert, wiedervergebene Nummer.
    store.actions.adoptRevision({ id: 7, recordId: "r", revision: 9 }, 1);
    store.actions.adoptRevision({ id: 8, recordId: "r", revision: 9 }, 2);
    store.actions.adoptRevision({ id: 7, recordId: "neu", revision: 9 }, 2);
    expect(store.getSnapshot().alert).toEqual({ id: 7, recordId: "r", revision: 2 });
  });
});

describe("Antwort auf „Speichern“ mitten in einem Zug", () => {
  const saved = { id: 7, recordId: "r", revision: 2 };
  const place = (x: number) => ({ x, y: 20, w: 30, h: 15 });
  const steps = (store: ReturnType<typeof createEditorStore>): number => {
    let count = 0;
    while (store.actions.undo()) count += 1;
    return count;
  };

  /** Eine Änderung ist gesendet, der Zug läuft, dann kommt die Antwort. */
  function colorDrag() {
    const store = createEditorStore({ doc, name: "Alert", alert: { id: 7, recordId: "r", revision: 1 } });
    const edit = layerColorEdit(store, "layer_1", "color");
    edit.onCommit("#111111");
    const sent = store.getSnapshot().doc!;
    edit.onPreview("#222222");
    const during = store.getSnapshot().doc;
    store.actions.acknowledgeSaved(sent, "Alert", "Alert", saved);
    expect(store.isDragging()).toBe(true);
    expect(store.getSnapshot().doc).toEqual(during);
    expect(store.getSnapshot()).toMatchObject({ dirty: true, alert: saved, editorConflict: false });
    return { store, edit, color: () => (store.getSnapshot().doc!.layers[0] as { color: string }).color };
  }

  it("macht aus einem übernommenen Farbzug genau einen Schritt auf dem gespeicherten Stand", () => {
    const { store, edit, color } = colorDrag();
    edit.onPreview("#333333");
    edit.onCommit("#444444");
    expect(store.getSnapshot()).toMatchObject({ dirty: true, canUndo: true, canRedo: false });
    expect(steps(store)).toBe(1);
    expect(color()).toBe("#111111");
    expect(store.getSnapshot().dirty).toBe(false);
    expect(store.actions.redo()).toBe(true);
    expect(color()).toBe("#444444");
    expect(store.actions.redo()).toBe(false);
  });

  it("hinterlässt nach Escape keinen Schritt, auch nicht für Wiederholen", () => {
    const { store, edit, color } = colorDrag();
    edit.onPreview("#333333");
    edit.onCancel();
    expect(color()).toBe("#111111");
    expect(store.getSnapshot()).toMatchObject({ dirty: false, canUndo: false, canRedo: false });
    expect(steps(store)).toBe(0);
    expect(store.actions.redo()).toBe(false);
    expect(color()).toBe("#111111");
  });

  it("macht aus einem Zug auf der Bühne genau einen Schritt", () => {
    const store = createEditorStore({ doc, name: "Alert", alert: { id: 7, recordId: "r", revision: 1 } });
    store.actions.setGeometry("layer_1", place(12), { transient: true });
    const during = store.getSnapshot().doc;
    store.actions.acknowledgeSaved(doc, "Alert", "Alert", saved);
    expect(store.getSnapshot()).toMatchObject({ dirty: true, canUndo: false });
    expect(store.getSnapshot().doc).toBe(during);
    store.actions.setGeometry("layer_1", place(17), { transient: true });
    store.actions.commitGeometryDrag();
    expect(store.getSnapshot()).toMatchObject({ dirty: true, canUndo: true, canRedo: false });
    expect(steps(store)).toBe(1);
    expect(store.getSnapshot().doc!.layers[0]!.x).toBe(10);
    expect(store.getSnapshot().dirty).toBe(false);
    expect(store.actions.redo()).toBe(true);
    expect(store.getSnapshot().doc!.layers[0]!.x).toBe(17);
    expect(store.actions.redo()).toBe(false);
  });

  it("behält eine Änderung zwischen Senden und Zugbeginn als eigenen Schritt", () => {
    const store = createEditorStore({ doc, name: "Alert", alert: { id: 7, recordId: "r", revision: 1 } });
    const edit = layerColorEdit(store, "layer_1", "color");
    store.actions.setGeometry("layer_1", place(40));
    edit.onPreview("#222222");
    store.actions.acknowledgeSaved(doc, "Alert", "Alert", saved);
    expect(store.getSnapshot()).toMatchObject({ dirty: true, canUndo: true });
    edit.onCommit("#444444");
    expect(store.actions.undo()).toBe(true);
    expect(store.getSnapshot().doc!.layers[0]).toMatchObject({ x: 40, color: "#ffffff" });
    expect(store.actions.undo()).toBe(true);
    expect(store.getSnapshot().doc!.layers[0]).toMatchObject({ x: 10, color: "#ffffff" });
    expect(store.getSnapshot()).toMatchObject({ dirty: false, canUndo: false });
  });
});
