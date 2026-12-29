import { BoundedHistory, clampGeometry, type Geometry } from "../../editor";
import type { AlertDocument, RenderState } from "../../shared/types";
import { dropSingleGroups, layerUnit } from "./layer-groups";
import type { VoiceAudio, VoiceAudios } from "./preview";

export interface EditorAlertIdentity {
  id: number | null;
  recordId: string;
  revision: number;
}

export interface EditorBoxState {
  w: number;
  h: number;
  preset: string;
  savedW: number;
  savedH: number;
  savedPreset: string;
  revision: number;
  blockTerms: string[];
}

/** Which tab of the right panel is shown. Pure editor state: not part of document, history or `dirty`. */
export type PanelTab = "layer" | "alert";

/** A field another part of the editor leads to: the main text, or a setting of the voice. */
export type RevealTarget = "main-text" | "voice" | "announcement" | "message";

export interface EditorSnapshot {
  doc: AlertDocument | null;
  name: string;
  /** All chosen layers; the one chosen last comes last. */
  selectedLayerIds: readonly string[];
  /** The chosen layer if it is the only one, otherwise `null`. */
  selectedLayerId: string | null;
  panelTab: PanelTab;
  /** The last way to a field; the inspector follows every new object once. */
  reveal: { target: RevealTarget } | null;
  alert: EditorAlertIdentity;
  /** Counts up whenever another alert or a new one is loaded; saving and reloading the same alert keep it. */
  openCount: number;
  savedSnapshot: string;
  dirty: boolean;
  box: EditorBoxState;
  boxDirty: boolean;
  zoom: string;
  /**
   * `waiting`: playing, but clock and sound hold until the voice is there (`preview-voice.ts`) and the videos at its
   * start are ready (at most the start reserve of the scene, see `previewStartWaitMs`); always `false` while not playing.
   */
  preview: { playing: boolean; waiting: boolean; loop: boolean; sound: boolean; state: RenderState; type: string;
    media: { layerId: string; mediaId: number } | null;
    /** Nur Vorschau: sehr lange Namen und große Zahlen. */
    extreme?: boolean;
    /** Eigene Testwerte je Ereignisart für Vorschau, Stimme und Test in OBS; Pfade wie in `test-values.ts`. */
    testValues?: Record<string, Record<string, string>>;
    /** `waiting`, weil die Stimme noch geholt wird. */
    loadingVoice?: boolean };
  /** Beim Abspielen geholte Stimmen; sie bleiben, bis die Seite verlassen wird. */
  voiceAudios: VoiceAudios;
  canUndo: boolean;
  canRedo: boolean;
  hiddenLayers: ReadonlySet<string>;
  lockedLayers: ReadonlySet<string>;
  invalidLayerIds: ReadonlySet<string>;
  configConflict: boolean;
  configConflictRevision: number | null;
  editorConflict: boolean;
  editorOpen: boolean;
  overlayUrl: string;
}

interface EditorHistoryEntry {
  doc: AlertDocument | null;
  name: string;
}

export interface EditorStoreOptions {
  doc?: AlertDocument;
  name?: string;
  box?: Partial<EditorBoxState>;
  alert?: Partial<EditorAlertIdentity>;
}

export interface EditorStore {
  getSnapshot: () => EditorSnapshot;
  subscribe: (listener: () => void) => () => void;
  subscribeTime: (listener: () => void) => () => void;
  getTimeSnapshot: () => number;
  /** A history transaction or a drag on the canvas is open: the document holds an unfinished step. */
  isDragging: () => boolean;
  actions: {
    mutate: (change: (doc: AlertDocument) => void, history?: "push" | "debounced" | "none") => void;
    setGeometry: (layerId: string, geometry: Geometry, options?: { transient?: boolean }) => void;
    /** Several layers at once, in one step. */
    setGeometries: (geometries: ReadonlyMap<string, Geometry>, options?: { transient?: boolean }) => void;
    commitGeometryDrag: () => void;
    beginHistoryTransaction: () => void;
    commitHistoryTransaction: () => void;
    setDocument: (doc: AlertDocument | null, name: string, alert?: Partial<EditorAlertIdentity>, saved?: boolean) => void;
    setName: (name: string, history?: "push" | "debounced" | "none") => void;
    /** Shows the layer tab, also for the layer that is already chosen; `keepTab` is for choices nobody made by hand. */
    setSelectedLayer: (id: string | null, options?: { keepTab?: boolean }) => void;
    setSelectedLayers: (ids: readonly string[]) => void;
    setPanelTab: (tab: PanelTab) => void;
    /** Opens the tab of a field, scrolls to it and focuses it; changes nothing in the document. */
    reveal: (target: RevealTarget) => void;
    setBox: (box: Partial<EditorBoxState>) => void;
    setBoxSaved: (box: Partial<EditorBoxState>, options?: { preserveConflict?: boolean }) => void;
    acknowledgeBoxSaved: (submitted: { w: number; h: number; preset: string }, metadata: { revision: number; blockTerms: string[] }) => void;
    setZoom: (zoom: string) => void;
    setPreview: (preview: Partial<EditorSnapshot["preview"]>) => void;
    setPreviewTime: (milliseconds: number) => void;
    /** `null` vergisst eine Stimme, deren Datei sich nicht laden ließ. */
    setVoiceAudio: (key: string, audio: VoiceAudio | null) => void;
    setOverlayUrl: (url: string) => void;
    setConflict: (kind: "box" | "editor", visible: boolean, revision?: number) => void;
    setEditorOpen: (open: boolean) => void;
    setInvalidLayer: (id: string, invalid: boolean) => void;
    toggleHiddenLayer: (id: string) => void;
    toggleLockedLayer: (id: string) => void;
    markSaved: (doc: AlertDocument, name: string, alert: EditorAlertIdentity) => void;
    acknowledgeSaved: (submittedDoc: AlertDocument, submittedName: string, canonicalName: string, alert: EditorAlertIdentity,
      editorDoc?: AlertDocument) => void;
    /** The saved alert went from `from` to `revision` and its document is still the same, so a draft of it stays savable. */
    adoptRevision: (alert: EditorAlertIdentity, from: number) => void;
    undo: () => boolean;
    redo: () => boolean;
    clearHistory: () => void;
  };
}

const defaultBox: EditorBoxState = {
  w: 1920, h: 1080, preset: "16:9", savedW: 1920, savedH: 1080, savedPreset: "16:9", revision: 1, blockTerms: []
};

const defaultDoc: AlertDocument = {
  v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
  tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
  duration: { mode: "media", min_ms: 4_000, max_ms: 15_000 }, layers: []
};

export function createEditorStore(options: EditorStoreOptions = {}): EditorStore {
  const listeners = new Set<() => void>();
  const timeListeners = new Set<() => void>();
  let timeSnapshot = 0;
  let history = new BoundedHistory<EditorHistoryEntry>({ doc: options.doc ?? defaultDoc, name: options.name ?? "Neuer Alert" });
  let historyBack = 0;
  let historyForward = 0;
  let geometryDragStart: string | null = null;
  let transactionStart: string | null = null;
  let textHistoryTimer: ReturnType<typeof setTimeout> | undefined;
  let state = makeSnapshot(options);
  let snapshot = state;

  function publish(): void {
    snapshot = state;
    for (const listener of listeners) listener();
  }

  function update(next: Partial<EditorSnapshot>): void {
    state = { ...state, ...next };
    state.dirty = isDirty(state);
    state.boxDirty = isBoxDirty(state.box);
    state.canUndo = historyBack > 0;
    state.canRedo = historyForward > 0;
    publish();
  }

  function pushHistory(entry: EditorHistoryEntry): void {
    history.push(entry);
    historyBack = Math.min(50, historyBack + 1);
    historyForward = 0;
  }

  function historyMove(direction: "undo" | "redo"): boolean {
    flushTextHistory();
    if (direction === "undo" ? historyBack === 0 : historyForward === 0) return false;
    const result = direction === "undo" ? history.undo() : history.redo();
    if (!result) return false;
    if (direction === "undo") { historyBack -= 1; historyForward += 1; }
    else { historyBack += 1; historyForward -= 1; }
    state = { ...state, doc: result.doc, name: result.name, preview: previewFor(state.preview, result.doc),
      ...selection(selectionAfterStep(state, result.doc)) };
    state.dirty = isDirty(state);
    state.canUndo = historyBack > 0;
    state.canRedo = historyForward > 0;
    publish();
    return true;
  }

  /** At the end of a change, not on the way: a drag back to where it began is no change. */
  function tidyGroups(): void {
    if (!state.doc) return;
    const doc = clone(state.doc);
    dropSingleGroups(doc);
    state = { ...state, doc };
    state.dirty = isDirty(state);
  }

  function commitGeometryDrag(): void {
    if (geometryDragStart === null) return;
    const before = geometryDragStart;
    geometryDragStart = null;
    if (before !== editorState(state)) {
      tidyGroups();
      pushHistory(historyEntry(state));
      state = { ...state, canUndo: true, canRedo: false };
      publish();
    }
  }

  function commitHistoryTransaction(): void {
    if (transactionStart === null) return;
    const before = transactionStart;
    transactionStart = null;
    if (before !== editorState(state)) {
      tidyGroups();
      pushHistory(historyEntry(state));
      state = { ...state, canUndo: true, canRedo: false };
      publish();
    }
  }

  function flushTextHistory(): void {
    if (textHistoryTimer === undefined) return;
    clearTimeout(textHistoryTimer);
    textHistoryTimer = undefined;
    if (state.doc) {
      pushHistory(historyEntry(state));
      state.canUndo = true;
      state.canRedo = false;
    }
  }

  const actions: EditorStore["actions"] = {
    mutate(change, historyMode = "push") {
      if (!state.doc) return;
      if (historyMode === "push") flushTextHistory();
      else if (textHistoryTimer !== undefined) {
        clearTimeout(textHistoryTimer);
        textHistoryTimer = undefined;
      }
      const doc = clone(state.doc);
      const before = JSON.stringify(doc);
      change(doc);
      if (before === JSON.stringify(doc)) return;
      if (transactionStart === null) dropSingleGroups(doc);
      state = { ...state, doc, preview: previewFor(state.preview, doc) };
      if (historyMode === "push") pushHistory(historyEntry(state));
      else if (historyMode === "debounced") {
        textHistoryTimer = setTimeout(() => {
          textHistoryTimer = undefined;
          pushHistory(historyEntry(state));
          state.canUndo = true;
          state.canRedo = false;
          publish();
        }, 500);
      }
      state.dirty = isDirty(state);
      state.canUndo = state.canUndo || historyMode === "push";
      if (historyMode === "push") state.canRedo = false;
      publish();
    },
    setGeometry(layerId, geometry, opts) { actions.setGeometries(new Map([[layerId, geometry]]), opts); },
    setGeometries(geometries, opts = {}) {
      if (!state.doc?.layers.some((item) => geometries.has(item.id))) return;
      if (opts.transient && geometryDragStart === null) geometryDragStart = editorState(state);
      const before = JSON.stringify(state.doc);
      const doc = clone(state.doc);
      for (const layer of doc.layers) {
        const geometry = geometries.get(layer.id);
        if (geometry) Object.assign(layer, clampGeometry(geometry));
      }
      state = { ...state, doc };
      state.dirty = isDirty(state);
      state.canUndo = historyBack > 0;
      state.canRedo = historyForward > 0;
      if (opts.transient) {
        snapshot = state;
        return;
      }
      if (!opts.transient) {
        if (geometryDragStart !== null) commitGeometryDrag();
        else {
          if (before !== JSON.stringify(doc)) tidyGroups();
          pushHistory(historyEntry(state));
          state.canUndo = true;
          state.canRedo = false;
        }
      }
      publish();
    },
    commitGeometryDrag,
    beginHistoryTransaction() { flushTextHistory(); transactionStart = editorState(state); },
    commitHistoryTransaction,
    setDocument(doc, name, alert = {}, saved = true) {
      flushTextHistory();
      const another = alert.id == null || alert.id !== state.alert.id;
      geometryDragStart = null;
      transactionStart = null;
      const clonedDoc = doc ? clone(doc) : null;
      state = { ...state, doc: clonedDoc, name, ...selection(firstSelection(clonedDoc)),
        alert: { id: alert.id ?? null, recordId: alert.recordId ?? "", revision: alert.revision ?? 0 },
        panelTab: clonedDoc && alert.id == null ? "alert" : "layer",
        reveal: null,
        openCount: another ? state.openCount + 1 : state.openCount,
        hiddenLayers: new Set(), lockedLayers: new Set(),
        preview: { ...state.preview, media: null, ...(another ? { testValues: {} } : {}) },
        savedSnapshot: saved ? editorSnapshotOf(clonedDoc, name) : state.savedSnapshot,
        editorConflict: false, invalidLayerIds: new Set() };
      history = new BoundedHistory(historyEntry(state));
      historyBack = 0;
      historyForward = 0;
      state.dirty = isDirty(state);
      state.canUndo = false;
      state.canRedo = false;
      publish();
    },
    setName(name, historyMode = "push") {
      if (name === state.name) return;
      state = { ...state, name };
      state.dirty = isDirty(state);
      if (historyMode === "push") {
        flushTextHistory();
        pushHistory(historyEntry(state));
        state.canUndo = true;
        state.canRedo = false;
      } else if (historyMode === "debounced") {
        if (textHistoryTimer !== undefined) clearTimeout(textHistoryTimer);
        textHistoryTimer = setTimeout(() => {
          textHistoryTimer = undefined;
          pushHistory(historyEntry(state));
          state.canUndo = true;
          state.canRedo = false;
          publish();
        }, 500);
      }
      publish();
    },
    setSelectedLayer(id, options) { update({ ...selection(id === null ? [] : [id]), ...(options?.keepTab ? {} : { panelTab: "layer" }) }); },
    setSelectedLayers(ids) { update({ ...selection(ids), panelTab: "layer" }); },
    setPanelTab(panelTab) { update({ panelTab }); },
    reveal(target) {
      if (target !== "main-text") { update({ panelTab: "alert", reveal: { target } }); return; }
      const main = state.doc?.layers.find((layer) => layer.type === "text" && layer.role === "main");
      if (main) update({ ...selection([main.id]), panelTab: "layer", reveal: { target } });
    },
    setBox(box) { update({ box: { ...state.box, ...box } }); },
    setBoxSaved(box, options = {}) {
      const next = { ...state.box, ...box };
      next.savedW = next.w;
      next.savedH = next.h;
      next.savedPreset = next.preset;
      const preserveConflict = options.preserveConflict ?? false;
      update({ box: next, configConflict: preserveConflict,
        configConflictRevision: preserveConflict ? state.configConflictRevision : null });
    },
    acknowledgeBoxSaved(submitted, metadata) {
      const next = { ...state.box, savedW: submitted.w, savedH: submitted.h, savedPreset: submitted.preset,
        revision: metadata.revision, blockTerms: [...metadata.blockTerms] };
      state = { ...state, box: next, configConflict: false, configConflictRevision: null };
      state.dirty = isDirty(state);
      state.boxDirty = isBoxDirty(next);
      publish();
    },
    setZoom(zoom) { update({ zoom }); },
    setPreview(preview) {
      const next = { ...state.preview, ...preview };
      if (!next.playing) next.waiting = false;
      if (!next.waiting) delete next.loadingVoice;
      update({ preview: next });
    },
    setPreviewTime(milliseconds) {
      timeSnapshot = milliseconds;
      for (const listener of timeListeners) listener();
    },
    setVoiceAudio(key, audio) {
      const voiceAudios = new Map(state.voiceAudios);
      if (audio) voiceAudios.set(key, audio); else voiceAudios.delete(key);
      update({ voiceAudios });
    },
    setOverlayUrl(overlayUrl) { update({ overlayUrl }); },
    setConflict(kind, visible, revision) {
      if (kind === "box") {
        const conflictRevision = visible ? revision === undefined ? state.configConflictRevision
          : Math.max(state.configConflictRevision ?? 0, revision) : null;
        update({ configConflict: visible, configConflictRevision: conflictRevision });
      } else update({ editorConflict: visible });
    },
    setEditorOpen(open) { update({ editorOpen: open }); },
    setInvalidLayer(id, invalid) {
      const invalidLayerIds = new Set(state.invalidLayerIds);
      if (invalid) invalidLayerIds.add(id); else invalidLayerIds.delete(id);
      update({ invalidLayerIds });
    },
    toggleHiddenLayer(id) {
      const hiddenLayers = new Set(state.hiddenLayers);
      if (hiddenLayers.has(id)) hiddenLayers.delete(id); else hiddenLayers.add(id);
      update({ hiddenLayers });
    },
    toggleLockedLayer(id) {
      const lockedLayers = new Set(state.lockedLayers);
      if (lockedLayers.has(id)) lockedLayers.delete(id); else lockedLayers.add(id);
      update({ lockedLayers });
    },
    markSaved(doc, name, alert) {
      state = { ...state, doc: clone(doc), name, alert, savedSnapshot: editorSnapshotOf(doc, name), editorConflict: false };
      state.dirty = isDirty(state);
      history = new BoundedHistory(historyEntry(state));
      historyBack = 0;
      historyForward = 0;
      state.canUndo = false;
      state.canRedo = false;
      publish();
    },
    acknowledgeSaved(submittedDoc, submittedName, canonicalName, alert, editorDoc = submittedDoc) {
      // Mitten in einem Zug zählt für den Verlauf der Stand an seinem Beginn. Der Zug läuft weiter und schreibt am Ende
      // seinen Schritt; Dokument und Name bleiben deshalb bis dahin stehen.
      const dragStart = transactionStart ?? geometryDragStart;
      const unchanged = (dragStart ?? editorState(state)) === editorSnapshotOf(editorDoc, submittedName);
      const current = dragStart === null ? historyEntry(state) : JSON.parse(dragStart) as EditorHistoryEntry;
      const replace = unchanged && dragStart === null;
      state = { ...state, doc: replace ? clone(submittedDoc) : state.doc, name: replace ? canonicalName : state.name,
        alert, savedSnapshot: editorSnapshotOf(submittedDoc, canonicalName), editorConflict: false };
      history = new BoundedHistory(historyEntry({ ...state, doc: clone(submittedDoc), name: canonicalName }));
      historyBack = 0;
      historyForward = 0;
      if (!unchanged) {
        pushHistory(current);
        state.canUndo = true;
      } else state.canUndo = false;
      state.canRedo = false;
      state.dirty = isDirty(state);
      publish();
    },
    adoptRevision(alert, from) {
      if (state.alert.id !== alert.id || state.alert.recordId !== alert.recordId || state.alert.revision !== from) return;
      update({ alert });
    },
    undo() { return historyMove("undo"); },
    redo() { return historyMove("redo"); },
    clearHistory() {
      history = new BoundedHistory(historyEntry(state));
      historyBack = 0;
      historyForward = 0;
      state.canUndo = false;
      state.canRedo = false;
      publish();
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    subscribeTime(listener) { timeListeners.add(listener); return () => timeListeners.delete(listener); },
    getTimeSnapshot: () => timeSnapshot,
    isDragging: () => transactionStart !== null || geometryDragStart !== null,
    actions
  };
}

function makeSnapshot(options: EditorStoreOptions): EditorSnapshot {
  const box = { ...defaultBox, ...(options.box ?? {}) };
  const doc = options.doc ? clone(options.doc) : null;
  const name = options.name ?? "Neuer Alert";
  const state: EditorSnapshot = {
    doc, name, ...selection(firstSelection(doc)),
    panelTab: "layer", reveal: null,
    openCount: 0,
    alert: { id: options.alert?.id ?? null, recordId: options.alert?.recordId ?? "", revision: options.alert?.revision ?? 0 },
    savedSnapshot: editorSnapshotOf(doc, name), dirty: false,
    box, boxDirty: false, zoom: "100",
    preview: { playing: false, waiting: false, loop: false, sound: false, state: "normal", type: "channel.raid", media: null },
    voiceAudios: new Map(),
    canUndo: false, canRedo: false, hiddenLayers: new Set(), lockedLayers: new Set(), invalidLayerIds: new Set(),
    configConflict: false, configConflictRevision: null, editorConflict: false, editorOpen: false, overlayUrl: ""
  };
  state.dirty = isDirty(state);
  state.boxDirty = isBoxDirty(box);
  return state;
}

function selection(ids: readonly string[]): Pick<EditorSnapshot, "selectedLayerIds" | "selectedLayerId"> {
  return { selectedLayerIds: ids, selectedLayerId: ids.length === 1 ? ids[0]! : null };
}

/** What is chosen when an alert opens; a group as a whole, so that the first drag does not take it apart. */
function firstSelection(doc: AlertDocument | null): string[] {
  const layer = doc?.layers.find((item) => item.id === "panel") ?? doc?.layers[0];
  return doc && layer ? layerUnit(doc, layer.id) : [];
}

/** After undo or redo: the layers that came back, otherwise what is left of the selection. */
function selectionAfterStep(state: EditorSnapshot, doc: AlertDocument | null): readonly string[] {
  if (!doc) return [];
  const before = new Map(state.doc?.layers.map((layer) => [layer.id, layer]));
  const back = doc.layers.filter((layer) => !before.has(layer.id)).map((layer) => layer.id);
  // Other layers went at the same time: the whole content was exchanged, nobody chose all of it.
  const exchanged = [...before.keys()].some((id) => !doc.layers.some((layer) => layer.id === id));
  if (back.length === 1 || (back.length > 1 && !exchanged)) return back;
  // A layer that is in another group than before is chosen with it.
  const left = state.selectedLayerIds.filter((id) => doc.layers.some((layer) => layer.id === id))
    .flatMap((id) => doc.layers.find((layer) => layer.id === id)!.group === before.get(id)?.group ? [id] : layerUnit(doc, id));
  return left.length > 0 ? [...new Set(left)] : firstSelection(doc);
}

/** The preview choice dies with its layer, so a new layer with the same ID never inherits it. */
function previewFor(preview: EditorSnapshot["preview"], doc: AlertDocument | null): EditorSnapshot["preview"] {
  const media = preview.media;
  return media && !doc?.layers.some((layer) => layer.id === media.layerId) ? { ...preview, media: null } : preview;
}

/**
 * Text to compare editor contents with `savedSnapshot`. Object keys are sorted: a field that is removed and set again,
 * like an anchor, moves to the end of its object and is no change.
 */
export function editorSnapshotOf(doc: AlertDocument | null, name: string): string {
  return JSON.stringify({ doc, name }, (_key, value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1))
    : value);
}

function editorState(state: EditorSnapshot): string {
  return editorSnapshotOf(state.doc, state.name);
}

function isDirty(state: EditorSnapshot): boolean {
  return state.doc !== null && editorState(state) !== state.savedSnapshot || isBoxDirty(state.box);
}

function historyEntry(state: EditorSnapshot): EditorHistoryEntry {
  return { doc: clone(state.doc), name: state.name };
}

function isBoxDirty(box: EditorBoxState): boolean {
  return box.w !== box.savedW || box.h !== box.savedH || box.preset !== box.savedPreset;
}

function clone<T>(value: T): T {
  return typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value)) as T;
}
