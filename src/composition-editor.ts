import type { AlertDocument, CompositionLayer, RenderState, ResolvedScene } from "./shared/types";
import { resolveScene, resolveSceneClientSource } from "./shared/compose";
import { BoundedHistory, clampGeometry, orderLayersForEditor, resizeGeometry, snapGeometry,
  snapResizeGeometry, type Geometry, type PositionedLayer } from "./editor";
import { COMPOSITION_PRESETS, STARTER_COMPOSITIONS, type EditorPreset, type StarterComposition } from "./composition-presets";
import { overlayAnimationStyle, overlayCanvasFit, overlayTiming, renderScene } from "./stage";
import { GOOGLE_TTS_VOICES } from "./shared/voice";

// API responses and the resolved scene are JSON documents with runtime-validated shapes.
/* eslint-disable @typescript-eslint/no-explicit-any */

type EditorConfig = {
  channelId: string;
  eventTypes: string[];
  alertBox?: { preset?: string; w?: number; h?: number };
};

type AlertRow = { id: number; record_id: string; name: string; doc: AlertDocument; revision: number };
type MediaRow = { id: number; kind: "image" | "video" | "audio"; name: string; mime: string; bytes: number;
  duration_ms: number | null; url: string; used_by?: Array<{ name: string }> };

export function initCompositionEditor(
  root: HTMLElement,
  cfg: EditorConfig,
  render: typeof renderScene,
  snap: typeof snapGeometry,
  resize: typeof resizeGeometry,
  History: typeof BoundedHistory,
  animationStyle: typeof overlayAnimationStyle,
  timing: typeof overlayTiming,
  resolve: typeof resolveScene,
  presets: readonly EditorPreset[],
  starters: readonly StarterComposition[],
  voiceOptions: readonly string[]
): void {
  if (!root) return;
  const docWindow = root.ownerDocument.defaultView!;
  const api = `/api/c/${encodeURIComponent(cfg.channelId)}`;
  const $ = <T>(selector: string): T | null => root.querySelector(selector) as unknown as T | null;
  const editorDoc = root.ownerDocument;
  const queryDoc = <T>(selector: string): T | null => editorDoc.querySelector(selector) as unknown as T | null;
  const canvas = $<HTMLDivElement>("[data-canvas]")!;
  const canvasStage = $<HTMLDivElement>("[data-canvas-stage]")!;
  const properties = $<HTMLDivElement>("[data-properties]")!;
  const layerList = $<HTMLDivElement>("[data-layer-list]")!;
  const timeline = $<HTMLDivElement>("[data-timeline]")!;
  const alertsList = queryDoc<HTMLDivElement>("[data-alert-list]")!;
  const notice = $<HTMLDivElement>("[data-editor-notice]");
  const conflict = $<HTMLDivElement>("[data-editor-conflict]");
  const saveButton = queryDoc<HTMLButtonElement>("[data-page-save]");
  const discardButton = queryDoc<HTMLButtonElement>("[data-page-discard]");
  const saveState = queryDoc<HTMLElement>("[data-page-save-state]");
  const mediaChoice = $<HTMLSelectElement>("[data-property-media]");
  const placeholderNames: Record<string, string[]> = {
    "channel.raid": ["name", "event", "channel", "viewers", "category"],
    "channel.follow": ["name", "event", "channel"],
    "channel.subscribe": ["name", "event", "channel", "tier"],
    "channel.subscription.gift": ["name", "event", "channel", "amount", "tier", "total_gifted"],
    "channel.subscription.message": ["name", "event", "channel", "tier", "months", "streak", "message"],
    "channel.cheer": ["name", "event", "channel", "amount", "message"],
    "channel.bits.use": ["name", "event", "channel", "amount", "message", "type"],
    "channel.channel_points_custom_reward_redemption.add": ["name", "event", "channel", "reward", "cost", "message"],
    "channel.shoutout.create": ["name", "event", "channel", "viewers"],
    "channel.shoutout.receive": ["name", "event", "channel", "viewers"],
    "channel.hype_train.begin": ["name", "event", "channel", "level", "total", "goal", "progress"],
    "channel.hype_train.progress": ["name", "event", "channel", "level", "total", "goal", "progress"],
    "channel.hype_train.end": ["name", "event", "channel", "level", "total"],
    "channel.chat.message": ["name", "event", "channel", "command", "args", "message"],
    "alertwerk.test": ["name", "event", "channel"],
    "alertwerk.follow_wave": ["event", "channel", "count"]
  };
  const examples: Record<string, string> = {
    name: "Mara", event: "folgt jetzt", channel: "Dein Kanal", viewers: "24", category: "Just Chatting",
    tier: "Stufe 1", amount: "100", total_gifted: "250", months: "6", streak: "3", message: "Hallo zusammen!",
    type: "Power-up", reward: "Hydrate", cost: "500", level: "3", total: "1200", goal: "1600",
    progress: "75", command: "!hallo", args: "an alle", count: "12"
  };
  let alerts: AlertRow[] = [];
  let media: MediaRow[] = [];
  let selectedId: number | null = null;
  let selectedRecordId = "";
  let editorGeneration = 0;
  let revision = 0;
  let currentDoc: AlertDocument | null = null;
  let history: InstanceType<typeof BoundedHistory<Record<string, unknown>>> | null = null;
  let savedSnapshot = "";
  let hiddenLayers = new Set<string>();
  let lockedLayers = new Set<string>();
  let selectedLayerId: string | null = null;
  let previewType = "channel.raid";
  let previewState: RenderState = "normal";
  let timelineZoom = 50;
  let timelinePlayheadMs = 0;
  let previewPlaying = false;
  let previewPhase: "enter" | "exit" = "enter";
  let previewRendered: ReturnType<typeof render> | null = null;
  let previewSound = false;
  let previewTimers: number[] = [];
  let previewAudio: HTMLAudioElement | null = null;
  let toastTimer: number | undefined;
  let canvasSize = { w: cfg.alertBox?.w ?? 1920, h: cfg.alertBox?.h ?? 1080 };
  let savedCanvasPreset = cfg.alertBox?.preset ?? "16:9";
  let settingsConfig: Record<string, unknown> = {};
  let settingsRevision = 1;
  let defaultVoice = voiceOptions[0] ?? "";
  let savedCanvasSize = { ...canvasSize };
  let pointer: { id: number; layerId: string; action: "move" | "resize"; handle: string; startX: number;
    startY: number; original: Geometry; before: string } | null = null;
  let timelinePointer: { id: number; layerId: string; field: "enter" | "exit" | "playhead"; mode: "delay" | "duration" | "playhead";
    startX: number; original: number; before: string; width: number; left: number } | null = null;
  let lastGuides: Array<{ axis: "x" | "y"; value: number }> = [];
  let dragHistoryStart = "";
  let textHistoryTimer: number | undefined;

  function copy<T>(value: T): T {
    return typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value)) as T;
  }

  async function request(path: string, method = "GET", body?: unknown, headers?: Record<string, string>): Promise<any> {
    const response = await fetch(api + path, {
      method, credentials: "same-origin",
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const data: any = response.status === 204 ? null : await response.json();
    if (!response.ok) {
      const error = new Error(data?.error ?? "request_failed") as Error & { status: number; data: any };
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function status(text: string, kind: "ok" | "error" = "ok"): void {
    if (notice) { notice.textContent = text; notice.dataset.kind = kind; }
  }

  function showToast(text: string, kind = "status"): void {
    const toast = queryDoc<HTMLElement>("[data-toast]");
    if (!toast) return;
    if (toastTimer !== undefined) docWindow.clearTimeout(toastTimer);
    toast.textContent = text;
    toast.dataset.kind = kind;
    toast.setAttribute("role", kind === "error" ? "alert" : "status");
    toast.setAttribute("aria-live", kind === "error" ? "assertive" : "polite");
    toast.hidden = false;
    toastTimer = docWindow.setTimeout(() => { toast.hidden = true; toastTimer = undefined; }, 3_500);
  }

  function currentName(): string {
    return $<HTMLInputElement>("[data-alert-name]")?.value.trim() ?? "";
  }

  function newDocument(): AlertDocument {
    return { v: 2, volume: 0.8, sound_media_id: null,
      ai: { enabled: false, prompt: "" },
      tts: { enabled: false, provider: "google", voice: defaultVoice, read_user_text: false },
      duration: { mode: "media", min_ms: 4_000, max_ms: 15_000 }, layers: [] };
  }

  function editorState(): Record<string, unknown> {
    return { doc: currentDoc, name: currentName() };
  }

  function flushTextHistory(): void {
    if (textHistoryTimer === undefined) return;
    docWindow.clearTimeout(textHistoryTimer);
    textHistoryTimer = undefined;
    history?.push(editorState());
  }

  function cancelTextHistory(): void {
    if (textHistoryTimer !== undefined) docWindow.clearTimeout(textHistoryTimer);
    textHistoryTimer = undefined;
  }

  function scheduleTextHistory(): void {
    if (textHistoryTimer !== undefined) docWindow.clearTimeout(textHistoryTimer);
    textHistoryTimer = docWindow.setTimeout(() => {
      textHistoryTimer = undefined;
      history?.push(editorState());
    }, 500);
  }

  function markDirty(): void {
    const changed = isDirty();
    if (saveButton) saveButton.dataset.editorDirty = String(changed);
    if (saveButton?.dataset.activeSection === "alerts") {
      if (saveState) saveState.textContent = changed ? "Ungespeicherte Änderungen" : "Alle Änderungen gespeichert";
      if (saveButton) saveButton.disabled = !changed;
      if (discardButton) discardButton.disabled = !changed;
    }
  }

  function isDirty(): boolean {
    return isAlertDirty() || isBoxDirty();
  }

  function isAlertDirty(): boolean { return currentDoc !== null && JSON.stringify(editorState()) !== savedSnapshot; }
  function isBoxDirty(): boolean {
    return canvasSize.w !== savedCanvasSize.w || canvasSize.h !== savedCanvasSize.h ||
      (queryDoc<HTMLSelectElement>("[data-box-preset]")?.value ?? savedCanvasPreset) !== savedCanvasPreset;
  }

  function restoreHistory(state: Record<string, unknown>): void {
    currentDoc = copy(state.doc as AlertDocument);
    const name = $<HTMLInputElement>("[data-alert-name]");
    if (name) name.value = String(state.name ?? "");
    selectedLayerId = currentDoc.layers.find((layer) => layer.id === selectedLayerId)?.id ?? currentDoc.layers[0]?.id ?? null;
    renderAll();
    markDirty();
  }

  function mutate(change: () => void): void {
    flushTextHistory();
    const before = JSON.stringify(editorState());
    change();
    if (before !== JSON.stringify(editorState())) history?.push(editorState());
    renderAll(true);
    markDirty();
  }

  function selectedLayer(): CompositionLayer | null {
    return currentDoc?.layers.find((layer) => layer.id === selectedLayerId) ?? null;
  }

  function mediaFor(id: number): MediaRow | undefined { return media.find((item) => item.id === id); }

  function previewPlaceholders(): Record<string, string> {
    return Object.fromEntries((placeholderNames[previewType] ?? ["name", "event", "channel"])
      .filter((key) => key !== "event").map((key) => [key, examples[key] ?? ""]));
  }

  function makePreviewScene(): ResolvedScene {
    const doc = currentDoc!;
    const visibleDoc = { ...doc, layers: doc.layers.filter((layer) => !hiddenLayers.has(layer.id)) };
    const mediaUrls = new Map(media.filter((item) => item.kind === "image" || item.kind === "video")
      .map((item) => [item.id, { url: item.url, kind: item.kind as "image" | "video" }]));
    const mediaDurations = new Map(media.filter((item) => item.duration_ms !== null)
      .map((item) => [item.id, item.duration_ms!]));
    const sound = doc.sound_media_id === null ? null : mediaFor(doc.sound_media_id);
    return resolve(visibleDoc, previewState, { type: previewType, placeholders: previewPlaceholders(),
      avatarUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ccircle cx='50' cy='50' r='50' fill='%23e9a23b'/%3E%3C/svg%3E" },
    { canvas: { ...canvasSize }, mediaUrls, mediaDurations, soundUrl: sound?.url ?? null });
  }

  function drawGuides(guides: Array<{ axis: "x" | "y"; value: number }>): void {
    const guideRoot = $<HTMLDivElement>("[data-guides]");
    if (!guideRoot) return;
    guideRoot.replaceChildren();
    for (const guide of guides) {
      const line = editorDoc.createElement("i");
      line.className = guide.axis === "x" ? "snap-guide snap-guide-x" : "snap-guide snap-guide-y";
      line.style[guide.axis === "x" ? "left" : "top"] = `${String(guide.value)}%`;
      line.setAttribute("aria-hidden", "true");
      guideRoot.appendChild(line);
    }
  }

  function addHandles(element: HTMLElement, layer: CompositionLayer): void {
    if (selectedLayerId !== layer.id) return;
    for (const handle of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
      const button = editorDoc.createElement("button");
      button.type = "button";
      button.className = `resize-handle resize-${handle}`;
      button.dataset.resize = handle;
      button.setAttribute("aria-label", `${layer.name} skalieren ${handle}`);
      element.appendChild(button);
    }
  }

  function renderCanvas(): void {
    if (!currentDoc) return;
    canvas.style.aspectRatio = `${String(canvasSize.w)} / ${String(canvasSize.h)}`;
    canvasStage.style.aspectRatio = `${String(canvasSize.w)} / ${String(canvasSize.h)}`;
    canvas.style.setProperty("--canvas-height", String(canvasSize.h));
    const frameRect = canvasStage.parentElement?.getBoundingClientRect();
    if (frameRect && frameRect.width > 0 && frameRect.height > 0) {
      const fit = overlayCanvasFit({ width: frameRect.width, height: frameRect.height }, canvasSize);
      canvasStage.style.width = `${String(canvasSize.w * fit.scale)}px`;
      canvasStage.style.height = `${String(canvasSize.h * fit.scale)}px`;
    }
    const previewHeight = canvasStage.getBoundingClientRect().height;
    if (previewHeight <= 0) return;
    canvas.replaceChildren();
    const scene = makePreviewScene();
    const rendered = render(canvas, scene, { canvasHeight: previewHeight, muted: !previewSound,
      ttsActive: previewPlaying && currentDoc.tts.enabled, autoplay: false });
    previewRendered = rendered;
    for (const result of rendered.layers) {
      const layer = currentDoc.layers.find((item) => item.id === result.geometry.id);
      if (!layer) continue;
      result.element.classList.add("editor-layer");
      result.element.classList.toggle("is-selected", selectedLayerId === layer.id);
      result.element.classList.toggle("is-locked", lockedLayers.has(layer.id));
      result.element.dataset.layerId = layer.id;
      addHandles(result.element, layer);
      if (previewPlaying && previewPhase === "enter" && timelinePlayheadMs === 0) {
        const animation = previewPhase === "enter" ? result.geometry.enter : result.exit;
        const initial = animationStyle(animation, true, result.opacity, result.geometry);
        result.element.style.transition = "none";
        result.element.style.transform = initial.transform;
        result.element.style.opacity = initial.opacity;
        docWindow.requestAnimationFrame(() => {
          result.element.style.transition = `transform ${String(animation.duration_ms)}ms ease ${String(animation.delay_ms)}ms, opacity ${String(animation.duration_ms)}ms ease ${String(animation.delay_ms)}ms`;
          const final = animationStyle(animation, false, result.opacity, result.geometry);
          result.element.style.transform = final.transform;
          result.element.style.opacity = final.opacity;
        });
      }
    }
    if (previewPlaying) for (const video of rendered.media) void video.play().catch(() => undefined);
    drawGuides(lastGuides);
    const soundToggle = $<HTMLButtonElement>("[data-preview-sound]");
    if (soundToggle) soundToggle.setAttribute("aria-pressed", String(previewSound));
  }

  function setGeometry(layerId: string, geometry: Geometry): void {
    const layer = currentDoc?.layers.find((item) => item.id === layerId);
    if (!layer) return;
    Object.assign(layer, clampGeometry(geometry));
    const element = [...canvas.querySelectorAll<HTMLElement>("[data-layer-id]")]
      .find((candidate) => candidate.dataset.layerId === layerId);
    if (element) Object.assign(element.style, { left: `${String(layer.x)}%`, top: `${String(layer.y)}%`,
      width: `${String(layer.w)}%`, height: `${String(layer.h)}%` });
    for (const input of properties.querySelectorAll<HTMLInputElement>("[data-property]")) {
      const key = input.dataset.property;
      if (key === "x" || key === "y" || key === "w" || key === "h") input.value = String(layer[key]);
    }
    markDirty();
  }

  function clearPreviewTimers(): void {
    for (const timer of previewTimers) docWindow.clearTimeout(timer);
    previewTimers = [];
  }

  function stopPreview(): void {
    clearPreviewTimers();
    previewPlaying = false;
    previewPhase = "enter";
    if (previewAudio) { previewAudio.pause(); previewAudio.removeAttribute("src"); previewAudio = null; }
    const play = $<HTMLButtonElement>("[data-editor-play]"); if (play) play.textContent = "Abspielen";
    renderCanvas();
  }

  function animatePreviewExit(): void {
    previewPhase = "exit";
    for (const result of previewRendered?.layers ?? []) {
      const animation = result.exit;
      const initial = animationStyle(animation, false, result.opacity, result.geometry);
      result.element.style.transition = "none";
      result.element.style.transform = initial.transform;
      result.element.style.opacity = initial.opacity;
      docWindow.requestAnimationFrame(() => {
        result.element.style.transition = `transform ${String(animation.duration_ms)}ms ease ${String(animation.delay_ms)}ms, opacity ${String(animation.duration_ms)}ms ease ${String(animation.delay_ms)}ms`;
        const final = animationStyle(animation, true, result.opacity, result.geometry);
        result.element.style.transform = final.transform;
        result.element.style.opacity = final.opacity;
      });
    }
  }

  function seekPreview(milliseconds: number): void {
    for (const mediaElement of previewRendered?.media ?? []) {
      if (mediaElement instanceof docWindow.HTMLMediaElement) {
        try { mediaElement.currentTime = Math.max(0, milliseconds) / 1_000; } catch { /* Metadata may not be ready yet. */ }
      }
    }
  }

  function startPreview(): void {
    if (!currentDoc) return;
    const startAtMs = timelinePlayheadMs;
    clearPreviewTimers();
    previewPlaying = true;
    previewPhase = "enter";
    const play = $<HTMLButtonElement>("[data-editor-play]"); if (play) play.textContent = "Stoppen";
    renderCanvas();
    seekPreview(startAtMs);
    if (startAtMs > 0) applyTimelineFrame(startAtMs);
    const scene = makePreviewScene();
    if (previewSound && scene.sound?.url) {
      previewAudio = editorDoc.createElement("audio");
      previewAudio.src = scene.sound.url;
      previewAudio.volume = scene.volume;
      void previewAudio.play().catch(() => undefined);
    }
    const schedule = overlayTiming(scene.visible_ms, scene.layers.map((layer) => layer.exit));
    previewTimers.push(docWindow.setTimeout(() => {
      animatePreviewExit();
    }, Math.max(0, schedule.exitStartMs - startAtMs)));
    previewTimers.push(docWindow.setTimeout(stopPreview, Math.max(0, schedule.visibleMs - startAtMs)));
  }

  function renderLayerList(): void {
    layerList.replaceChildren();
    if (!currentDoc || currentDoc.layers.length === 0) {
      const empty = editorDoc.createElement("p");
      empty.className = "muted";
      empty.textContent = "Ebene hinzufügen, um zu beginnen.";
      layerList.appendChild(empty);
      return;
    }
    const ordered = orderLayersForEditor(currentDoc.layers);
    ordered.forEach((layer, index) => {
      const row = editorDoc.createElement("div");
      row.className = "layer-row";
      row.classList.toggle("is-selected", selectedLayerId === layer.id);
      row.dataset.layerId = layer.id;
      const dragHandle = editorDoc.createElement("span");
      dragHandle.className = "layer-drag-handle";
      dragHandle.dataset.layerDragHandle = layer.id;
      dragHandle.textContent = "⠿";
      dragHandle.draggable = true;
      dragHandle.addEventListener("dragstart", (event) => {
        event.dataTransfer?.setData("text/plain", layer.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      });
      dragHandle.setAttribute("role", "img");
      dragHandle.setAttribute("aria-label", `${layer.name} zum Neuordnen ziehen`);
      row.appendChild(dragHandle);
      const choose = editorDoc.createElement("button");
      choose.type = "button";
      choose.className = "layer-select";
      choose.dataset.layerAction = "select"; choose.dataset.layerActionId = layer.id;
      choose.textContent = `${layer.name} · ${layer.type}`;
      choose.setAttribute("aria-pressed", String(selectedLayerId === layer.id));
      choose.addEventListener("click", () => { selectedLayerId = layer.id; renderAll(); });
      row.appendChild(choose);
      const visibility = editorDoc.createElement("button");
      visibility.type = "button";
      visibility.textContent = hiddenLayers.has(layer.id) ? "Anzeigen" : "Ausblenden";
      visibility.setAttribute("aria-label", `${layer.name} ${hiddenLayers.has(layer.id) ? "anzeigen" : "ausblenden"}`);
      visibility.setAttribute("aria-pressed", String(!hiddenLayers.has(layer.id)));
      visibility.dataset.layerAction = "visibility"; visibility.dataset.layerActionId = layer.id;
      visibility.addEventListener("click", () => {
        if (hiddenLayers.has(layer.id)) hiddenLayers.delete(layer.id); else hiddenLayers.add(layer.id);
        renderAll(true);
      });
      const lock = editorDoc.createElement("button");
      lock.type = "button";
      lock.textContent = lockedLayers.has(layer.id) ? "Entsperren" : "Sperren";
      lock.setAttribute("aria-label", `${layer.name} ${lockedLayers.has(layer.id) ? "entsperren" : "sperren"}`);
      lock.setAttribute("aria-pressed", String(lockedLayers.has(layer.id)));
      lock.dataset.layerAction = "lock"; lock.dataset.layerActionId = layer.id;
      lock.addEventListener("click", () => {
        if (lockedLayers.has(layer.id)) lockedLayers.delete(layer.id); else lockedLayers.add(layer.id);
        renderAll(true);
      });
      const up = editorDoc.createElement("button");
      up.type = "button";
      up.textContent = "↑";
      up.setAttribute("aria-label", `${layer.name} nach oben`);
      up.dataset.layerAction = "up"; up.dataset.layerActionId = layer.id;
      up.disabled = index === 0;
      up.addEventListener("click", () => moveOrder(layer.id, -1));
      const down = editorDoc.createElement("button");
      down.type = "button";
      down.textContent = "↓";
      down.setAttribute("aria-label", `${layer.name} nach unten`);
      down.dataset.layerAction = "down"; down.dataset.layerActionId = layer.id;
      down.disabled = index === ordered.length - 1;
      down.addEventListener("click", () => moveOrder(layer.id, 1));
      const duplicate = editorDoc.createElement("button");
      duplicate.type = "button";
      duplicate.textContent = "Duplizieren";
      duplicate.dataset.layerAction = "duplicate"; duplicate.dataset.layerActionId = layer.id;
      duplicate.addEventListener("click", () => duplicateLayer(layer.id));
      const remove = editorDoc.createElement("button");
      remove.type = "button";
      remove.textContent = "Löschen";
      remove.dataset.layerAction = "remove"; remove.dataset.layerActionId = layer.id;
      remove.addEventListener("click", () => mutate(() => {
        currentDoc!.layers = currentDoc!.layers.filter((item) => item.id !== layer.id);
        hiddenLayers.delete(layer.id); lockedLayers.delete(layer.id);
        selectedLayerId = currentDoc!.layers[0]?.id ?? null;
        normalizeZ();
      }));
      for (const action of [visibility, lock, up, down, duplicate, remove]) row.appendChild(action);
      row.addEventListener("dragover", (event) => { event.preventDefault(); });
      row.addEventListener("drop", (event) => {
        event.preventDefault();
        const sourceId = event.dataTransfer?.getData("text/plain");
        if (sourceId && sourceId !== layer.id) reorderLayer(sourceId, layer.id);
      });
      layerList.appendChild(row);
    });
  }

  function moveOrder(layerId: string, direction: -1 | 1): void {
    const ordered = orderLayersForEditor(currentDoc!.layers);
    const index = ordered.findIndex((layer) => layer.id === layerId);
    const target = index + direction;
    if (index >= 0 && target >= 0 && target < ordered.length) reorderLayer(layerId, ordered[target]!.id);
  }

  function reorderLayer(sourceId: string, targetId: string): void {
    mutate(() => {
      const ordered = orderLayersForEditor(currentDoc!.layers);
      const sourceIndex = ordered.findIndex((layer) => layer.id === sourceId);
      const targetIndex = ordered.findIndex((layer) => layer.id === targetId);
      if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return;
      const [moving] = ordered.splice(sourceIndex, 1);
      ordered.splice(targetIndex, 0, moving!);
      ordered.forEach((layer, position) => { layer.z = ordered.length - position - 1; });
    });
  }

  function normalizeZ(): void {
    const ordered = [...currentDoc!.layers].sort((a, b) => a.z - b.z);
    ordered.forEach((layer, position) => { layer.z = position; });
  }

  function addLayer(type: CompositionLayer["type"]): void {
    if (!currentDoc) return;
    if (currentDoc.layers.length >= 24) { status("Maximal 24 Ebenen sind erlaubt.", "error"); return; }
    if ((type === "image" || type === "video") && !media.some((item) => item.kind === type)) {
      status(type === "image" ? "Lade zuerst ein Bild hoch." : "Lade zuerst ein Video hoch.", "error"); return;
    }
    const suffix = currentDoc.layers.length + 1;
    let id = `layer_${String(suffix)}`;
    while (currentDoc.layers.some((layer) => layer.id === id)) id = `layer_${String(Number(id.slice(6)) + 1)}`;
    const common = { id, type, name: type === "text" ? "Text" : type === "avatar" ? "Profilbild" :
      type === "speaking" ? "Sprechanzeige" : type === "shape" ? "Form" : type === "video" ? "Video" : "Bild",
      x: 10, y: 10, w: 40, h: 20, z: currentDoc.layers.length, opacity: 1,
      enter: { type: "none" as const, delay_ms: 0, duration_ms: 0 },
      exit: { type: "none" as const, delay_ms: 0, duration_ms: 0 }, states: ["normal", "neutral"] as RenderState[] };
    let layer: CompositionLayer;
    if (type === "text") layer = { ...common, type, text: "{name}", role: null, font: "Schibsted Grotesk",
      weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle",
      max_lines: 2, bg: null };
    else if (type === "avatar") layer = { ...common, type, shape: "circle", fit: "cover" };
    else if (type === "speaking") layer = { ...common, type, style: "bars", color: "#e9a23b" };
    else if (type === "shape") layer = { ...common, type, shape: "rounded", radius_pct: 8,
      fill: { color: "#17181bf0" }, border: { color: "#e9a23b", width_pct: 0.3 }, glow: null };
    else {
      const item = media.find((entry) => entry.kind === type);
      layer = type === "video" ? { ...common, type, media_id: item?.id ?? 0, audio: false, loop: false, fit: "cover" }
        : { ...common, type, media_id: item?.id ?? 0, fit: "contain" };
    }
    mutate(() => { currentDoc!.layers.push(layer); selectedLayerId = layer.id; });
  }

  function uniqueLayerId(preferred: string): string {
    const stem = preferred.replace(/[^a-z0-9_]/gu, "").slice(0, 8) || "layer";
    let suffix = 1;
    let id = `${stem}_${String(suffix)}`;
    while (currentDoc?.layers.some((layer) => layer.id === id)) {
      suffix += 1;
      id = `${stem.slice(0, Math.max(1, 11 - String(suffix).length))}_${String(suffix)}`;
    }
    return id;
  }

  function insertPreset(presetId: string): void {
    const preset = presets.find((item) => item.id === presetId);
    if (!preset || !currentDoc) return;
    if (preset.kind === "animation") {
      const layer = selectedLayer();
      if (!layer) { status("Wähle zuerst eine Ebene für das Animations-Preset.", "error"); return; }
      mutate(() => { layer.enter = copy(preset.enter); layer.exit = copy(preset.exit); });
      status(`${preset.label} auf „${layer.name}“ angewendet.`);
      return;
    }
    if (currentDoc.layers.length >= 24) { status("Maximal 24 Ebenen sind erlaubt.", "error"); return; }
    const layer = copy(preset.layer);
    layer.id = uniqueLayerId(`preset_${layer.id}`);
    layer.z = Math.max(...currentDoc.layers.map((item) => item.z), -1) + 1;
    if (layer.type === "text" && layer.role === "main" &&
        currentDoc.layers.some((item) => item.type === "text" && item.role === "main")) {
      layer.role = null;
    }
    mutate(() => { currentDoc!.layers.push(layer); selectedLayerId = layer.id; });
    status(`${preset.label} eingefügt.`);
  }

  function importStarter(starterId: string): void {
    const starter = starters.find((item) => item.id === starterId);
    if (!starter || !currentDoc) return;
    if (starter.doc.layers.length > 24) { status("Dieses Beispiel überschreitet die Grenze von 24 Ebenen.", "error"); return; }
    mutate(() => {
      currentDoc!.layers = copy(starter.doc.layers);
      previewType = starter.previewType;
      const previewSelect = queryDoc<HTMLSelectElement>("[data-preview-type]");
      if (previewSelect) previewSelect.value = previewType;
      hiddenLayers.clear();
      lockedLayers.clear();
      selectedLayerId = currentDoc!.layers[0]?.id ?? null;
      const name = queryDoc<HTMLInputElement>("[data-alert-name]");
      if (name && (!name.value.trim() || name.value.trim() === "Neuer Alert")) name.value = starter.label;
    });
    status(`${starter.label} importiert. Änderungen speichern.`);
  }

  function renderPresetChoices(): void {
    const presetSelect = queryDoc<HTMLSelectElement>("[data-editor-preset]");
    if (presetSelect) {
      const groups = new Map<string, HTMLOptGroupElement>();
      for (const preset of presets) {
        let group = groups.get(preset.group);
        if (!group) {
          group = editorDoc.createElement("optgroup");
          group.label = preset.group;
          groups.set(preset.group, group);
          presetSelect.appendChild(group);
        }
        const option = editorDoc.createElement("option");
        option.value = preset.id;
        option.textContent = preset.label;
        group.appendChild(option);
      }
    }
    const starterSelect = queryDoc<HTMLSelectElement>("[data-starter-composition]");
    if (starterSelect) for (const starter of starters) {
      const option = editorDoc.createElement("option");
      option.value = starter.id;
      option.textContent = starter.label;
      starterSelect.appendChild(option);
    }
  }

  function duplicateLayer(layerId: string): void {
    const current = currentDoc?.layers.find((layer) => layer.id === layerId);
    if (!current || !currentDoc || currentDoc.layers.length >= 24) return;
    mutate(() => {
      let index = currentDoc!.layers.length + 1;
      let id = `layer_${String(index)}`;
      while (currentDoc!.layers.some((layer) => layer.id === id)) { index += 1; id = `layer_${String(index)}`; }
      const duplicate = copy(current);
      duplicate.id = id;
      duplicate.name = `${current.name} Kopie`;
      duplicate.x += 2;
      duplicate.y += 2;
      duplicate.z = Math.max(...currentDoc!.layers.map((layer) => layer.z), -1) + 1;
      currentDoc!.layers.push(duplicate);
      selectedLayerId = id;
    });
  }

  function elementField(labelText: string, name: string, value: string | number, type = "text", step?: string): HTMLElement {
    const label = editorDoc.createElement("label");
    label.className = "property-field";
    label.textContent = labelText;
    const input = editorDoc.createElement("input");
    input.type = type;
    input.dataset.property = name;
    input.value = String(value);
    if (step) input.step = step;
    const bounds: Record<string, [string, string]> = {
      x: ["-50", "150"], y: ["-50", "150"], w: ["0.1", "150"], h: ["0.1", "150"],
      opacity: ["0", "1"], size_pct: ["1", "50"], weight: ["100", "900"], max_lines: ["1", "6"],
      radius_pct: ["0", "50"], "fill.gradient.angle": ["0", "359"], "border.width_pct": ["0.1", "10"],
      "glow.blur_pct": ["0", "10"], "glow.spread_pct": ["0", "5"], "ring.width_pct": ["0.1", "5"],
      "blur_pct": ["0", "20"], "dx_pct": ["-20", "20"], "dy_pct": ["-20", "20"], "pad_pct": ["0", "50"],
      "enter.delay_ms": ["0", "5000"], "enter.duration_ms": ["0", "5000"],
      "exit.delay_ms": ["0", "5000"], "exit.duration_ms": ["0", "5000"],
      "duration.min_ms": ["500", "60000"], "duration.max_ms": ["500", "60000"], volume: ["0", "1"]
    };
    if (type === "number") { const [minimum, maximum] = bounds[name] ?? ["-50", "150"]; input.min = minimum; input.max = maximum; }
    label.appendChild(input);
    return label;
  }

  function selectField(labelText: string, name: string, value: string, choices: string[]): HTMLElement {
    const label = editorDoc.createElement("label");
    label.className = "property-field";
    label.textContent = labelText;
    const select = editorDoc.createElement("select");
    select.dataset.property = name;
    for (const choice of choices) {
      const option = editorDoc.createElement("option");
      option.value = choice; option.textContent = choice; select.appendChild(option);
    }
    select.value = value;
    label.appendChild(select);
    return label;
  }

  function checkboxField(labelText: string, name: string, value: boolean): HTMLElement {
    const label = editorDoc.createElement("label");
    label.className = "property-check";
    const input = editorDoc.createElement("input");
    input.type = "checkbox"; input.checked = value; input.dataset.property = name;
    label.appendChild(input);
    label.appendChild(editorDoc.createTextNode(labelText));
    return label;
  }

  function propertyGroup(title: string): HTMLElement {
    const heading = editorDoc.createElement("h4");
    heading.className = "property-group-title";
    heading.textContent = title;
    return heading;
  }

  function renderProperties(): void {
    properties.replaceChildren();
    if (!currentDoc) return;
    const heading = editorDoc.createElement("h3"); heading.textContent = "Eigenschaften"; properties.appendChild(heading);
    const layer = selectedLayer();
    if (layer) {
      const name = editorDoc.createElement("label"); name.className = "property-field"; name.textContent = "Ebenenname";
      const nameInput = editorDoc.createElement("input"); nameInput.value = layer.name; nameInput.dataset.property = "name"; name.appendChild(nameInput); properties.appendChild(name);
      for (const field of ["x", "y", "w", "h"] as const) properties.appendChild(elementField(`${field.toUpperCase()} (%)`, field, layer[field], "number", "0.1"));
      properties.appendChild(elementField("Ebene", "z", layer.z, "number", "1"));
      properties.appendChild(elementField("Deckkraft", "opacity", layer.opacity, "number", "0.01"));
      properties.appendChild(checkboxField("Normal anzeigen", "state-normal", layer.states.includes("normal")));
      properties.appendChild(checkboxField("Neutral anzeigen", "state-neutral", layer.states.includes("neutral")));
      properties.appendChild(selectField("Eingang", "enter.type", layer.enter.type, ["none", "fade", "slide", "scale"]));
      if (layer.enter.type === "slide") properties.appendChild(selectField("Eingangsrichtung", "enter.from", layer.enter.from ?? "left", ["left", "right", "top", "bottom"]));
      properties.appendChild(elementField("Eingangsverzögerung (ms)", "enter.delay_ms", layer.enter.delay_ms, "number", "50"));
      properties.appendChild(elementField("Eingangsdauer (ms)", "enter.duration_ms", layer.enter.duration_ms, "number", "50"));
      properties.appendChild(selectField("Ausgang", "exit.type", layer.exit.type, ["none", "fade", "slide", "scale"]));
      if (layer.exit.type === "slide") properties.appendChild(selectField("Ausgangsrichtung", "exit.from", layer.exit.from ?? "left", ["left", "right", "top", "bottom"]));
      properties.appendChild(elementField("Ausgangsverzögerung (ms)", "exit.delay_ms", layer.exit.delay_ms, "number", "50"));
      properties.appendChild(elementField("Ausgangsdauer (ms)", "exit.duration_ms", layer.exit.duration_ms, "number", "50"));
      if (layer.type === "image" || layer.type === "video" || layer.type === "avatar") {
        properties.appendChild(selectField("Ausschnitt", "fit", layer.fit, ["cover", "contain"]));
      }
      if (layer.type === "image" || layer.type === "video") {
        const field = editorDoc.createElement("label"); field.className = "property-field"; field.textContent = "Medium";
        const select = editorDoc.createElement("select"); select.dataset.property = "media_id";
        const empty = editorDoc.createElement("option"); empty.value = "0"; empty.textContent = "Medium wählen"; select.appendChild(empty);
        media.filter((item) => item.kind === layer.type).forEach((item) => {
          const option = editorDoc.createElement("option"); option.value = String(item.id); option.textContent = item.name; select.appendChild(option);
        });
        select.value = String(layer.media_id); field.appendChild(select); properties.appendChild(field);
      }
      if (layer.type === "video") {
        properties.appendChild(checkboxField("Ton aktivieren", "audio", layer.audio));
        properties.appendChild(checkboxField("Video wiederholen", "loop", layer.loop));
      }
      if (layer.type === "avatar") {
        properties.appendChild(selectField("Form", "shape", layer.shape, ["square", "circle", "rounded"]));
        properties.appendChild(checkboxField("Ring anzeigen", "ring.enabled", layer.ring != null));
        if (layer.ring) {
          properties.appendChild(elementField("Ringfarbe", "ring.color", layer.ring.color));
          properties.appendChild(elementField("Ringbreite (% Leinwandhöhe)", "ring.width_pct", layer.ring.width_pct, "number", "0.1"));
        }
      }
      if (layer.type === "shape") {
        properties.appendChild(propertyGroup("Form und Fläche"));
        properties.appendChild(selectField("Form", "shape", layer.shape, ["rect", "rounded", "pill", "circle"]));
        if (layer.shape === "rounded") {
          properties.appendChild(elementField("Eckenradius (% kleinere Seite)", "radius_pct", layer.radius_pct ?? 8, "number", "0.1"));
        }
        const fillMode = layer.fill === null ? "none" : "color" in layer.fill ? "color" : "gradient";
        properties.appendChild(selectField("Füllung", "fill.mode", fillMode, ["none", "color", "gradient"]));
        if (fillMode === "color" && layer.fill && "color" in layer.fill) {
          properties.appendChild(elementField("Füllfarbe", "fill.color", layer.fill.color));
        } else if (fillMode === "gradient" && layer.fill && "gradient" in layer.fill) {
          properties.appendChild(elementField("Verlauf von", "fill.gradient.from", layer.fill.gradient.from));
          properties.appendChild(elementField("Verlauf nach", "fill.gradient.to", layer.fill.gradient.to));
          properties.appendChild(elementField("Verlaufswinkel", "fill.gradient.angle", layer.fill.gradient.angle, "number", "1"));
        }
        properties.appendChild(propertyGroup("Rand und Licht"));
        properties.appendChild(checkboxField("Rand anzeigen", "border.enabled", layer.border !== null));
        if (layer.border) {
          properties.appendChild(elementField("Randfarbe", "border.color", layer.border.color));
          properties.appendChild(elementField("Randbreite (% Leinwandhöhe)", "border.width_pct", layer.border.width_pct, "number", "0.1"));
        }
        properties.appendChild(checkboxField("Äußeres Leuchten", "glow.enabled", layer.glow !== null));
        if (layer.glow) {
          properties.appendChild(elementField("Leuchtfarbe", "glow.color", layer.glow.color));
          properties.appendChild(elementField("Unschärfe (% Leinwandhöhe)", "glow.blur_pct", layer.glow.blur_pct, "number", "0.1"));
          properties.appendChild(elementField("Ausbreitung (% Leinwandhöhe)", "glow.spread_pct", layer.glow.spread_pct, "number", "0.1"));
        }
      }
      if (layer.type === "speaking") {
        properties.appendChild(selectField("Stil", "style", layer.style, ["bars", "pulse", "ring"]));
        properties.appendChild(elementField("Farbe", "color", layer.color));
      }
      if (layer.type === "text") {
        const textLabel = editorDoc.createElement("label"); textLabel.className = "property-field"; textLabel.textContent = "Text";
        const textInput = editorDoc.createElement("textarea"); textInput.maxLength = 200; textInput.value = layer.text; textInput.dataset.property = "text"; textLabel.appendChild(textInput); properties.appendChild(textLabel);
        properties.appendChild(checkboxField("Haupttext", "role-main", layer.role === "main"));
        properties.appendChild(selectField("Schrift", "font", layer.font, ["Schibsted Grotesk", "Commit Mono"]));
        properties.appendChild(elementField("Schriftstärke", "weight", layer.weight, "number", "100"));
        properties.appendChild(elementField("Schriftgröße (% der Höhe)", "size_pct", layer.size_pct, "number", "0.1"));
        properties.appendChild(elementField("Schriftfarbe", "color", layer.color));
        properties.appendChild(propertyGroup("Kontur"));
        properties.appendChild(checkboxField("Kontur aktivieren", "stroke.enabled", layer.stroke !== null));
        if (layer.stroke) {
          properties.appendChild(elementField("Konturfarbe", "stroke.color", layer.stroke.color));
          properties.appendChild(elementField("Konturstärke (% Höhe)", "stroke.width_pct", layer.stroke.width_pct, "number", "0.1"));
        }
        properties.appendChild(propertyGroup("Schatten"));
        properties.appendChild(checkboxField("Schatten aktivieren", "shadow.enabled", layer.shadow !== null));
        if (layer.shadow) {
          properties.appendChild(elementField("Schattenfarbe", "shadow.color", layer.shadow.color));
          properties.appendChild(elementField("Unschärfe (% Höhe)", "shadow.blur_pct", layer.shadow.blur_pct, "number", "0.1"));
          properties.appendChild(elementField("Versatz X (% Breite)", "shadow.dx_pct", layer.shadow.dx_pct, "number", "0.1"));
          properties.appendChild(elementField("Versatz Y (% Höhe)", "shadow.dy_pct", layer.shadow.dy_pct, "number", "0.1"));
        }
        properties.appendChild(selectField("Ausrichtung", "align", layer.align, ["left", "center", "right"]));
        properties.appendChild(selectField("Vertikal", "valign", layer.valign, ["top", "middle", "bottom"]));
        properties.appendChild(elementField("Maximale Zeilen", "max_lines", layer.max_lines, "number", "1"));
        properties.appendChild(propertyGroup("Hinterlegung"));
        properties.appendChild(checkboxField("Hinterlegung aktivieren", "bg.enabled", layer.bg !== null));
        if (layer.bg) {
          properties.appendChild(elementField("Flächenfarbe", "bg.color", layer.bg.color));
          properties.appendChild(elementField("Eckenradius (% Höhe)", "bg.radius_pct", layer.bg.radius_pct, "number", "0.1"));
          properties.appendChild(elementField("Innenabstand (% Höhe)", "bg.pad_pct", layer.bg.pad_pct, "number", "0.1"));
        }
        const chips = editorDoc.createElement("div"); chips.className = "placeholder-chips"; chips.setAttribute("aria-label", "Platzhalter");
        for (const key of placeholderNames[previewType] ?? []) {
          const chip = editorDoc.createElement("button"); chip.type = "button"; chip.textContent = `{${key}}`;
          chip.addEventListener("click", () => { textInput.value += `{${key}}`; textInput.dispatchEvent(new Event("input", { bubbles: true })); }); chips.appendChild(chip);
        }
        properties.appendChild(chips);
      }
    }
    const alertHeading = editorDoc.createElement("h3"); alertHeading.textContent = "Alert"; properties.appendChild(alertHeading);
    properties.appendChild(elementField("Lautstärke", "volume", currentDoc.volume, "number", "0.01"));
    const soundLabel = editorDoc.createElement("label"); soundLabel.className = "property-field"; soundLabel.textContent = "Sound";
    const soundSelect = editorDoc.createElement("select"); soundSelect.dataset.property = "sound_media_id";
    const none = editorDoc.createElement("option"); none.value = ""; none.textContent = "Kein Sound"; soundSelect.appendChild(none);
    media.filter((item) => item.kind === "audio").forEach((item) => { const option = editorDoc.createElement("option"); option.value = String(item.id); option.textContent = item.name; soundSelect.appendChild(option); });
    soundSelect.value = currentDoc.sound_media_id === null ? "" : String(currentDoc.sound_media_id); soundLabel.appendChild(soundSelect); properties.appendChild(soundLabel);
    properties.appendChild(selectField("Dauer", "duration.mode", currentDoc.duration.mode, ["media", "fixed"]));
    properties.appendChild(elementField("Mindestdauer (ms)", "duration.min_ms", currentDoc.duration.min_ms, "number", "50"));
    properties.appendChild(elementField("Höchstdauer (ms)", "duration.max_ms", currentDoc.duration.max_ms, "number", "50"));
    properties.appendChild(checkboxField("KI-Text", "ai.enabled", currentDoc.ai.enabled));
    if (currentDoc.ai.enabled) {
      const promptLabel = editorDoc.createElement("label"); promptLabel.className = "property-field"; promptLabel.textContent = "KI-Prompt";
      const prompt = editorDoc.createElement("textarea"); prompt.value = currentDoc.ai.prompt; prompt.dataset.property = "ai.prompt"; promptLabel.appendChild(prompt); properties.appendChild(promptLabel);
    }
    properties.appendChild(checkboxField("Text vorlesen (Google)", "tts.enabled", currentDoc.tts.enabled));
    if (currentDoc.tts.enabled) {
      properties.appendChild(selectField("Stimme", "tts.voice", currentDoc.tts.voice,
        [...voiceOptions]));
      properties.appendChild(checkboxField("Zuschauertext vorlesen", "tts.read_user_text", currentDoc.tts.read_user_text));
    }
  }

  function assignProperty(target: any, path: string, value: unknown): void {
    const parts = path.split(".");
    let current = target;
    for (const part of parts.slice(0, -1)) current = current[part];
    current[parts.at(-1)!] = value;
  }

  function propertyValue(input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): unknown {
    if (input.type === "checkbox") return (input as HTMLInputElement).checked;
    if (input.tagName === "INPUT" && input.type === "number") return input.value === "" ? Number.NaN : Number(input.value);
    return input.value;
  }

  function applyProperty(input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): void {
    const key = input.dataset.property;
    if (!key || !currentDoc) return;
    const value = propertyValue(input);
    const layer = selectedLayer();
    if (layer && ["x", "y", "w", "h"].includes(key)) {
      const number = Number(value);
      const minimum = key === "x" || key === "y" ? -50 : 0.1;
      if (!Number.isFinite(number) || number < minimum || number > 150) {
        input.setAttribute("aria-invalid", "true");
        status(`${key.toUpperCase()} muss zwischen ${String(minimum)} und 150 Prozent liegen.`, "error");
        return;
      }
      input.removeAttribute("aria-invalid");
    }
    flushTextHistory();
    const before = JSON.stringify(editorState());
    if (key === "sound_media_id") currentDoc.sound_media_id = value === "" ? null : Number(value);
    else if (key.startsWith("duration.")) assignProperty(currentDoc.duration, key.slice(9), value);
    else if (key.startsWith("ai.")) assignProperty(currentDoc.ai, key.slice(3), value);
    else if (key.startsWith("tts.")) assignProperty(currentDoc.tts, key.slice(4), value);
    else if (key === "volume") currentDoc.volume = Number(value);
    else if (layer?.type === "shape" && key === "shape") {
      layer.shape = String(value) as typeof layer.shape;
      if (layer.shape === "rounded") layer.radius_pct ??= 8;
      else delete layer.radius_pct;
    }
    else if (layer?.type === "shape" && key === "fill.mode") {
      if (value === "none") layer.fill = null;
      else if (value === "color") layer.fill = { color: "#17181bf0" };
      else layer.fill = { gradient: { from: "#17181bf0", to: "#e9a23b", angle: 150 } };
    } else if (layer?.type === "shape" && key === "fill.color") {
      layer.fill = { color: String(value) };
    } else if (layer?.type === "shape" && key.startsWith("fill.gradient.")) {
      const gradient = layer.fill && "gradient" in layer.fill
        ? { ...layer.fill.gradient } : { from: "#17181bf0", to: "#e9a23b", angle: 150 };
      assignProperty(gradient, key.slice("fill.gradient.".length), value);
      layer.fill = { gradient };
    } else if (layer?.type === "shape" && key === "border.enabled") {
      layer.border = value === true ? { color: "#e9a23b", width_pct: 0.3 } : null;
    } else if (layer?.type === "shape" && key.startsWith("border.")) {
      const border = layer.border ?? { color: "#e9a23b", width_pct: 0.3 };
      assignProperty(border, key.slice("border.".length), value);
      layer.border = border;
    } else if (layer?.type === "shape" && key === "glow.enabled") {
      layer.glow = value === true ? { color: "#e9a23b66", blur_pct: 2, spread_pct: 0.5 } : null;
    } else if (layer?.type === "shape" && key.startsWith("glow.")) {
      const glow = layer.glow ?? { color: "#e9a23b66", blur_pct: 2, spread_pct: 0.5 };
      assignProperty(glow, key.slice("glow.".length), value);
      layer.glow = glow;
    } else if (layer?.type === "avatar" && key === "ring.enabled") {
      layer.ring = value === true ? { color: "#e9a23b", width_pct: 0.6 } : null;
    } else if (layer?.type === "avatar" && key.startsWith("ring.")) {
      const ring = layer.ring ?? { color: "#e9a23b", width_pct: 0.6 };
      assignProperty(ring, key.slice("ring.".length), value);
      layer.ring = ring;
    }
    else if (layer?.type === "text" && key === "stroke.enabled") layer.stroke = value ? { color: "#17181b", width_pct: 0.2 } : null;
    else if (layer?.type === "text" && key.startsWith("stroke.")) {
      const stroke = layer.stroke ?? { color: "#17181b", width_pct: 0.2 };
      assignProperty(stroke, key.slice("stroke.".length), value); layer.stroke = stroke;
    }
    else if (layer?.type === "text" && key === "shadow.enabled") layer.shadow = value
      ? { color: "#17181bcc", blur_pct: 1.2, dx_pct: 0, dy_pct: 0.2 } : null;
    else if (layer?.type === "text" && key.startsWith("shadow.")) {
      const shadow = layer.shadow ?? { color: "#17181bcc", blur_pct: 1.2, dx_pct: 0, dy_pct: 0.2 };
      assignProperty(shadow, key.slice("shadow.".length), value); layer.shadow = shadow;
    }
    else if (layer?.type === "text" && key === "bg.enabled") layer.bg = value
      ? { color: "#17181bdc", radius_pct: 1.2, pad_pct: 1 } : null;
    else if (layer?.type === "text" && key.startsWith("bg.")) {
      const bg = layer.bg ?? { color: "#17181bdc", radius_pct: 1.2, pad_pct: 1 };
      assignProperty(bg, key.slice("bg.".length), value); layer.bg = bg;
    }
    else if (key.startsWith("state-")) {
      if (!layer) return;
      const state = key.slice(6) as RenderState;
      layer.states = layer.states.filter((entry) => entry !== state);
      if (value === true) layer.states.push(state);
    } else if (key === "role-main" && layer?.type === "text") layer.role = value ? "main" : null;
    else if (layer) {
      const coerced = ["z", "x", "y", "w", "h", "opacity", "size_pct", "weight", "max_lines", "media_id"]
        .includes(key) ? Number(value) : value;
      if (key.startsWith("enter.") || key.startsWith("exit.")) {
        const [section, field] = key.split(".");
        assignProperty(layer[section as "enter" | "exit"], field!, coerced);
        if (field === "type" && coerced === "slide") layer[section as "enter" | "exit"].from ??= "left";
      } else assignProperty(layer, key, coerced);
    }
    if (layer) Object.assign(layer, clampGeometry(layer));
    if (layer?.type === "shape") {
      if (layer.shape === "rounded") layer.radius_pct ??= 8;
      else delete layer.radius_pct;
    }
    if (before !== JSON.stringify(editorState())) history?.push(editorState());
    const structureChanges = new Set([
      "duration.mode", "ai.enabled", "tts.enabled", "enter.type", "exit.type", "shape", "fill.mode",
      "border.enabled", "glow.enabled", "ring.enabled", "stroke.enabled", "shadow.enabled", "bg.enabled"
    ]);
    if (structureChanges.has(key)) renderAll(true, input as unknown as HTMLElement);
    else {
      renderCanvas();
      renderTimeline();
      if (key === "name" || key === "z") renderLayerList();
    }
    markDirty();
  }

  function applyTimelineFrame(milliseconds: number): void {
    const scene = makePreviewScene();
    const exitStartMs = timing(scene.visible_ms, scene.layers.map((layer) => layer.exit)).exitStartMs;
    for (const result of previewRendered?.layers ?? []) {
      const entering = result.geometry.enter;
      const exit = result.exit;
      const layer = currentDoc?.layers.find((item) => item.id === result.geometry.id);
      if (!layer) continue;
      const entryProgress = entering.type === "none" ? 1 : Math.max(0, Math.min(1,
        (milliseconds - entering.delay_ms) / Math.max(1, entering.duration_ms)));
      let transform = "none";
      let opacity = result.opacity;
      const entryOffset = animationStyle(entering, true, result.opacity, result.geometry).transform;
      if (entering.type === "fade") opacity = result.opacity * entryProgress;
      else if (entering.type === "scale") transform = `scale(${String(0.8 + 0.2 * entryProgress)})`;
      else if (entering.type === "slide" && entryProgress < 1) {
        const direction = entering.from ?? "left";
        const xRatio = 100 / Math.max(1, result.geometry.w);
        const yRatio = 100 / Math.max(1, result.geometry.h);
        const offsets: Record<string, [string, number]> = {
          left: ["X", -result.geometry.x * xRatio], right: ["X", (100 - result.geometry.x - result.geometry.w) * xRatio],
          top: ["Y", -result.geometry.y * yRatio], bottom: ["Y", (100 - result.geometry.y - result.geometry.h) * yRatio]
        };
        const [axis, offset] = offsets[direction] ?? offsets.left!;
        transform = `translate${axis}(${String(offset * (1 - entryProgress))}%)`;
      }
      if (milliseconds < entering.delay_ms) transform = entryOffset;
      const exitAt = exitStartMs + exit.delay_ms;
      if (exit.type !== "none" && milliseconds >= exitAt) {
        const exitProgress = Math.max(0, Math.min(1, (milliseconds - exitAt) / Math.max(1, exit.duration_ms)));
        if (exit.type === "fade") opacity = result.opacity * (1 - exitProgress);
        else if (exit.type === "scale") transform = `scale(${String(1 - 0.2 * exitProgress)})`;
        else if (exit.type === "slide") {
          const direction = exit.from ?? "left";
          const xRatio = 100 / Math.max(1, result.geometry.w);
          const yRatio = 100 / Math.max(1, result.geometry.h);
          const offsets: Record<string, [string, number]> = {
            left: ["X", -result.geometry.x * xRatio], right: ["X", (100 - result.geometry.x - result.geometry.w) * xRatio],
            top: ["Y", -result.geometry.y * yRatio], bottom: ["Y", (100 - result.geometry.y - result.geometry.h) * yRatio]
          };
          const [axis, offset] = offsets[direction] ?? offsets.left!;
          transform = `translate${axis}(${String(offset * exitProgress)}%)`;
        }
      }
      result.element.style.transition = "none";
      result.element.style.transform = transform;
      result.element.style.opacity = String(opacity);
    }
    seekPreview(milliseconds);
  }

  function renderTimeline(): void {
    timeline.replaceChildren();
    if (!currentDoc) return;
    const scaleMs = 15_000 * 100 / timelineZoom;
    const visibleMs = makePreviewScene().visible_ms;
    timelinePlayheadMs = Math.min(timelinePlayheadMs, visibleMs);
    const zoomLabel = queryDoc<HTMLOutputElement>("[data-timeline-zoom-label]");
    if (zoomLabel) zoomLabel.value = `${String(timelineZoom)}%`;
    const markers = editorDoc.createElement("div"); markers.className = "timeline-markers";
    const visible = editorDoc.createElement("i"); visible.className = "timeline-marker timeline-visible";
    visible.style.left = `${String(Math.min(100, visibleMs / scaleMs * 100))}%`;
    visible.setAttribute("aria-label", "Sichtbare Dauer"); markers.appendChild(visible);
    if (currentDoc.tts.enabled) {
      const tts = editorDoc.createElement("i"); tts.className = "timeline-marker timeline-tts";
      const soundDuration = currentDoc.sound_media_id === null ? 0 :
        media.find((item) => item.id === currentDoc!.sound_media_id)?.duration_ms ?? 0;
      const ttsStart = Math.min(4_000, soundDuration);
      tts.style.left = `${String(Math.min(100, ttsStart / scaleMs * 100))}%`;
      tts.setAttribute("aria-label", `TTS-Start ${String(ttsStart)} Millisekunden`); markers.appendChild(tts);
    }
    const playhead = editorDoc.createElement("button"); playhead.type = "button";
    playhead.className = "timeline-marker timeline-playhead"; playhead.dataset.timelinePlayhead = "true";
    playhead.style.left = `${String(Math.min(100, timelinePlayheadMs / scaleMs * 100))}%`;
    playhead.setAttribute("role", "slider"); playhead.tabIndex = 0;
    playhead.setAttribute("aria-label", `Abspielkopf ${String(timelinePlayheadMs)} Millisekunden`);
    playhead.setAttribute("aria-valuemin", "0"); playhead.setAttribute("aria-valuemax", String(visibleMs));
    playhead.setAttribute("aria-valuenow", String(timelinePlayheadMs));
    markers.appendChild(playhead);
    timeline.appendChild(markers);
    const exitStartMs = timing(visibleMs, currentDoc.layers.map((layer) => layer.exit)).exitStartMs;
    for (const layer of currentDoc.layers) {
      const row = editorDoc.createElement("div"); row.className = "timeline-row"; row.dataset.layerId = layer.id;
      const label = editorDoc.createElement("span"); label.textContent = layer.name; row.appendChild(label);
      const track = editorDoc.createElement("div"); track.className = "timeline-track"; track.dataset.timelineTrack = layer.id;
      for (const key of ["enter", "exit"] as const) {
        const animation = layer[key];
        const bar = editorDoc.createElement("button"); bar.type = "button"; bar.className = `timeline-bar timeline-${key}`;
        bar.dataset.timelineLayer = layer.id; bar.dataset.timelineField = key; bar.dataset.timelineMode = "delay";
        bar.setAttribute("aria-label", `${layer.name} ${key === "enter" ? "Eingang" : "Ausgang"} verschieben`);
        const startMs = key === "exit" ? exitStartMs + animation.delay_ms : animation.delay_ms;
        bar.style.left = `${String(Math.min(100, startMs / scaleMs * 100))}%`;
        bar.style.width = `${String(Math.max(1, Math.min(100, animation.duration_ms / scaleMs * 100)))}%`;
        bar.style.minWidth = "24px";
        const grip = editorDoc.createElement("i"); grip.className = "timeline-end-handle"; grip.dataset.timelineMode = "duration"; grip.dataset.timelineField = key; grip.dataset.timelineLayer = layer.id; grip.setAttribute("aria-hidden", "true");
        bar.appendChild(grip); track.appendChild(bar);
      }
      row.appendChild(track); timeline.appendChild(row);
    }
  }

  function renderAll(preservePropertyFocus = false, focusTarget?: HTMLElement | null): void {
    const active = preservePropertyFocus ? (focusTarget ?? editorDoc.activeElement as HTMLElement | null) : null;
    const scrollAreas = [properties, layerList, timeline].map((element) => ({ element, top: element.scrollTop }));
    const property = active?.dataset.property;
    const layerAction = active?.dataset.layerAction;
    const layerActionId = active?.dataset.layerActionId;
    const selection = active instanceof editorDoc.defaultView!.HTMLInputElement ||
      active instanceof editorDoc.defaultView!.HTMLTextAreaElement
      ? { start: active.selectionStart, end: active.selectionEnd } : null;
    renderCanvas(); renderLayerList(); renderProperties(); renderTimeline();
    for (const area of scrollAreas) area.element.scrollTop = area.top;
    if (property) {
      const replacement = [...properties.querySelectorAll<HTMLElement>("[data-property]")]
        .find((field) => field.dataset.property === property);
      replacement?.focus({ preventScroll: true });
      if (selection && (replacement instanceof editorDoc.defaultView!.HTMLInputElement ||
          replacement instanceof editorDoc.defaultView!.HTMLTextAreaElement)) {
        try { replacement.setSelectionRange(selection.start, selection.end); } catch { /* Number inputs have no selection range. */ }
      }
    } else if (layerAction && layerActionId) {
      const replacement = [...layerList.querySelectorAll<HTMLElement>("[data-layer-action]")]
        .find((field) => field.dataset.layerAction === layerAction && field.dataset.layerActionId === layerActionId);
      replacement?.focus({ preventScroll: true });
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>("[data-add-layer='image'],[data-add-layer='video']")) {
      button.disabled = !media.some((item) => item.kind === button.dataset.addLayer);
      button.title = button.disabled ? "Zuerst ein passendes Medium hochladen." : "";
    }
    const warning = $<HTMLElement>("[data-composition-warning]");
    if (warning) warning.textContent = currentDoc?.layers.some((layer) => layer.type === "text" && layer.role === "main")
      ? "" : "Ohne Haupttext entfallen KI und TTS.";
  }

  function renderAlertList(): void {
    alertsList!.replaceChildren();
    for (const alert of alerts) {
      const row = editorDoc.createElement("div"); row.className = "alert-card";
      const choose = editorDoc.createElement("button"); choose.type = "button"; choose.dataset.alertId = String(alert.id);
      choose.textContent = alert.name; choose.setAttribute("role", "option");
      choose.setAttribute("aria-selected", String(selectedId === alert.id));
      choose.tabIndex = selectedId === alert.id ? 0 : -1;
      choose.addEventListener("click", () => selectAlert(alert)); row.appendChild(choose);
      alertsList!.appendChild(row);
    }
    if (alerts.length === 0) {
      const empty = editorDoc.createElement("p"); empty.textContent = "Noch keine Alerts. Lege einen Alert an."; empty.className = "muted"; alertsList!.appendChild(empty);
    }
  }

  function saveBaseline(): void {
    savedSnapshot = JSON.stringify(editorState());
    markDirty();
  }

  function selectAlert(alert: AlertRow, force = false): void {
    if (!force && isDirty() &&
        !docWindow.confirm("Im Alert-Editor gibt es ungespeicherte Änderungen. Alert trotzdem wechseln?")) return;
    flushTextHistory();
    editorGeneration += 1;
    selectedId = alert.id; selectedRecordId = alert.record_id; revision = alert.revision;
    currentDoc = copy(alert.doc); hiddenLayers = new Set(); lockedLayers = new Set();
    selectedLayerId = currentDoc.layers[0]?.id ?? null;
    const name = $<HTMLInputElement>("[data-alert-name]"); if (name) name.value = alert.name;
    history = new History(editorState(), 50);
    if (conflict) { conflict.hidden = true; conflict.textContent = ""; }
    if (notice) notice.textContent = "";
    saveBaseline(); renderAlertList(); renderAll();
  }

  function startNewAlert(force = false): void {
    if (!force && currentDoc !== null && isDirty() &&
        !docWindow.confirm("Im Alert-Editor gibt es ungespeicherte Änderungen. Neuen Alert anlegen?")) return;
    flushTextHistory();
    editorGeneration += 1;
    selectedId = null; selectedRecordId = ""; revision = 0; currentDoc = newDocument();
    hiddenLayers = new Set(); lockedLayers = new Set(); selectedLayerId = null;
    const name = $<HTMLInputElement>("[data-alert-name]"); if (name) name.value = "Neuer Alert";
    history = new History(editorState(), 50);
    if (notice) notice.textContent = "Neuer Alert. Ebene hinzufügen und anschließend speichern.";
    saveBaseline(); renderAlertList(); renderAll();
  }

  function showConflict(error: any): void {
    if (!conflict) return;
    conflict.hidden = false;
    conflict.replaceChildren();
    const text = editorDoc.createElement("span");
    text.textContent = `Konflikt: Dieser Alert wurde zwischenzeitlich geändert (Revision ${String(error.data?.revision ?? "neu")}).`;
    const reload = editorDoc.createElement("button"); reload.type = "button"; reload.textContent = "Neu laden";
    reload.addEventListener("click", () => { void reloadSelected(); });
    conflict.appendChild(text);
    conflict.appendChild(reload);
  }

  function showConfigConflict(error: any): void {
    if (!conflict) return;
    conflict.hidden = false;
    conflict.replaceChildren();
    const text = editorDoc.createElement("span");
    text.textContent = `Konflikt: Alert-Box-Einstellungen wurden zwischenzeitlich geändert (Revision ${String(error.data?.revision ?? "neu")}).`;
    const reload = editorDoc.createElement("button"); reload.type = "button"; reload.textContent = "Neu laden";
    reload.addEventListener("click", () => { void reloadConfig(); });
    conflict.appendChild(text);
    conflict.appendChild(reload);
  }

  async function reloadConfig(): Promise<void> {
    try {
      const loaded = await request("/config") as any;
      const box = loaded.config?.alert_box;
      if (!box || !Number.isSafeInteger(box.w) || !Number.isSafeInteger(box.h)) throw new Error("Ungültige Alert-Box-Einstellungen.");
      settingsConfig = { ...(loaded.config ?? {}), block_terms: loaded.block_terms ?? [] };
      settingsRevision = loaded.revision ?? settingsRevision;
      canvasSize = { w: box.w, h: box.h }; savedCanvasSize = { ...canvasSize };
      savedCanvasPreset = box.preset ?? "custom";
      editorDoc.dispatchEvent(new docWindow.CustomEvent("alertwerk:config-revision", {
        detail: { revision: settingsRevision, config: settingsConfig, block_terms: loaded.block_terms ?? [] }
      }));
      const width = queryDoc<HTMLInputElement>("[data-box-width]"); if (width) width.value = String(box.w);
      const height = queryDoc<HTMLInputElement>("[data-box-height]"); if (height) height.value = String(box.h);
      const preset = queryDoc<HTMLSelectElement>("[data-box-preset]"); if (preset) preset.value = box.preset ?? "custom";
      const custom = queryDoc<HTMLElement>("[data-custom-size]"); if (custom) custom.hidden = (box.preset ?? "custom") !== "custom";
      const out = queryDoc<HTMLElement>("[data-obs-size]"); if (out) out.textContent = `${String(box.w)} × ${String(box.h)} px`;
      if (conflict) { conflict.hidden = true; conflict.textContent = ""; }
      renderCanvas(); markDirty(); showToast("Aktuelle Alert-Box-Einstellungen geladen.");
    } catch (error) { status((error as Error).message, "error"); }
  }

  async function reloadSelected(): Promise<void> {
    if (selectedId === null) { startNewAlert(true); return; }
    try {
      const latest = await request(`/alerts/${String(selectedId)}`) as AlertRow;
      const index = alerts.findIndex((alert) => alert.id === latest.id);
      if (index >= 0) alerts[index] = latest;
      selectAlert(latest, true);
      showToast("Aktuelle Version geladen.");
    } catch (error) { status((error as Error).message, "error"); }
  }

  async function save(): Promise<void> {
    if (!currentDoc || !isDirty()) return;
    flushTextHistory();
    const saveAlert = isAlertDirty();
    const saveBox = isBoxDirty();
    const submittedId = selectedId;
    const submittedGeneration = editorGeneration;
    const submittedRecordId = selectedRecordId;
    const submittedRevision = revision;
    const submittedDoc = copy(currentDoc);
    const submittedName = currentName();
    const submittedSnapshot = JSON.stringify({ doc: submittedDoc, name: submittedName });
    const submittedCanvas = { ...canvasSize };
    const submittedPreset = queryDoc<HTMLSelectElement>("[data-box-preset]")?.value ?? "custom";
    let configAttempted = false;
    if (saveAlert && !validateDraft(submittedDoc, submittedName)) return;
    const activeToast = queryDoc<HTMLElement>("[data-toast]");
    if (toastTimer !== undefined) docWindow.clearTimeout(toastTimer);
    toastTimer = undefined;
    if (activeToast) activeToast.hidden = true;
    if (saveButton) saveButton.disabled = true;
    status("Speichere …");
    try {
      if (saveBox) {
        configAttempted = true;
        const result = await request("/config", "PUT", { expected_revision: settingsRevision,
          alert_box: { preset: submittedPreset, w: submittedCanvas.w, h: submittedCanvas.h } }) as any;
        settingsConfig = { ...(result.config ?? settingsConfig), block_terms: result.block_terms ?? settingsConfig.block_terms ?? [] };
        settingsRevision = result.revision ?? settingsRevision + 1;
        savedCanvasSize = submittedCanvas;
        savedCanvasPreset = submittedPreset;
        editorDoc.dispatchEvent(new docWindow.CustomEvent("alertwerk:config-revision", {
          detail: { revision: settingsRevision, config: settingsConfig }
        }));
        configAttempted = false;
      }
      if (saveAlert) {
        const body: Record<string, unknown> = { name: submittedName, doc: submittedDoc, expected_revision: submittedRevision };
        if (submittedId !== null) body.expected_record_id = submittedRecordId;
        const saved = await request(submittedId === null ? "/alerts" : `/alerts/${String(submittedId)}`,
          submittedId === null ? "POST" : "PUT", body) as AlertRow;
        const index = alerts.findIndex((alert) => alert.id === saved.id);
        if (index < 0) alerts.unshift(saved); else alerts[index] = saved;
        if (editorGeneration === submittedGeneration) {
          cancelTextHistory();
          selectedId = saved.id; selectedRecordId = saved.record_id; revision = saved.revision;
          savedSnapshot = JSON.stringify({ doc: saved.doc, name: saved.name });
          if (JSON.stringify(editorState()) === submittedSnapshot) {
            currentDoc = copy(saved.doc);
            const name = $<HTMLInputElement>("[data-alert-name]"); if (name) name.value = saved.name;
          }
          history = new History({ doc: saved.doc, name: saved.name }, 50);
          if (JSON.stringify(editorState()) !== savedSnapshot) history.push(editorState());
        }
        renderAlertList();
        editorDoc.dispatchEvent(new docWindow.CustomEvent("alertwerk:alerts-changed"));
      }
      const changedWhileSaving = saveAlert && editorGeneration === submittedGeneration &&
        JSON.stringify(editorState()) !== submittedSnapshot;
      const message = saveAlert && saveBox ? "Alert und Alert-Box gespeichert." : saveBox ? "Alert-Box gespeichert." : "Alert gespeichert.";
      const finalMessage = changedWhileSaving ? `${message} Weitere Änderungen sind noch ungespeichert.` : message;
      status(finalMessage); showToast(finalMessage);
    } catch (error) {
      const issue = error as Error & { status?: number; data?: any };
      if (issue.status === 409 && issue.data?.error === "revision_conflict") {
        if (configAttempted) showConfigConflict(issue);
        else if (saveBox && !saveAlert) showConfigConflict(issue);
        else showConflict(issue);
      } else if (issue.status === 409 && issue.data?.error === "record_identity_conflict") {
        showConflict(issue);
      } else if (issue.data?.error === "validation_failed") {
        const field = issue.data?.fields?.[0] as { field?: string; code?: string } | undefined;
        if (field?.field) {
          for (const element of editorDoc.querySelectorAll<HTMLElement>("[data-layer-id].is-invalid")) element.classList.remove("is-invalid");
          const layerIndex = /^layers\.(\d+)(?:\.|$)/u.exec(field.field)?.[1];
          const layer = layerIndex === undefined ? null : submittedDoc.layers[Number(layerIndex)];
          if (layer) [...canvas.querySelectorAll<HTMLElement>("[data-layer-id]")]
            .find((element) => element.dataset.layerId === layer.id)?.classList.add("is-invalid");
          status(`Alert bitte prüfen: ${field.field}${field.code ? ` (${field.code})` : ""}.`, "error");
        } else status("Alert bitte prüfen: Die gespeicherten Werte entsprechen nicht den Editor-Regeln.", "error");
      } else status(issue.message, "error");
    } finally { markDirty(); }
  }

  function validateDraft(doc: AlertDocument, name: string): boolean {
    if (!name.trim()) { status("Bitte einen Namen eingeben.", "error"); return false; }
    if (name.length > 80) { status("Der Alert-Name darf höchstens 80 Zeichen lang sein.", "error"); return false; }
    if (canvasSize.w < 200 || canvasSize.w > 4096 || canvasSize.h < 200 || canvasSize.h > 4096) {
      status("Breite und Höhe der Alert-Box müssen zwischen 200 und 4096 Pixeln liegen.", "error"); return false;
    }
    for (const element of editorDoc.querySelectorAll(".is-invalid")) element.classList.remove("is-invalid");
    const invalidGeometry = doc.layers.flatMap((layer) => (["x", "y", "w", "h"] as const)
      .filter((field) => !Number.isFinite(layer[field]) || layer[field] < (field === "x" || field === "y" ? -50 : 0.1) || layer[field] > 150)
      .map((field) => ({ layer, field })));
    if (invalidGeometry.length) {
      const { layer, field } = invalidGeometry[0]!;
      for (const element of editorDoc.querySelectorAll<HTMLElement>("[data-layer-id]")) {
        if (element.dataset.layerId === layer.id) element.classList.add("is-invalid");
      }
      status(`Ebene „${layer.name}“: ${field.toUpperCase()} muss zwischen ${field === "x" || field === "y" ? "−50" : "0,1"} und 150 Prozent liegen.`, "error");
      return false;
    }
    const ids = new Set<string>();
    for (const layer of doc.layers) {
      const invalidMedia = (layer.type === "image" || layer.type === "video") && mediaFor(layer.media_id)?.kind !== layer.type;
      if (invalidMedia || ids.has(layer.id)) {
        for (const element of editorDoc.querySelectorAll<HTMLElement>("[data-layer-id]")) {
          if (element.dataset.layerId === layer.id) element.classList.add("is-invalid");
        }
        status(invalidMedia ? `Ebene „${layer.name}“: Bitte ein verfügbares ${layer.type === "image" ? "Bild" : "Video"} auswählen.`
          : "Ebenenkennungen müssen eindeutig sein.", "error");
        return false;
      }
      ids.add(layer.id);
    }
    if (doc.sound_media_id !== null && mediaFor(doc.sound_media_id)?.kind !== "audio") {
      status("Bitte einen verfügbaren Sound auswählen oder „Kein Sound“ wählen.", "error"); return false;
    }
    if (doc.layers.filter((layer) => layer.type === "text" && layer.role === "main").length > 1) {
      status("Nur eine Textebene darf als Haupttext markiert sein.", "error"); return false;
    }
    return true;
  }

  function discard(): void {
    canvasSize = { ...savedCanvasSize };
    const preset = queryDoc<HTMLSelectElement>("[data-box-preset]"); if (preset) preset.value = savedCanvasPreset;
    const width = queryDoc<HTMLInputElement>("[data-box-width]"); if (width) width.value = String(canvasSize.w);
    const height = queryDoc<HTMLInputElement>("[data-box-height]"); if (height) height.value = String(canvasSize.h);
    const out = queryDoc<HTMLElement>("[data-obs-size]"); if (out) out.textContent = `${String(canvasSize.w)} × ${String(canvasSize.h)} px`;
    const custom = queryDoc<HTMLElement>("[data-custom-size]"); if (custom) custom.hidden = savedCanvasPreset !== "custom";
    if (selectedId === null) { startNewAlert(true); renderCanvas(); markDirty(); return; }
    const original = alerts.find((alert) => alert.id === selectedId);
    if (original) selectAlert(original, true);
    renderCanvas(); markDirty();
  }

  async function deleteSelected(): Promise<void> {
    if (selectedId === null) return;
    if (isDirty() && !docWindow.confirm("Im Alert-Editor gibt es ungespeicherte Änderungen. Alert trotzdem löschen?")) return;
    const deletingId = selectedId;
    const deletingGeneration = editorGeneration;
    try {
      await request(`/alerts/${String(deletingId)}`, "DELETE", {
        expected_revision: revision, expected_record_id: selectedRecordId
      });
      alerts = alerts.filter((alert) => alert.id !== deletingId);
      editorDoc.dispatchEvent(new docWindow.CustomEvent("alertwerk:alerts-changed"));
      if (editorGeneration === deletingGeneration) {
        if (alerts.length) selectAlert(alerts[0]!, true); else startNewAlert(true);
      } else renderAlertList();
      status("Alert gelöscht.");
    } catch (error) {
      const issue = error as Error & { status?: number; data?: any };
      if (issue.status === 409 && issue.data?.error === "in_use") {
        const names = issue.data.used_by?.map((entry: { name: string }) => entry.name).join(", ") ?? "";
        status(`Dieser Alert wird noch verwendet: ${names}`, "error");
      } else status(issue.message, "error");
    }
  }

  function pointerDown(event: PointerEvent): void {
    const target = event.target as HTMLElement;
    const element = target.closest<HTMLElement>("[data-layer-id]");
    if (!element || !currentDoc) return;
    const layerId = element.dataset.layerId!;
    const layer = currentDoc.layers.find((candidate) => candidate.id === layerId);
    if (!layer) return;
    selectedLayerId = layerId;
    renderAll();
    if (lockedLayers.has(layerId)) return;
    const handle = target.closest<HTMLElement>("[data-resize]")?.dataset.resize;
    pointer = { id: event.pointerId, layerId, action: handle ? "resize" : "move", handle: handle ?? "",
      startX: event.clientX, startY: event.clientY, original: { x: layer.x, y: layer.y, w: layer.w, h: layer.h },
      before: JSON.stringify(editorState()) };
    dragHistoryStart = pointer.before;
    try { canvasStage!.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional in DOM test environments. */ }
    event.preventDefault();
  }

  function pointerMove(event: PointerEvent): void {
    if (pointer?.id === event.pointerId) {
      const rect = canvas!.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dx = (event.clientX - pointer.startX) / rect.width * 100;
      const dy = (event.clientY - pointer.startY) / rect.height * 100;
      const proposed = pointer.action === "move"
        ? { ...pointer.original, x: pointer.original.x + dx, y: pointer.original.y + dy }
        : resize(pointer.original, pointer.handle, dx, dy, event.shiftKey);
      const result = pointer.action === "resize"
        ? snapResizeGeometry(currentDoc!.layers as PositionedLayer[], pointer.layerId, pointer.original,
          pointer.handle, proposed, event.shiftKey, event.altKey)
        : snap(currentDoc!.layers as PositionedLayer[], pointer.layerId, proposed, event.altKey);
      lastGuides = result.guides;
      setGeometry(pointer.layerId, result.geometry);
      drawGuides(lastGuides);
      return;
    }
    if (timelinePointer?.id === event.pointerId) {
      const scaleMs = 15_000 * 100 / timelineZoom;
      if (timelinePointer.mode === "playhead") {
        timelinePlayheadMs = Math.min(makePreviewScene().visible_ms,
          Math.max(0, Math.round((event.clientX - timelinePointer.left) / timelinePointer.width * scaleMs / 50) * 50));
        renderTimeline();
        applyTimelineFrame(timelinePlayheadMs);
        return;
      }
      const deltaMs = Math.round((event.clientX - timelinePointer.startX) / timelinePointer.width * scaleMs / 50) * 50;
      const animation = currentDoc?.layers.find((layer) => layer.id === timelinePointer!.layerId)?.[
        timelinePointer.field as "enter" | "exit"];
      if (!animation) return;
      if (timelinePointer.mode === "delay") animation.delay_ms = Math.min(5_000 - animation.duration_ms, Math.max(0, timelinePointer.original + deltaMs));
      else animation.duration_ms = Math.min(5_000 - animation.delay_ms, Math.max(0, timelinePointer.original + deltaMs));
      renderTimeline(); markDirty();
    }
  }

  function pointerUp(event: PointerEvent): void {
    if (pointer?.id === event.pointerId) {
      if (dragHistoryStart !== JSON.stringify(editorState())) history?.push(editorState());
      pointer = null; dragHistoryStart = ""; lastGuides = []; drawGuides([]); renderAll(); markDirty();
    }
    if (timelinePointer?.id === event.pointerId) {
      if (timelinePointer.mode !== "playhead" && timelinePointer.before !== JSON.stringify(editorState())) history?.push(editorState());
      const playheadOnly = timelinePointer.mode === "playhead";
      timelinePointer = null;
      if (playheadOnly) renderTimeline(); else { renderAll(); markDirty(); }
    }
  }

  function timelineDown(event: PointerEvent): void {
    const target = event.target as HTMLElement;
    if (target.closest("[data-timeline-playhead]") && currentDoc) {
      const track = target.closest<HTMLElement>(".timeline-markers");
      if (!track) return;
      const rect = track.getBoundingClientRect();
      timelinePointer = { id: event.pointerId, layerId: "", field: "playhead", mode: "playhead",
        startX: event.clientX, original: timelinePlayheadMs, before: JSON.stringify(editorState()),
        width: rect.width || 1, left: rect.left };
      try { timeline!.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional in DOM test environments. */ }
      event.preventDefault(); return;
    }
    const bar = target.closest<HTMLElement>("[data-timeline-layer]");
    if (!bar || !currentDoc) return;
    const track = bar.closest<HTMLElement>("[data-timeline-track]");
    const field = bar.dataset.timelineField as "enter" | "exit";
    const layer = currentDoc.layers.find((item) => item.id === bar.dataset.timelineLayer);
    if (!layer || !track) return;
    const mode = target.closest(".timeline-end-handle") ? "duration" : "delay";
    const rect = track.getBoundingClientRect();
    timelinePointer = { id: event.pointerId, layerId: layer.id, field, mode, startX: event.clientX,
      original: layer[field][mode === "delay" ? "delay_ms" : "duration_ms"],
      before: JSON.stringify(editorState()), width: rect.width || 1, left: rect.left };
    try { timeline!.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional in DOM test environments. */ }
    event.preventDefault();
  }

  function onKeyDown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    if (target.matches("[data-timeline-playhead]")) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      flushTextHistory();
      const result = event.shiftKey ? history?.redo() : history?.undo();
      if (result) restoreHistory(result); event.preventDefault(); return;
    }
    if (!selectedLayerId || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key) ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
    const layer = selectedLayer(); if (!layer || lockedLayers.has(layer.id)) return;
    const step = event.shiftKey ? 5 : 0.5;
    if (event.key === "ArrowLeft") layer.x -= step;
    if (event.key === "ArrowRight") layer.x += step;
    if (event.key === "ArrowUp") layer.y -= step;
    if (event.key === "ArrowDown") layer.y += step;
    Object.assign(layer, clampGeometry(layer));
    renderAll(true); markDirty(); scheduleTextHistory(); event.preventDefault();
  }

  function setCanvasSize(width: number, height: number, preset: string): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 200 || width > 4096 || height < 200 || height > 4096) {
      status("Breite und Höhe der Alert-Box müssen zwischen 200 und 4096 Pixeln liegen.", "error");
      const widthField = queryDoc<HTMLInputElement>("[data-box-width]"); if (widthField) widthField.value = String(canvasSize.w);
      const heightField = queryDoc<HTMLInputElement>("[data-box-height]"); if (heightField) heightField.value = String(canvasSize.h);
      return;
    }
    canvasSize = { w: width, h: height };
    const out = queryDoc<HTMLElement>("[data-obs-size]");
    if (out) out.textContent = `${String(width)} × ${String(height)} px`;
    const custom = queryDoc<HTMLElement>("[data-custom-size]");
    if (custom) custom.hidden = preset !== "custom";
    renderCanvas();
    markDirty();
  }

  function installHandlers(): void {
    renderPresetChoices();
    alertsList?.setAttribute("role", "listbox");
    alertsList?.setAttribute("aria-label", "Alerts");
    alertsList?.addEventListener("keydown", (event) => {
      if (!(event instanceof docWindow.KeyboardEvent) || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
      const options = [...alertsList.querySelectorAll<HTMLButtonElement>("[role='option']")];
      if (!options.length) return;
      const current = options.indexOf(event.target as HTMLButtonElement);
      const next = options[(current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length];
      next?.focus(); event.preventDefault();
    });
    root.addEventListener("input", (event) => {
      const input = event.target as HTMLInputElement | HTMLTextAreaElement;
      if (input.matches("[data-property]") && input.dataset.property === "text" && selectedLayer()?.type === "text") {
        (selectedLayer() as Extract<CompositionLayer, { type: "text" }>).text = input.value;
        renderCanvas(); markDirty(); scheduleTextHistory(); return;
      }
      if (input.matches("[data-alert-name]")) { markDirty(); scheduleTextHistory(); }
    });
    root.addEventListener("change", (event) => {
      const input = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
      if (input.matches("[data-property]") && !(input.dataset.property === "text")) applyProperty(input);
    });
    root.addEventListener("click", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-add-layer]");
      if (button) { addLayer(button.dataset.addLayer as CompositionLayer["type"]); return; }
      const insert = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-preset-insert]");
      if (insert) { insertPreset(queryDoc<HTMLSelectElement>("[data-editor-preset]")?.value ?? ""); return; }
      const importButton = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-starter-import]");
      if (importButton) { importStarter(queryDoc<HTMLSelectElement>("[data-starter-composition]")?.value ?? ""); return; }
      const undo = (event.target as HTMLElement).closest("[data-editor-undo]");
      if (undo) { flushTextHistory(); const state = history?.undo(); if (state) restoreHistory(state); return; }
      const redo = (event.target as HTMLElement).closest("[data-editor-redo]");
      if (redo) { flushTextHistory(); const state = history?.redo(); if (state) restoreHistory(state); return; }
      const play = (event.target as HTMLElement).closest("[data-editor-play]");
      if (play) { if (previewPlaying) stopPreview(); else startPreview(); return; }
      const sound = (event.target as HTMLElement).closest("[data-preview-sound]");
      if (sound) { previewSound = !previewSound; renderCanvas(); return; }
      const saveNow = (event.target as HTMLElement).closest("[data-editor-save]");
      if (saveNow) { void save(); return; }
      const discardNow = (event.target as HTMLElement).closest("[data-editor-discard]");
      if (discardNow) { discard(); return; }
      const create = (event.target as HTMLElement).closest("[data-alert-create]");
      if (create) { startNewAlert(); return; }
      const remove = (event.target as HTMLElement).closest("[data-alert-delete]");
      if (remove) { void deleteSelected(); return; }
    });
    canvasStage.addEventListener("pointerdown", pointerDown);
    canvasStage.addEventListener("pointermove", pointerMove);
    canvasStage.addEventListener("pointerup", pointerUp);
    canvasStage.addEventListener("pointercancel", pointerUp);
    timeline.addEventListener("pointerdown", timelineDown);
    timeline.addEventListener("pointermove", pointerMove);
    timeline.addEventListener("pointerup", pointerUp);
    timeline.addEventListener("pointercancel", pointerUp);
    timeline.addEventListener("keydown", (event) => {
      const target = event.target as HTMLElement;
      if (!target.matches("[data-timeline-playhead]") || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const visibleMs = makePreviewScene().visible_ms;
      timelinePlayheadMs = event.key === "Home" ? 0 : event.key === "End" ? visibleMs :
        Math.min(visibleMs, Math.max(0, timelinePlayheadMs + (event.key === "ArrowRight" ? 50 : -50) * (event.shiftKey ? 10 : 1)));
      renderTimeline();
      applyTimelineFrame(timelinePlayheadMs);
      timeline.querySelector<HTMLElement>("[data-timeline-playhead]")?.focus({ preventScroll: true });
      event.preventDefault();
    });
    queryDoc<HTMLInputElement>("[data-timeline-zoom]")?.addEventListener("input", (event) => {
      timelineZoom = Number((event.target as HTMLInputElement).value);
      renderTimeline();
    });
    root.addEventListener("keydown", onKeyDown);
    $<HTMLSelectElement>("[data-preview-type]")?.addEventListener("change", (event) => {
      previewType = (event.target as HTMLSelectElement).value;
      renderAll();
    });
    $<HTMLSelectElement>("[data-preview-state]")?.addEventListener("change", (event) => {
      previewState = (event.target as HTMLSelectElement).value as RenderState;
      renderAll();
    });
    queryDoc<HTMLSelectElement>("[data-box-preset]")?.addEventListener("change", (event) => {
      const preset = (event.target as HTMLSelectElement).value;
      const sizes: Record<string, [number, number]> = { "16:9": [1920, 1080], "4:1": [1600, 400], "3:1": [1500, 500],
        "1:1": [1080, 1080], "9:16": [1080, 1920] };
      if (sizes[preset]) setCanvasSize(...sizes[preset]!, preset);
      else setCanvasSize(Number(queryDoc<HTMLInputElement>("[data-box-width]")?.value ?? canvasSize.w),
        Number(queryDoc<HTMLInputElement>("[data-box-height]")?.value ?? canvasSize.h), preset);
    });
    for (const input of editorDoc.querySelectorAll<HTMLInputElement>("[data-box-width], [data-box-height]")) {
      input.addEventListener("change", () => setCanvasSize(Number(queryDoc<HTMLInputElement>("[data-box-width]")?.value),
        Number(queryDoc<HTMLInputElement>("[data-box-height]")?.value), "custom"));
    }
    const previewTypeSelect = $<HTMLSelectElement>("[data-preview-type]");
    if (previewTypeSelect) for (const type of cfg.eventTypes) {
      const option = editorDoc.createElement("option"); option.value = type; option.textContent = type; previewTypeSelect.appendChild(option);
    }
    const boxPreset = queryDoc<HTMLSelectElement>("[data-box-preset]");
    if (boxPreset && cfg.alertBox?.preset) boxPreset.value = cfg.alertBox.preset;
    const editorSave = $<HTMLButtonElement>("[data-editor-save]");
    if (editorSave) {
      editorSave.addEventListener("click", () => { void save(); });
    }
    // The settings client owns the shared save bar and routes these actions by active panel.
    editorDoc.addEventListener("alertwerk:save-alerts", () => { void save(); });
    editorDoc.addEventListener("alertwerk:discard-alerts", discard);
    editorDoc.addEventListener("alertwerk:section", (event) => {
      const panel = (event as CustomEvent<{ panel?: string }>).detail?.panel;
      if (panel === "alerts") renderCanvas();
    });
    editorDoc.addEventListener("alertwerk:default-voice", (event) => {
      const voice = (event as CustomEvent<{ voice?: string }>).detail?.voice;
      if (typeof voice === "string") defaultVoice = voice;
    });
    editorDoc.addEventListener("alertwerk:config-revision", (event) => {
      const detail = (event as CustomEvent<{ revision?: number; config?: Record<string, unknown> }>).detail;
      const box = detail?.config?.alert_box as { preset?: string; w?: number; h?: number } | undefined;
      if (!Number.isSafeInteger(detail?.revision) || !box || !Number.isSafeInteger(box.w) || !Number.isSafeInteger(box.h)) return;
      const boxMatchesSaved = box.w === savedCanvasSize.w && box.h === savedCanvasSize.h &&
        (box.preset ?? "custom") === savedCanvasPreset;
      if (isBoxDirty() && !boxMatchesSaved) return;
      settingsRevision = detail.revision!;
      settingsConfig = detail.config!;
      if (!isBoxDirty()) {
        canvasSize = { w: box.w!, h: box.h! };
        savedCanvasSize = { ...canvasSize };
        savedCanvasPreset = box.preset ?? "custom";
        const width = queryDoc<HTMLInputElement>("[data-box-width]"); if (width) width.value = String(box.w);
        const height = queryDoc<HTMLInputElement>("[data-box-height]"); if (height) height.value = String(box.h);
        const preset = queryDoc<HTMLSelectElement>("[data-box-preset]"); if (preset) preset.value = savedCanvasPreset;
        const custom = queryDoc<HTMLElement>("[data-custom-size]"); if (custom) custom.hidden = savedCanvasPreset !== "custom";
        const out = queryDoc<HTMLElement>("[data-obs-size]"); if (out) out.textContent = `${String(box.w)} × ${String(box.h)} px`;
        renderCanvas(); markDirty();
      }
    });
    editorDoc.addEventListener("alertwerk:media-changed", () => { void reloadMedia(); });
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver((entries) => {
        if (entries.some((entry) => entry.contentRect.height > 0)) renderCanvas();
      });
      observer.observe(canvasStage);
    }
  }

  async function load(): Promise<void> {
    try {
      const [alertData, mediaData, rawConfigData, voiceData] = await Promise.all([
        request("/alerts"), request("/media"), request("/config").catch(() => ({})), request("/voices").catch(() => ({}))
      ]);
      const configData = rawConfigData as any;
      alerts = alertData.alerts as AlertRow[];
      media = mediaData.media as MediaRow[];
      const box = configData.config?.alert_box ?? cfg.alertBox;
      settingsConfig = { ...(configData.config ?? {}), block_terms: configData.block_terms ?? [] };
      settingsRevision = configData.revision ?? 1;
      defaultVoice = (voiceData as any).voice ?? defaultVoice;
      if (box && Number.isSafeInteger(box.w) && Number.isSafeInteger(box.h)) {
        canvasSize = { w: box.w, h: box.h };
        savedCanvasSize = { ...canvasSize };
        savedCanvasPreset = box.preset ?? "custom";
        const width = queryDoc<HTMLInputElement>("[data-box-width]"); if (width) width.value = String(box.w);
        const height = queryDoc<HTMLInputElement>("[data-box-height]"); if (height) height.value = String(box.h);
        const preset = queryDoc<HTMLSelectElement>("[data-box-preset]"); if (preset) preset.value = box.preset ?? "custom";
        const custom = queryDoc<HTMLElement>("[data-custom-size]"); if (custom) custom.hidden = (box.preset ?? "custom") !== "custom";
      }
      renderAlertList();
      if (alerts.length) selectAlert(alerts[0]!); else startNewAlert();
      const obsSize = queryDoc<HTMLElement>("[data-obs-size]");
      if (obsSize) obsSize.textContent = `${String(canvasSize.w)} × ${String(canvasSize.h)} px`;
      if (mediaChoice) mediaChoice.replaceChildren();
    } catch (error) { status(`Alerts konnten nicht geladen werden: ${(error as Error).message}`, "error"); }
  }

  async function reloadMedia(): Promise<void> {
    try {
      media = ((await request("/media")) as { media: MediaRow[] }).media;
      renderAll();
    } catch (error) { status(`Medien konnten nicht aktualisiert werden: ${(error as Error).message}`, "error"); }
  }

  installHandlers();
  load();
}

export function compositionEditorClientScript(): string {
  return `(()=>{const render=${renderScene.toString()};const overlayCanvasFit=${overlayCanvasFit.toString()};const snapGeometry=${snapGeometry.toString()};const snap=snapGeometry;const snapResizeGeometry=${snapResizeGeometry.toString()};const orderLayersForEditor=${orderLayersForEditor.toString()};const resize=${resizeGeometry.toString()};const clampGeometry=${clampGeometry.toString()};const History=${BoundedHistory.toString()};const animationStyle=${overlayAnimationStyle.toString()};const timing=${overlayTiming.toString()};${resolveSceneClientSource()}const presets=${JSON.stringify(COMPOSITION_PRESETS)};const starters=${JSON.stringify(STARTER_COMPOSITIONS)};const voiceOptions=${JSON.stringify(GOOGLE_TTS_VOICES)};(${initCompositionEditor.toString()})(document.getElementById('composition-editor'),JSON.parse(document.getElementById('settings-data').textContent),render,snap,resize,History,animationStyle,timing,resolveScene,presets,starters,voiceOptions);})();`;
}
