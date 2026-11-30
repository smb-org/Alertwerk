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
  eventLabels?: Record<string, string>;
  alertBox?: { preset?: string; w?: number; h?: number };
};

type AlertRow = { id: number; record_id: string; name: string; doc: AlertDocument; revision: number; used_by?: Array<{ name: string }> };
type MediaRow = { id: number; kind: "image" | "video" | "audio"; name: string; mime: string; bytes: number;
  duration_ms: number | null; url: string; used_by?: Array<{ name: string }> };

export function fitCanvasPreview(sourceWidth: number, sourceHeight: number, viewportWidth: number, viewportHeight: number):
  { scale: number; left: number; top: number } {
  const scale = Math.min(viewportWidth / sourceWidth, viewportHeight / sourceHeight);
  return { scale, left: (viewportWidth - sourceWidth * scale) / 2, top: (viewportHeight - sourceHeight * scale) / 2 };
}

export function uniqueAlertCopyName(sourceName: string, existingNames: readonly string[]): string {
  const existing = new Set(existingNames.map((name) => name.toLocaleLowerCase("de-DE")));
  let suffixNumber = 1;
  let candidate: string;
  do {
    const suffix = suffixNumber === 1 ? " Kopie" : ` Kopie ${String(suffixNumber)}`;
    candidate = `${sourceName.slice(0, 80 - suffix.length).trimEnd()}${suffix}`;
    suffixNumber += 1;
  } while (existing.has(candidate.toLocaleLowerCase("de-DE")));
  return candidate;
}

export function compositionLayerIndexFromErrorPath(path: string): number | null {
  const match = /^layers(?:\[(\d+)\]|\.(\d+))(?:\.|\[|$)/u.exec(path);
  if (!match) return null;
  const index = Number(match[1] ?? match[2]);
  return Number.isSafeInteger(index) ? index : null;
}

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
  const alertOverview = queryDoc<HTMLElement>("[data-alert-overview]");
  const editorWorkspace = queryDoc<HTMLElement>("[data-editor-workspace]");
  const boxSettings = queryDoc<HTMLElement>("[data-box-settings]");
  const boxSettingsHome = queryDoc<HTMLElement>("[data-box-settings-home]");
  const boxSettingsSlot = queryDoc<HTMLElement>("[data-box-settings-slot]");
  const boxConflictOverview = queryDoc<HTMLDivElement>("[data-box-conflict-overview]");
  const conflict = $<HTMLDivElement>("[data-editor-conflict]");
  const saveButton = queryDoc<HTMLButtonElement>("[data-page-save]");
  const discardButton = queryDoc<HTMLButtonElement>("[data-page-discard]");
  const saveState = queryDoc<HTMLElement>("[data-page-save-state]");
  const mediaChoice = $<HTMLSelectElement>("[data-property-media]");
  const placeholderNames: Record<string, string[]> = {
    "channel.raid": ["name", "event", "channel", "viewers", "category", "ai"],
    "channel.follow": ["name", "event", "channel", "ai"],
    "channel.subscribe": ["name", "event", "channel", "tier", "ai"],
    "channel.subscription.gift": ["name", "event", "channel", "amount", "tier", "total_gifted", "ai"],
    "channel.subscription.message": ["name", "event", "channel", "tier", "months", "streak", "message", "ai"],
    "channel.cheer": ["name", "event", "channel", "amount", "message", "ai"],
    "channel.bits.use": ["name", "event", "channel", "amount", "message", "type", "ai"],
    "channel.channel_points_custom_reward_redemption.add": ["name", "event", "channel", "reward", "cost", "message", "ai"],
    "channel.shoutout.create": ["name", "event", "channel", "viewers", "ai"],
    "channel.shoutout.receive": ["name", "event", "channel", "viewers", "ai"],
    "channel.hype_train.begin": ["name", "event", "channel", "level", "total", "goal", "progress", "ai"],
    "channel.hype_train.progress": ["name", "event", "channel", "level", "total", "goal", "progress", "ai"],
    "channel.hype_train.end": ["name", "event", "channel", "level", "total", "ai"],
    "channel.chat.message": ["name", "event", "channel", "command", "args", "message", "ai"],
    "alertwerk.test": ["name", "event", "channel", "ai"],
    "alertwerk.follow_wave": ["event", "channel", "count", "ai"]
  };
  const examples: Record<string, string> = {
    name: "Mara", event: "folgt jetzt", channel: "Dein Kanal", viewers: "24", category: "Just Chatting",
    tier: "Stufe 1", amount: "100", total_gifted: "250", months: "6", streak: "3", message: "Hallo zusammen!",
    type: "Power-up", reward: "Hydrate", cost: "500", level: "3", total: "1200", goal: "1600",
    progress: "75", command: "!hallo", args: "an alle", count: "12",
    ai: "Ihr kommt direkt aus Elden Ring? Dann sind die Bosse hier ein Klacks."
  };
  let alerts: AlertRow[] = [];
  let sidebarAlertId: number | null = null;
  let media: MediaRow[] = [];
  let selectedId: number | null = null;
  let selectedRecordId = "";
  let editorGeneration = 0;
  let mediaReloadGeneration = 0;
  let configReloadInFlight = false;
  const alertReloadsInFlight = new Set<number>();
  let revision = 0;
  let currentDoc: AlertDocument | null = null;
  let alertSettingsOpen = true;
  let history: InstanceType<typeof BoundedHistory<Record<string, unknown>>> | null = null;
  let savedSnapshot = "";
  let hiddenLayers = new Set<string>();
  let lockedLayers = new Set<string>();
  const invalidLayerIds = new Set<string>();
  let selectedLayerId: string | null = null;
  let previewType = "channel.raid";
  let previewState: RenderState = "normal";
  const timelineZoom = 100;
  let timelinePlayheadMs = 0;
  let previewPlaying = false;
  let previewPhase: "enter" | "exit" = "enter";
  let previewRendered: ReturnType<typeof render> | null = null;
  let previewSound = false;
  let previewTimers: number[] = [];
  let previewAudio: HTMLAudioElement | null = null;
  const alertMutationsInFlight = new Set<number>();
  let previewResizeObserver: ResizeObserver | null = null;
  let tilePreviewObserver: IntersectionObserver | null = null;
  let alertUsageGeneration = 0;
  let latestRuleSnapshot: any[] | null = null;
  const savesInFlight = new Set<number>();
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
      const codes: Record<string, string> = {
        not_authorized: "Twitch muss neu autorisiert werden.", forbidden: "Du hast keine Berechtigung für diese Aktion.",
        alert_not_found: "Der Alert ist nicht mehr verfügbar.", alert_name_exists: "Ein Alert mit diesem Namen existiert bereits.",
        alert_limit: "Das Alert-Limit ist erreicht.", in_use: "Dieser Alert wird noch verwendet.", revision_conflict: "Der Alert wurde zwischenzeitlich geändert.",
        record_identity_conflict: "Der Alert wurde zwischenzeitlich ersetzt.", invalid_expected_revision: "Die Änderungen konnten nicht übernommen werden.",
        request_failed: "Die Anfrage konnte nicht abgeschlossen werden.", validation_failed: "Bitte prüfe die Alert-Komposition.",
        media_not_found: "Das Medium ist nicht mehr verfügbar.", upload_failed: "Der Upload ist fehlgeschlagen."
      };
      const code = String(data?.error ?? "request_failed");
      const error = new Error(codes[code] ?? "Die Aktion konnte nicht abgeschlossen werden.") as Error & { status: number; data: any; code: string };
      error.status = response.status;
      error.data = data;
      error.code = code;
      throw error;
    }
    return data;
  }

  function status(text: string, kind: "ok" | "error" = "ok"): void {
    if (!text) return;
    const safeText = /^[a-z][a-z0-9_]+$/u.test(text) ? "Die Aktion konnte nicht abgeschlossen werden." : text;
    showToast(safeText, kind === "error" ? "error" : "status");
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

  function samplePreviewContext(type: string) {
    const avatarPlaceholder = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="rgb(52 57 64)"/><circle cx="50" cy="36" r="18" fill="#a6a39b"/><path d="M14 100c2-23 16-36 36-36s34 13 36 36" fill="#a6a39b"/></svg>`;
    const placeholders = Object.fromEntries((placeholderNames[type] ?? ["name", "event", "channel", "ai"])
      .filter((key) => key !== "event").map((key) => [key, examples[key] ?? ""]));
    if (type === "channel.raid") {
      placeholders.name = "Raider42";
      placeholders.viewers = "24";
    }
    return {
      event: { type, placeholders, avatarUrl: `data:image/svg+xml,${encodeURIComponent(avatarPlaceholder)}` },
      options: { canvas: { ...canvasSize }, aiText: examples.ai }
    };
  }

  function makePreviewScene(): ResolvedScene {
    const doc = currentDoc!;
    const visibleDoc = { ...doc, layers: doc.layers.filter((layer) => !hiddenLayers.has(layer.id)) };
    const mediaUrls = new Map(media.filter((item) => item.kind === "image" || item.kind === "video")
      .map((item) => [item.id, { url: item.url, kind: item.kind as "image" | "video" }]));
    const mediaDurations = new Map(media.filter((item) => item.duration_ms !== null)
      .map((item) => [item.id, item.duration_ms!]));
    const sound = doc.sound_media_id === null ? null : mediaFor(doc.sound_media_id);
    const sample = samplePreviewContext(previewType);
    return resolve(visibleDoc, previewState, sample.event,
      { ...sample.options, mediaUrls, mediaDurations, soundUrl: sound?.url ?? null });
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
      const label = editorDoc.createElement("span");
      label.className = "snap-guide-label";
      label.textContent = `${guide.axis} ${guide.value.toFixed(1).replace(".", ",")} %`;
      line.appendChild(label);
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
    const area = canvasStage.closest<HTMLElement>(".canvas-stage-area");
    const frame = canvasStage.parentElement as HTMLElement | null;
    if (area && frame && area.clientWidth > 0 && area.clientHeight > 0) {
      const areaStyle = docWindow.getComputedStyle(area);
      const available = { width: area.clientWidth - parseFloat(areaStyle.paddingLeft) - parseFloat(areaStyle.paddingRight),
        height: area.clientHeight - parseFloat(areaStyle.paddingTop) - parseFloat(areaStyle.paddingBottom) };
      const fit = overlayCanvasFit({ width: Math.min(1040, available.width), height: available.height }, canvasSize);
      const width = canvasSize.w * fit.scale, height = canvasSize.h * fit.scale;
      frame.style.width = `${String(width)}px`; frame.style.height = `${String(height)}px`;
      canvasStage.style.width = `${String(width)}px`; canvasStage.style.height = `${String(height)}px`;
    }
    const previewHeight = canvasStage.offsetHeight;
    if (previewHeight <= 0) return;
    const scene = makePreviewScene();
    const rendered = render(canvas, scene, { canvasHeight: previewHeight, muted: !previewSound,
      ttsActive: currentDoc.tts.enabled, autoplay: false });
    previewRendered = rendered;
    for (const result of rendered.layers) {
      const layer = currentDoc.layers.find((item) => item.id === result.geometry.id);
      if (!layer) continue;
      result.element.classList.add("editor-layer");
      result.element.classList.toggle("is-selected", selectedLayerId === layer.id);
      result.element.classList.toggle("is-locked", lockedLayers.has(layer.id));
      result.element.classList.toggle("is-invalid", invalidLayerIds.has(layer.id));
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
    const selected = selectedLayer();
    if (selected) {
      const selectedGeometry = previewRendered?.layers.find((item) => item.geometry.id === selected.id)?.geometry ?? selected;
      const selectionLabel = editorDoc.createElement("div"); selectionLabel.className = "selection-label";
      selectionLabel.textContent = `${selected.name} · ${selectedGeometry.w.toFixed(1).replace(".", ",")} × ${selectedGeometry.h.toFixed(1).replace(".", ",")} %`;
      selectionLabel.style.left = `clamp(0px, ${String(selectedGeometry.x)}%, calc(100% - 240px))`;
      selectionLabel.style.top = `${String(selectedGeometry.y)}%`;
      canvasStage.appendChild(selectionLabel);
    }
    if (previewPlaying) for (const video of rendered.media) void video.play().catch(() => undefined);
    drawGuides(lastGuides);
    const soundToggle = $<HTMLButtonElement>("[data-preview-sound]");
    if (soundToggle) {
      soundToggle.setAttribute("aria-pressed", String(previewSound));
      soundToggle.setAttribute("aria-label", previewSound ? "Ton ausschalten" : "Ton einschalten");
      soundToggle.title = previewSound ? "Ton ausschalten" : "Ton einschalten";
    }
    const dimensions = queryDoc<HTMLElement>("[data-canvas-dimensions]");
    const preset = queryDoc<HTMLSelectElement>("[data-box-preset]")?.value ?? "custom";
    if (dimensions) dimensions.textContent = `Alert-Box ${preset === "custom" ? "benutzerdefiniert" : preset} · OBS-Quelle ${String(canvasSize.w)} × ${String(canvasSize.h)}`;
    const zoom = queryDoc<HTMLSelectElement>("[data-canvas-zoom]");
    if (zoom && canvasStage.dataset.zoom) zoom.value = canvasStage.dataset.zoom;
  }

  function setGeometry(layerId: string, geometry: Geometry, displayGeometry?: Geometry): void {
    const layer = currentDoc?.layers.find((item) => item.id === layerId);
    if (!layer) return;
    Object.assign(layer, clampGeometry(geometry));
    const display = displayGeometry ?? layer;
    const element = [...canvas.querySelectorAll<HTMLElement>("[data-layer-id]")]
      .find((candidate) => candidate.dataset.layerId === layerId);
    if (element) Object.assign(element.style, { left: `${String(display.x)}%`, top: `${String(display.y)}%`,
      width: `${String(display.w)}%`, height: `${String(display.h)}%` });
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
    for (const element of previewRendered?.media ?? []) {
      if (element instanceof docWindow.HTMLMediaElement) element.pause();
    }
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
    const initialScene = makePreviewScene();
    const loop = queryDoc<HTMLInputElement>("[data-preview-loop]")?.checked === true;
    const loopStartWasReset = loop && timelinePlayheadMs >= initialScene.visible_ms;
    if (loopStartWasReset) timelinePlayheadMs = 0;
    const startAtMs = timelinePlayheadMs;
    clearPreviewTimers();
    previewPlaying = true;
    previewPhase = "enter";
    const play = $<HTMLButtonElement>("[data-editor-play]"); if (play) play.textContent = "Stoppen";
    renderCanvas();
    seekPreview(startAtMs);
    const scene = makePreviewScene();
    if (previewSound && scene.sound?.url) {
      previewAudio = editorDoc.createElement("audio");
      previewAudio.src = scene.sound.url;
      previewAudio.volume = scene.volume;
      void previewAudio.play().catch(() => undefined);
    }
    if (loopStartWasReset) { renderTimeline(); applyTimelineFrame(0); }
    else if (startAtMs > 0) applyTimelineFrame(startAtMs);
    const schedule = overlayTiming(scene.visible_ms, scene.layers.map((layer) => layer.exit));
    previewTimers.push(docWindow.setTimeout(() => {
      animatePreviewExit();
    }, Math.max(0, schedule.exitStartMs - startAtMs)));
    previewTimers.push(docWindow.setTimeout(() => {
      const loop = queryDoc<HTMLInputElement>("[data-preview-loop]")?.checked === true;
      if (loop) {
        stopPreview();
        timelinePlayheadMs = 0;
        renderTimeline();
        applyTimelineFrame(0);
        startPreview();
      } else stopPreview();
    }, Math.max(0, schedule.visibleMs - startAtMs)));
  }

  function setLayerActionIcon(button: HTMLButtonElement, name: string): void {
    const svg = editorDoc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.5"); svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true"); svg.setAttribute("focusable", "false");
    const shapes: Record<string, Array<["path" | "rect" | "circle", string]>> = {
      eye: [["path", "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"], ["circle", "cx=12 cy=12 r=2.5"]],
      eyeOff: [["path", "M3 3l18 18"], ["path", "M10.6 6.2A10.7 10.7 0 0 1 12 6c6.5 0 10 6 10 6a16 16 0 0 1-3 3.6"], ["path", "M6.2 6.9C3.5 8.4 2 12 2 12s3.5 6 10 6c1.3 0 2.4-.2 3.4-.7"]],
      lock: [["rect", "x=4 y=10 width=16 height=11 rx=2"], ["path", "M8 10V7a4 4 0 0 1 8 0v3"]],
      unlock: [["rect", "x=4 y=10 width=16 height=11 rx=2"], ["path", "M8 10V7a4 4 0 0 1 7.5-2"]],
      up: [["path", "M12 19V5"], ["path", "m6 11 6-6 6 6"]],
      down: [["path", "M12 5v14"], ["path", "m6 13 6 6 6-6"]],
      duplicate: [["rect", "x=8 y=8 width=13 height=13 rx=2"], ["path", "M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"]],
      remove: [["path", "M3 6h18"], ["path", "M8 6V4h8v2"], ["path", "m6 6 1 15h10l1-15"], ["path", "M10 10v7M14 10v7"]]
    };
    for (const [tag, value] of shapes[name] ?? []) {
      const shape = editorDoc.createElementNS("http://www.w3.org/2000/svg", tag);
      if (tag === "path") shape.setAttribute("d", value);
      else for (const attribute of value.split(" ")) {
        const [key, val] = attribute.split("="); if (key && val) shape.setAttribute(key, val);
      }
      svg.appendChild(shape);
    }
    button.appendChild(svg);
  }

  function renderLayerList(): void {
    layerList.replaceChildren();
    const actionRoot = $<HTMLDivElement>("[data-layer-actions]");
    if (actionRoot) { actionRoot.replaceChildren(); actionRoot.hidden = !selectedLayer(); }
    if (!currentDoc || currentDoc.layers.length === 0) {
      const empty = editorDoc.createElement("p");
      empty.className = "muted";
      empty.textContent = "Ebene hinzufügen, um zu beginnen.";
      layerList.appendChild(empty);
      if (actionRoot) actionRoot.hidden = true;
      return;
    }
    const ordered = orderLayersForEditor(currentDoc.layers);
    const selected = selectedLayer();
    if (selected && actionRoot) {
      const selectedIndex = ordered.findIndex((layer) => layer.id === selected.id);
      actionRoot.dataset.layerId = selected.id;
      actionRoot.setAttribute("role", "toolbar"); actionRoot.setAttribute("aria-label", `${selected.name} Aktionen`);
      const addAction = (action: string, label: string, icon: string, disabled: boolean, run: () => void): void => {
        const button = editorDoc.createElement("button"); button.type = "button";
        button.dataset.layerAction = action; button.dataset.layerActionId = selected.id;
        button.setAttribute("aria-label", label); button.title = label; button.disabled = disabled;
        setLayerActionIcon(button, icon); button.addEventListener("click", run); actionRoot.appendChild(button);
      };
      addAction("up", `${selected.name} nach oben`, "up", selectedIndex <= 0, () => moveOrder(selected.id, -1));
      addAction("down", `${selected.name} nach unten`, "down", selectedIndex < 0 || selectedIndex >= ordered.length - 1,
        () => moveOrder(selected.id, 1));
      addAction("duplicate", `${selected.name} duplizieren`, "duplicate", false, () => duplicateLayer(selected.id));
      addAction("remove", `${selected.name} löschen`, "remove", false, () => mutate(() => {
        currentDoc!.layers = currentDoc!.layers.filter((item) => item.id !== selected.id);
        hiddenLayers.delete(selected.id); lockedLayers.delete(selected.id);
        selectedLayerId = currentDoc!.layers[0]?.id ?? null;
        normalizeZ();
      }));
    }
    ordered.forEach((layer) => {
      const row = editorDoc.createElement("div");
      row.className = "layer-row";
      row.classList.toggle("is-selected", selectedLayerId === layer.id);
      row.dataset.layerId = layer.id;
      const dragHandle = editorDoc.createElement("span");
      dragHandle.className = "layer-drag-handle";
      dragHandle.dataset.layerDragHandle = layer.id;
      dragHandle.textContent = String(layer.z).padStart(2, "0");
      dragHandle.draggable = true;
      dragHandle.addEventListener("dragstart", (event) => {
        event.dataTransfer?.setData("text/plain", layer.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      });
      dragHandle.setAttribute("role", "img");
      dragHandle.setAttribute("aria-label", `${layer.name} verschieben`);
      row.appendChild(dragHandle);
      const typeIcon = editorDoc.createElement("span"); typeIcon.className = "layer-type-icon";
      typeIcon.setAttribute("aria-hidden", "true");
      const kindLabel = ({ video: "Video", image: "Bild", text: "Text", avatar: "Avatar", speaking: "Sprechanzeige", shape: "Form" })[layer.type];
      typeIcon.title = kindLabel;
      const typeMark = editorDoc.createElement("span");
      typeMark.textContent = layer.type === "text" ? "T" : layer.type === "shape" ? "◇" :
        layer.type === "avatar" ? "◉" : layer.type === "speaking" ? "≋" : layer.type === "image" ? "▧" : "▶";
      typeIcon.appendChild(typeMark);
      row.appendChild(typeIcon);
      const choose = editorDoc.createElement("button");
      choose.type = "button";
      choose.className = "layer-select";
      choose.dataset.layerAction = "select"; choose.dataset.layerActionId = layer.id;
      choose.textContent = layer.name;
      const kind = kindLabel;
      const detail = layer.type === "text" ? ` · „${layer.text}“` : layer.type === "speaking"
        ? ` · ${{ bars: "Balken", pulse: "Impuls", ring: "Ring" }[layer.style]}` : layer.type === "avatar"
        ? ` · ${{ square: "Quadrat", circle: "Kreis", rounded: "Abgerundet" }[layer.shape]}`
        : layer.type === "shape" ? ` · ${layer.fill && "gradient" in layer.fill ? "Verlauf" : "Fläche"}` : "";
      choose.dataset.kind = `${kind}${detail}`;
      choose.title = `${layer.name} · ${kind}${detail}`;
      choose.setAttribute("aria-label", `${layer.name}, ${kind}${detail}`);
      choose.setAttribute("aria-pressed", String(selectedLayerId === layer.id));
      choose.addEventListener("click", () => { selectedLayerId = layer.id; renderAll(); });
      choose.addEventListener("dblclick", (event) => {
        event.preventDefault(); event.stopPropagation();
        const input = editorDoc.createElement("input"); input.value = layer.name; input.setAttribute("aria-label", `${layer.name} umbenennen`);
        choose.replaceWith(input); input.focus(); input.select();
        let finished = false;
        const commit = (save: boolean): void => {
          if (finished) return; finished = true;
          const next = input.value.trim();
          if (save && next && next !== layer.name) mutate(() => { layer.name = next; });
          else renderLayerList();
        };
        input.addEventListener("blur", () => commit(true));
        input.addEventListener("keydown", (keyEvent) => {
          if (keyEvent.key === "Enter") { keyEvent.preventDefault(); commit(true); }
          if (keyEvent.key === "Escape") { keyEvent.preventDefault(); commit(false); }
        });
      });
      row.appendChild(choose);
      const visibility = editorDoc.createElement("button");
      visibility.type = "button";
      visibility.setAttribute("aria-label", `${layer.name} ${hiddenLayers.has(layer.id) ? "anzeigen" : "ausblenden"}`);
      visibility.title = visibility.getAttribute("aria-label") ?? "";
      visibility.setAttribute("aria-pressed", String(!hiddenLayers.has(layer.id)));
      setLayerActionIcon(visibility, hiddenLayers.has(layer.id) ? "eyeOff" : "eye");
      visibility.dataset.layerAction = "visibility"; visibility.dataset.layerActionId = layer.id;
      visibility.addEventListener("click", () => {
        if (hiddenLayers.has(layer.id)) hiddenLayers.delete(layer.id); else hiddenLayers.add(layer.id);
        renderAll(true);
      });
      const lock = editorDoc.createElement("button");
      lock.type = "button";
      lock.setAttribute("aria-label", `${layer.name} ${lockedLayers.has(layer.id) ? "entsperren" : "sperren"}`);
      lock.title = lock.getAttribute("aria-label") ?? "";
      lock.setAttribute("aria-pressed", String(lockedLayers.has(layer.id)));
      setLayerActionIcon(lock, lockedLayers.has(layer.id) ? "lock" : "unlock");
      lock.dataset.layerAction = "lock"; lock.dataset.layerActionId = layer.id;
      lock.addEventListener("click", () => {
        if (lockedLayers.has(layer.id)) lockedLayers.delete(layer.id); else lockedLayers.add(layer.id);
        renderAll(true);
      });
      for (const action of [visibility, lock]) row.appendChild(action);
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

  function elementField(labelText: string, name: string, value: string | number, type = "text", step?: string,
    unit?: string): HTMLElement {
    const label = editorDoc.createElement("label");
    label.className = "property-field";
    if (unit) { label.classList.add("has-unit"); label.dataset.unit = unit; }
    label.textContent = labelText;
    const input = editorDoc.createElement("input");
    input.type = type;
    input.dataset.property = name;
    input.value = name === "opacity" ? String(Math.round(Number(value) * 100)) : String(value);
    if (step) input.step = step;
    const bounds: Record<string, [string, string]> = {
      x: ["-50", "150"], y: ["-50", "150"], w: ["0.1", "150"], h: ["0.1", "150"],
      opacity: ["0", "100"], size_pct: ["1", "50"], weight: ["100", "900"], max_lines: ["1", "6"],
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
    const labels: Record<string, string> = {
      none: "Keine", fade: "Einblenden", slide: "Hochgleiten", scale: "Aufploppen",
      left: "Links", right: "Rechts", top: "Oben", bottom: "Unten",
      contain: "Einpassen", cover: "Ausfüllen", square: "Quadrat", circle: "Kreis", rounded: "Abgerundet",
      rect: "Rechteck", pill: "Kapsel", color: "Farbe", gradient: "Verlauf", media: "Wie Medium", fixed: "Feste Dauer",
      bars: "Balken", pulse: "Punkt · Puls", ring: "Ring"
    };
    const voiceLabels: Record<string, string> = {
      "de-DE-Neural2-B": "Deutsch · Neural2 B", "de-DE-Neural2-A": "Deutsch · Neural2 A",
      "de-DE-Neural2-C": "Deutsch · Neural2 C", "de-DE-Neural2-D": "Deutsch · Neural2 D"
    };
    for (const choice of choices) {
      const option = editorDoc.createElement("option");
      option.value = choice; option.textContent = voiceLabels[choice] ?? labels[choice] ?? choice; select.appendChild(option);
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
    const heading = $<HTMLElement>("[data-property-heading]");
    if (heading) heading.textContent = `Eigenschaften${selectedLayer() ? ` · ${selectedLayer()!.name}` : ""}`;
    const layer = selectedLayer();
    if (layer) {
      const name = editorDoc.createElement("label"); name.className = "property-field"; name.textContent = "Ebenenname";
      const nameInput = editorDoc.createElement("input"); nameInput.value = layer.name; nameInput.dataset.property = "name"; name.appendChild(nameInput); properties.appendChild(name);
      const geometry = editorDoc.createElement("div"); geometry.className = "property-value-grid";
      for (const field of ["x", "y", "w", "h"] as const) geometry.appendChild(elementField(`${field} %`, field, layer[field], "number", "0.1"));
      properties.appendChild(geometry);
      const shared = editorDoc.createElement("div"); shared.className = "property-secondary-grid";
      shared.appendChild(elementField("Reihenfolge", "z", layer.z, "number", "1"));
      shared.appendChild(elementField("Deckkraft (%)", "opacity", layer.opacity, "number", "1"));
      if (layer.type === "image" || layer.type === "video" || layer.type === "avatar") shared.appendChild(selectField("Einpassen", "fit", layer.fit, ["cover", "contain"]));
      properties.appendChild(shared);
      properties.appendChild(propertyGroup("Sichtbar im Zustand"));
      const states = editorDoc.createElement("div"); states.className = "property-check-grid";
      states.appendChild(checkboxField("Normal", "state-normal", layer.states.includes("normal")));
      states.appendChild(checkboxField("Neutral", "state-neutral", layer.states.includes("neutral")));
      properties.appendChild(states);
      properties.appendChild(propertyGroup("Animation"));
      const animationGrid = editorDoc.createElement("div"); animationGrid.className = "property-animation-grid";
      for (const [direction, animation] of [["Eingang", layer.enter], ["Ausgang", layer.exit]] as const) {
        const key = direction === "Eingang" ? "enter" : "exit";
        const group = editorDoc.createElement("div"); group.className = "property-animation-group";
        const groupHeading = editorDoc.createElement("h4"); groupHeading.textContent = direction; group.appendChild(groupHeading);
        group.appendChild(selectField("Bewegung", `${key}.type`, animation.type, ["none", "fade", "slide", "scale"]));
        group.appendChild(elementField("Verzögerung", `${key}.delay_ms`, animation.delay_ms, "number", "50", "ms"));
        group.appendChild(elementField("Dauer", `${key}.duration_ms`, animation.duration_ms, "number", "50", "ms"));
        if (animation.type === "slide") {
          const directionField = selectField("Richtung", `${key}.from`, animation.from ?? "left", ["left", "right", "top", "bottom"]);
          directionField.classList.add("property-animation-direction"); group.appendChild(directionField);
        }
        animationGrid.appendChild(group);
      }
      properties.appendChild(animationGrid);
      if (layer.type === "image" || layer.type === "video" || layer.type === "avatar") {
        properties.appendChild(propertyGroup("Medium"));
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
    const alertDetails = editorDoc.createElement("details");
    alertDetails.className = "alert-settings-details"; alertDetails.dataset.alertSettings = "true";
    alertDetails.open = alertSettingsOpen || layer === null;
    alertDetails.addEventListener("toggle", () => { alertSettingsOpen = alertDetails.open; });
    const alertSummary = editorDoc.createElement("summary"); alertSummary.textContent = "Alert-Einstellungen";
    alertDetails.appendChild(alertSummary);
    const alertSettings = editorDoc.createElement("div"); alertSettings.className = "property-secondary-grid alert-property-grid";
    alertDetails.appendChild(alertSettings); properties.appendChild(alertDetails);
    alertSettings.appendChild(elementField("Lautstärke", "volume", currentDoc.volume, "number", "0.01"));
    const soundLabel = editorDoc.createElement("label"); soundLabel.className = "property-field"; soundLabel.textContent = "Sound";
    const soundSelect = editorDoc.createElement("select"); soundSelect.dataset.property = "sound_media_id";
    const none = editorDoc.createElement("option"); none.value = ""; none.textContent = "Kein Sound"; soundSelect.appendChild(none);
    media.filter((item) => item.kind === "audio").forEach((item) => { const option = editorDoc.createElement("option"); option.value = String(item.id); option.textContent = item.name; soundSelect.appendChild(option); });
    soundSelect.value = currentDoc.sound_media_id === null ? "" : String(currentDoc.sound_media_id); soundLabel.appendChild(soundSelect); alertSettings.appendChild(soundLabel);
    alertSettings.appendChild(selectField("Dauer", "duration.mode", currentDoc.duration.mode, ["media", "fixed"]));
    alertSettings.appendChild(elementField("Mindestdauer ms", "duration.min_ms", currentDoc.duration.min_ms, "number", "50"));
    alertSettings.appendChild(elementField("Höchstdauer ms", "duration.max_ms", currentDoc.duration.max_ms, "number", "50"));
    alertSettings.appendChild(checkboxField("KI-Text", "ai.enabled", currentDoc.ai.enabled));
    if (currentDoc.ai.enabled) {
      const promptLabel = editorDoc.createElement("label"); promptLabel.className = "property-field"; promptLabel.textContent = "KI-Prompt";
      const prompt = editorDoc.createElement("textarea"); prompt.value = currentDoc.ai.prompt; prompt.dataset.property = "ai.prompt"; promptLabel.appendChild(prompt); alertSettings.appendChild(promptLabel);
    }
    alertSettings.appendChild(checkboxField("Text vorlesen (Google)", "tts.enabled", currentDoc.tts.enabled));
    if (currentDoc.tts.enabled) {
      alertSettings.appendChild(selectField("Stimme", "tts.voice", currentDoc.tts.voice,
        [...voiceOptions]));
      alertSettings.appendChild(checkboxField("Zuschauertext vorlesen", "tts.read_user_text", currentDoc.tts.read_user_text));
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
    if (input.tagName === "INPUT" && input.type === "number") {
      const value = input.value === "" ? Number.NaN : Number(input.value);
      return input.dataset.property === "opacity" ? value / 100 : value;
    }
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
    const visibleMs = makePreviewScene().visible_ms;
    const scaleMs = Math.max(1, visibleMs) * 100 / timelineZoom;
    timelinePlayheadMs = Math.min(timelinePlayheadMs, visibleMs);
    const labels = editorDoc.createElement("div"); labels.className = "timeline-label-column";
    const tracks = editorDoc.createElement("div"); tracks.className = "timeline-track-column";
    const markers = editorDoc.createElement("div"); markers.className = "timeline-markers";
    const playhead = editorDoc.createElement("button"); playhead.type = "button";
    playhead.className = "timeline-marker timeline-playhead"; playhead.dataset.timelinePlayhead = "true";
    playhead.style.left = `${String(Math.min(100, timelinePlayheadMs / scaleMs * 100))}%`;
    playhead.setAttribute("role", "slider"); playhead.tabIndex = 0;
    playhead.setAttribute("aria-label", `Abspielkopf ${String(timelinePlayheadMs)} Millisekunden`);
    playhead.setAttribute("aria-valuemin", "0"); playhead.setAttribute("aria-valuemax", String(visibleMs));
    playhead.setAttribute("aria-valuenow", String(timelinePlayheadMs));
    markers.appendChild(playhead);
    tracks.appendChild(markers);
    const exitStartMs = timing(visibleMs, currentDoc.layers.map((layer) => layer.exit)).exitStartMs;
    const soundDuration = currentDoc.sound_media_id === null ? 0 :
      media.find((item) => item.id === currentDoc!.sound_media_id)?.duration_ms ?? 0;
    const ttsAt = currentDoc.tts.enabled ? (soundDuration > 0 ? Math.min(4_000, soundDuration) : 1_200) : null;
    if (ttsAt !== null) {
      const label = editorDoc.createElement("span"); label.className = "timeline-row-label";
      label.textContent = "Sprachausgabe"; label.title = "Sprachausgabe"; labels.appendChild(label);
      const track = editorDoc.createElement("div"); track.className = "timeline-track"; track.dataset.timelineTrack = "tts";
      const speech = editorDoc.createElement("i"); speech.className = "timeline-tts";
      speech.style.left = `${String(Math.min(100, ttsAt / scaleMs * 100))}%`;
      speech.style.width = `${String(Math.max(0, 100 - ttsAt / scaleMs * 100))}%`;
      speech.setAttribute("aria-label", `Sprachausgabe ab ${String(ttsAt)} Millisekunden`);
      track.appendChild(speech); tracks.appendChild(track);
    }
    for (const layer of currentDoc.layers) {
      const label = editorDoc.createElement("span"); label.className = "timeline-row-label";
      label.textContent = layer.name; label.title = layer.name; label.dataset.layerId = layer.id;
      label.classList.toggle("is-selected", selectedLayerId === layer.id); labels.appendChild(label);
      const track = editorDoc.createElement("div"); track.className = "timeline-track"; track.dataset.timelineTrack = layer.id;
      track.classList.toggle("is-selected", selectedLayerId === layer.id);
      for (const key of ["enter", "exit"] as const) {
        const animation = layer[key];
        if (animation.type === "none" || animation.duration_ms === 0) continue;
        const bar = editorDoc.createElement("button"); bar.type = "button"; bar.className = `timeline-bar timeline-${key}`;
        bar.dataset.timelineLayer = layer.id; bar.dataset.timelineField = key; bar.dataset.timelineMode = "delay";
        bar.setAttribute("aria-label", `${layer.name} ${key === "enter" ? "Eingang" : "Ausgang"} verschieben`);
        const startMs = key === "exit" ? exitStartMs + animation.delay_ms : animation.delay_ms;
        bar.style.left = `${String(Math.min(100, startMs / scaleMs * 100))}%`;
        bar.style.width = `${String(Math.max(0, Math.min(100, animation.duration_ms / scaleMs * 100)))}%`;
        const grip = editorDoc.createElement("i"); grip.className = "timeline-end-handle"; grip.dataset.timelineMode = "duration"; grip.dataset.timelineField = key; grip.dataset.timelineLayer = layer.id; grip.setAttribute("aria-hidden", "true");
        bar.appendChild(grip); track.appendChild(bar);
      }
      if (!track.children.length) {
        const visible = editorDoc.createElement("i"); visible.className = "timeline-visible";
        visible.setAttribute("aria-hidden", "true"); track.appendChild(visible);
      }
      tracks.appendChild(track);
    }
    timeline.appendChild(labels); timeline.appendChild(tracks);
    const readout = queryDoc<HTMLElement>("[data-timeline-readout]");
    if (readout) {
      const seconds = (value: number): string => (value / 1_000).toFixed(1).replace(".", ",");
      readout.textContent = `${(timelinePlayheadMs / 1_000).toFixed(2).replace(".", ",")} s · sichtbar ${seconds(visibleMs)} s${ttsAt === null ? "" : ` · TTS ab ${seconds(ttsAt)} s`}`;
    }
  }

  function tileScene(alert: AlertRow): ResolvedScene {
    const mediaUrls = new Map(media.filter((item) => item.kind === "image" || item.kind === "video")
      .map((item) => [item.id, { url: item.url, kind: item.kind as "image" | "video" }]));
    const mediaDurations = new Map(media.filter((item) => item.duration_ms !== null)
      .map((item) => [item.id, item.duration_ms!]));
    const hasWaveCount = alert.doc.layers.some((layer) => layer.type === "text" && layer.text.includes("{count}"));
    const type = alert.name.toLocaleLowerCase("de-DE").includes("follow-welle") || hasWaveCount
      ? "alertwerk.follow_wave" : "channel.raid";
    const sample = samplePreviewContext(type);
    return resolve(alert.doc, "normal", sample.event,
      { ...sample.options, mediaUrls, mediaDurations, availableMediaIds: new Set(media.map((item) => item.id)) });
  }

  function renderTilePreview(preview: HTMLElement, alert: AlertRow): void {
    const width = preview.clientWidth;
    const height = preview.clientHeight;
    if (!width || !height) return;
    const canvasEl = preview.querySelector<HTMLElement>(".alert-preview-canvas");
    if (!canvasEl) return;
    const fit = fitCanvasPreview(canvasSize.w, canvasSize.h, width, height);
    canvasEl.style.width = `${String(canvasSize.w)}px`;
    canvasEl.style.height = `${String(canvasSize.h)}px`;
    canvasEl.style.left = `${String(fit.left)}px`;
    canvasEl.style.top = `${String(fit.top)}px`;
    canvasEl.style.transform = `scale(${String(fit.scale)})`;
    render(canvasEl, tileScene(alert), { canvasHeight: canvasSize.h, muted: true, autoplay: false, videoPreload: "metadata",
      ttsActive: alert.doc.tts.enabled });
    for (const video of canvasEl.querySelectorAll<HTMLVideoElement>("video")) {
      if (video.dataset.previewFrameRequested === "true") continue;
      video.dataset.previewFrameRequested = "true";
      const seekPreviewFrame = (): void => {
        if (!Number.isFinite(video.duration) || video.duration <= 0) return;
        try { video.currentTime = Math.min(0.05, video.duration / 2); } catch { /* Seeking is optional in test and media environments. */ }
      };
      if (video.readyState >= video.HAVE_METADATA) seekPreviewFrame();
      else video.addEventListener("loadedmetadata", seekPreviewFrame, { once: true });
    }
  }

  function renderVisibleTilePreviews(invalidateOffscreen = false): void {
    for (const tile of alertsList!.querySelectorAll<HTMLElement>(".alert-tile")) {
      const preview = tile.querySelector<HTMLElement>(".alert-preview");
      const alert = alerts.find((item) => item.id === Number(tile.dataset.alertId));
      if (!preview || !alert) continue;
      if (!tilePreviewObserver) { renderTilePreview(preview, alert); continue; }
      const bounds = preview.getBoundingClientRect();
      const viewportHeight = docWindow.innerHeight || editorDoc.documentElement.clientHeight;
      const viewportWidth = docWindow.innerWidth || editorDoc.documentElement.clientWidth;
      if (bounds.width > 0 && bounds.height > 0 && bounds.bottom > 0 && bounds.right > 0 &&
          bounds.top < viewportHeight && bounds.left < viewportWidth) {
        delete preview.dataset.previewDeferred;
        tilePreviewObserver.unobserve(preview);
        renderTilePreview(preview, alert);
      } else if (invalidateOffscreen) {
        const canvasEl = preview.querySelector<HTMLElement>(".alert-preview-canvas");
        if (canvasEl) {
          canvasEl.replaceChildren();
          for (const property of ["width", "height", "left", "top", "transform"]) canvasEl.style.removeProperty(property);
        }
        preview.dataset.previewDeferred = "true";
        tilePreviewObserver.unobserve(preview);
        tilePreviewObserver.observe(preview);
      }
    }
  }

  function renderSidebarPreview(alert?: AlertRow): void {
    const preview = queryDoc<HTMLElement>("[data-sidebar-preview]");
    const canvasEl = queryDoc<HTMLElement>("[data-sidebar-preview-canvas]");
    const selectedAlert = alert ?? alerts.find((item) => item.id === sidebarAlertId) ??
      alerts.find((item) => item.name.toLocaleLowerCase("de-DE") === "raid") ?? alerts[0];
    if (!preview || !canvasEl || !selectedAlert || !preview.clientWidth || !preview.clientHeight) return;
    const fit = fitCanvasPreview(canvasSize.w, canvasSize.h, preview.clientWidth, preview.clientHeight);
    canvasEl.style.width = `${String(canvasSize.w)}px`;
    canvasEl.style.height = `${String(canvasSize.h)}px`;
    canvasEl.style.left = `${String(fit.left)}px`;
    canvasEl.style.top = `${String(fit.top)}px`;
    canvasEl.style.transform = `scale(${String(fit.scale)})`;
    render(canvasEl, tileScene(selectedAlert), { canvasHeight: canvasSize.h, muted: true, autoplay: false, ttsActive: selectedAlert.doc.tts.enabled });
    const caption = queryDoc<HTMLElement>("[data-sidebar-caption]");
    if (caption) caption.textContent = `${selectedAlert.name} · Vorschau mit Beispielwerten`;
  }

  function openEditor(): void {
    if (!editorWorkspace) return;
    if (boxSettings && boxSettingsSlot && boxSettings.parentElement !== boxSettingsSlot) boxSettingsSlot.appendChild(boxSettings);
    if (alertOverview) alertOverview.hidden = true;
    editorWorkspace.hidden = false;
    editorDoc.body.dataset.editorOpen = "true";
    properties.scrollTop = 0;
    renderAll();
    const bounds = properties.getBoundingClientRect();
    const partialControl = [...properties.querySelectorAll<HTMLElement>("input,select,textarea")]
      .find((element) => {
        const rect = element.getBoundingClientRect();
        return rect.height > 0 && rect.top < bounds.bottom && rect.bottom > bounds.bottom;
      });
    if (partialControl) properties.scrollTop += partialControl.getBoundingClientRect().bottom - bounds.bottom;
    docWindow.requestAnimationFrame(() => renderCanvas());
  }

  function closeEditor(): boolean {
    if (isDirty() && !docWindow.confirm("Ungespeicherte Änderungen verwerfen und zur Alert-Übersicht zurückkehren?")) return false;
    if (isDirty()) discard();
    stopPreview();
    if (boxSettings && boxSettingsHome && boxSettings.parentElement !== boxSettingsHome) boxSettingsHome.appendChild(boxSettings);
    if (editorWorkspace) editorWorkspace.hidden = true;
    if (alertOverview) alertOverview.hidden = false;
    delete editorDoc.body.dataset.editorOpen;
    renderAlertList();
    return true;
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
    layerList.querySelector<HTMLElement>(".layer-row.is-selected")?.scrollIntoView?.({ block: "nearest" });
    if (property) {
      const replacement = [...properties.querySelectorAll<HTMLElement>("[data-property]")]
        .find((field) => field.dataset.property === property);
      replacement?.focus({ preventScroll: true });
      if (selection && (replacement instanceof editorDoc.defaultView!.HTMLInputElement ||
          replacement instanceof editorDoc.defaultView!.HTMLTextAreaElement)) {
        try { replacement.setSelectionRange(selection.start, selection.end); } catch { /* Number inputs have no selection range. */ }
      }
    } else if (layerAction && layerActionId) {
      const replacement = [...root.querySelectorAll<HTMLElement>("[data-layer-action]")]
        .find((field) => field.dataset.layerAction === layerAction && field.dataset.layerActionId === layerActionId);
      replacement?.focus({ preventScroll: true });
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>("[data-add-layer='image'],[data-add-layer='video']")) {
      button.disabled = !media.some((item) => item.kind === button.dataset.addLayer);
      button.title = button.disabled ? "Zuerst ein passendes Medium hochladen." : "";
    }
    const warning = $<HTMLElement>("[data-composition-warning-inline]");
    if (warning) warning.textContent = currentDoc?.layers.some((layer) => layer.type === "text" && layer.role === "main")
      ? "Keine Fehler in der Komposition." : "Ohne Haupttext entfallen KI und TTS.";
  }

  function renderAlertList(): void {
    const scrollTop = alertsList!.scrollTop;
    previewResizeObserver?.disconnect();
    tilePreviewObserver?.disconnect();
    alertsList!.replaceChildren();
    for (const alert of alerts) {
      const tile = editorDoc.createElement("article"); tile.className = "alert-tile"; tile.dataset.alertId = String(alert.id);
      tile.setAttribute("role", "listitem");
      const open = editorDoc.createElement("button"); open.type = "button"; open.className = "alert-tile-open";
      open.dataset.alertOpen = String(alert.id); open.setAttribute("aria-label", `${alert.name} öffnen`);
      open.title = `${alert.name} öffnen`;
      open.addEventListener("click", () => { selectAlert(alert); openEditor(); });
      const preview = editorDoc.createElement("div"); preview.className = "alert-preview";
      preview.setAttribute("aria-label", `Vorschau: ${alert.name}`);
      const previewCanvas = editorDoc.createElement("div"); previewCanvas.className = "alert-preview-canvas";
      preview.appendChild(previewCanvas); open.appendChild(preview);
      const name = editorDoc.createElement("h2"); name.className = "alert-tile-name"; name.textContent = alert.name;
      tile.appendChild(open);
      const heading = editorDoc.createElement("div"); heading.className = "alert-tile-heading";
      heading.appendChild(name); tile.appendChild(heading);
      const body = editorDoc.createElement("div"); body.className = "alert-tile-body";
      const usage = editorDoc.createElement("p"); usage.className = "alert-used-by";
      const names = alert.used_by?.map((entry) => entry.name) ?? [];
      usage.textContent = names.length ? `Verwendet von: ${names.join(", ")}` : "Noch in keiner Regel verwendet";
      const actions = editorDoc.createElement("div"); actions.className = "alert-tile-actions";
      const duplicate = editorDoc.createElement("button"); duplicate.type = "button";
      duplicate.dataset.alertDuplicate = String(alert.id);
      duplicate.disabled = alertMutationsInFlight.has(alert.id);
      duplicate.setAttribute("aria-label", `${alert.name} duplizieren`); duplicate.title = `${alert.name} duplizieren`;
      setLayerActionIcon(duplicate, "duplicate");
      duplicate.addEventListener("click", () => { void duplicateAlert(alert); });
      const remove = editorDoc.createElement("button"); remove.type = "button"; remove.className = "danger";
      remove.dataset.alertDelete = String(alert.id);
      remove.disabled = alertMutationsInFlight.has(alert.id);
      remove.setAttribute("aria-label", `${alert.name} löschen`); remove.title = `${alert.name} löschen`;
      setLayerActionIcon(remove, "remove");
      actions.appendChild(duplicate); actions.appendChild(remove);
      heading.appendChild(actions);
      body.appendChild(usage); tile.appendChild(body);
      alertsList!.appendChild(tile);
      if (tilePreviewObserver) {
        const bounds = preview.getBoundingClientRect();
        const viewportHeight = docWindow.innerHeight || editorDoc.documentElement.clientHeight;
        const viewportWidth = docWindow.innerWidth || editorDoc.documentElement.clientWidth;
        const visible = bounds.width > 0 && bounds.height > 0 && bounds.bottom > 0 && bounds.right > 0 &&
          bounds.top < viewportHeight && bounds.left < viewportWidth;
        if (visible) renderTilePreview(preview, alert);
        else {
          preview.dataset.previewDeferred = "true";
          tilePreviewObserver.observe(preview);
        }
      } else renderTilePreview(preview, alert);
      previewResizeObserver?.observe(preview);
    }
    if (alerts.length === 0) {
      const empty = editorDoc.createElement("p"); empty.textContent = "Noch keine Alerts. Lege einen Alert an."; empty.className = "muted"; alertsList!.appendChild(empty);
    }
    alertsList!.scrollTop = Math.min(scrollTop, Math.max(0, alertsList!.scrollHeight - alertsList!.clientHeight));
  }

  async function duplicateAlert(alert: AlertRow): Promise<void> {
    if (alertMutationsInFlight.has(alert.id)) return;
    alertMutationsInFlight.add(alert.id);
    const duplicateButton = alertsList!.querySelector<HTMLButtonElement>(`[data-alert-duplicate="${String(alert.id)}"]`);
    if (duplicateButton) duplicateButton.disabled = true;
    const name = uniqueAlertCopyName(alert.name, alerts.map((item) => item.name));
    try {
      const copyAlert = await request("/alerts", "POST", { name, doc: alert.doc, expected_revision: 0 }) as AlertRow;
      alerts.push(copyAlert); renderAlertList();
      showToast("Alert dupliziert.");
      editorDoc.dispatchEvent(new docWindow.CustomEvent("alertwerk:alerts-changed"));
    } catch (error) { showToast((error as Error & { code?: string }).code === "alert_name_exists" ? "Ein Alert mit diesem Namen existiert bereits." : "Alert konnte nicht dupliziert werden.", "error"); }
    finally {
      alertMutationsInFlight.delete(alert.id);
      const currentDuplicate = alertsList!.querySelector<HTMLButtonElement>(`[data-alert-duplicate="${String(alert.id)}"]`);
      const currentDelete = alertsList!.querySelector<HTMLButtonElement>(`[data-alert-delete="${String(alert.id)}"]`);
      if (currentDuplicate) currentDuplicate.disabled = false;
      if (currentDelete) currentDelete.disabled = false;
    }
  }

  async function deleteAlertFromOverview(alert: AlertRow): Promise<void> {
    if (alertMutationsInFlight.has(alert.id)) return;
    if (!docWindow.confirm(`Alert „${alert.name}“ löschen?`)) return;
    alertMutationsInFlight.add(alert.id);
    const deleteButton = alertsList!.querySelector<HTMLButtonElement>(`[data-alert-delete="${String(alert.id)}"]`);
    const duplicateButton = alertsList!.querySelector<HTMLButtonElement>(`[data-alert-duplicate="${String(alert.id)}"]`);
    if (deleteButton) deleteButton.disabled = true;
    if (duplicateButton) duplicateButton.disabled = true;
    try {
      await request(`/alerts/${String(alert.id)}`, "DELETE", { expected_revision: alert.revision, expected_record_id: alert.record_id });
      alerts = alerts.filter((item) => item.id !== alert.id); renderAlertList();
      editorDoc.dispatchEvent(new docWindow.CustomEvent("alertwerk:alerts-changed"));
      showToast("Alert gelöscht.");
    } catch (error) {
      const issue = error as Error & { data?: any };
      if (issue.data?.error === "in_use") {
        const names = issue.data.used_by?.map((entry: { name: string }) => entry.name).join(", ") ?? "";
        showToast(names ? `Dieser Alert wird noch verwendet: ${names}` : "Dieser Alert wird noch verwendet.", "error");
      } else showToast("Alert konnte nicht gelöscht werden.", "error");
    }
    finally {
      alertMutationsInFlight.delete(alert.id);
      const currentDelete = alertsList!.querySelector<HTMLButtonElement>(`[data-alert-delete="${String(alert.id)}"]`);
      const currentDuplicate = alertsList!.querySelector<HTMLButtonElement>(`[data-alert-duplicate="${String(alert.id)}"]`);
      if (currentDelete) currentDelete.disabled = false;
      if (currentDuplicate) currentDuplicate.disabled = false;
    }
  }

  function applyAlertUsage(rules: any[]): void {
    const idsByAlert = new Map<number, Map<string, string>>();
    const visit = (actions: unknown, ruleName: string): void => {
      if (!Array.isArray(actions)) return;
      for (const action of actions) {
        if (!action || typeof action !== "object") continue;
        const item = action as { type?: string; alert_id?: number; fallback_alert_id?: number };
        const id = item.type === "alert" ? item.alert_id : item.type === "topfi" ? item.fallback_alert_id : undefined;
        if (!Number.isSafeInteger(id)) continue;
        const names = idsByAlert.get(id!) ?? new Map<string, string>();
        names.set(ruleName, ruleName); idsByAlert.set(id!, names);
      }
    };
    for (const rule of rules) {
      if (!rule || typeof rule.name !== "string") continue;
      visit(rule.always_actions, rule.name);
      for (const choice of Array.isArray(rule.choices) ? rule.choices : []) visit(choice?.actions, rule.name);
    }
    for (const alert of alerts) alert.used_by = [...(idsByAlert.get(alert.id)?.values() ?? [])].map((name) => ({ name }));
  }

  function renderAlertUsage(): void {
    for (const tile of alertsList!.querySelectorAll<HTMLElement>(".alert-tile")) {
      const alert = alerts.find((item) => item.id === Number(tile.dataset.alertId));
      const usage = tile.querySelector<HTMLElement>(".alert-used-by");
      if (!alert || !usage) continue;
      const names = alert.used_by?.map((entry) => entry.name) ?? [];
      usage.textContent = names.length ? `Verwendet von: ${names.join(", ")}` : "Noch in keiner Regel verwendet";
    }
  }

  async function refreshAlertUsage(): Promise<void> {
    const generation = ++alertUsageGeneration;
    try {
      const data = await request("/rules");
      if (generation !== alertUsageGeneration) return;
      const currentRules = data.rules ?? [];
      latestRuleSnapshot = currentRules;
      applyAlertUsage(currentRules);
      renderAlertUsage();
    } catch { /* Usage is supplementary; keep the last confirmed references visible. */ }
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
    alertSettingsOpen = false;
    selectedLayerId = currentDoc.layers.find((layer) => layer.id === "panel")?.id ??
      orderLayersForEditor(currentDoc.layers)[0]?.id ?? null;
    const name = $<HTMLInputElement>("[data-alert-name]"); if (name) name.value = alert.name;
    history = new History(editorState(), 50);
    if (conflict) { conflict.hidden = true; conflict.textContent = ""; }
    saveBaseline(); renderAlertList(); renderAll();
  }

  function startNewAlert(force = false): void {
    if (!force && currentDoc !== null && isDirty() &&
        !docWindow.confirm("Im Alert-Editor gibt es ungespeicherte Änderungen. Neuen Alert anlegen?")) return;
    flushTextHistory();
    editorGeneration += 1;
    selectedId = null; selectedRecordId = ""; revision = 0; currentDoc = newDocument();
    alertSettingsOpen = true;
    hiddenLayers = new Set(); lockedLayers = new Set(); selectedLayerId = null;
    const name = $<HTMLInputElement>("[data-alert-name]"); if (name) name.value = "Neuer Alert";
    history = new History(editorState(), 50);
    status("Neuer Alert. Füge eine Ebene hinzu und speichere über die feste Leiste.");
    saveBaseline(); renderAlertList(); renderAll();
  }

  function showConflict(): void {
    if (!conflict) return;
    conflict.hidden = false;
    conflict.replaceChildren();
    const text = editorDoc.createElement("span");
        text.textContent = "Dieser Alert wurde zwischenzeitlich geändert. Lade die aktuelle Version neu.";
    const reload = editorDoc.createElement("button"); reload.type = "button"; reload.textContent = "Neu laden und vergleichen";
    reload.addEventListener("click", () => { void reloadSelected(reload); });
    conflict.appendChild(text);
    conflict.appendChild(reload);
  }

  function showConfigConflict(): void {
    const target = boxConflictOverview;
    if (!target) return;
    const sharedSettings = target.closest("details");
    if (sharedSettings) sharedSettings.open = true;
    target.hidden = false;
    target.replaceChildren();
    const text = editorDoc.createElement("span");
    text.textContent = "Die Alert-Box-Einstellungen wurden zwischenzeitlich geändert. Lade die aktuelle Version neu.";
    const reload = editorDoc.createElement("button"); reload.type = "button"; reload.textContent = "Neu laden und vergleichen";
    reload.addEventListener("click", () => { void reloadConfig(reload); });
    target.appendChild(text);
    target.appendChild(reload);
  }

  async function reloadConfig(button?: HTMLButtonElement): Promise<void> {
    if (configReloadInFlight) return;
    configReloadInFlight = true;
    if (button) button.disabled = true;
    const requestedCanvas = JSON.stringify({ size: canvasSize,
      preset: queryDoc<HTMLSelectElement>("[data-box-preset]")?.value ?? savedCanvasPreset });
    try {
      const loaded = await request("/config") as any;
      const box = loaded.config?.alert_box;
      if (!box || !Number.isSafeInteger(box.w) || !Number.isSafeInteger(box.h)) throw new Error("Ungültige Alert-Box-Einstellungen.");
      const currentCanvas = JSON.stringify({ size: canvasSize,
        preset: queryDoc<HTMLSelectElement>("[data-box-preset]")?.value ?? savedCanvasPreset });
      if (currentCanvas !== requestedCanvas) return;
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
      if (boxConflictOverview) { boxConflictOverview.hidden = true; boxConflictOverview.textContent = ""; }
      renderCanvas(); renderVisibleTilePreviews(); markDirty(); showToast("Aktuelle Alert-Box-Einstellungen geladen.");
    } catch (error) { status((error as Error).message, "error"); }
    finally { configReloadInFlight = false; if (button) button.disabled = false; }
  }

  async function reloadSelected(button?: HTMLButtonElement): Promise<void> {
    if (selectedId === null) { startNewAlert(true); return; }
    const requestedId = selectedId;
    if (alertReloadsInFlight.has(requestedId)) return;
    alertReloadsInFlight.add(requestedId);
    if (button) button.disabled = true;
    const requestedGeneration = editorGeneration;
    const requestedState = JSON.stringify(editorState());
    try {
      const latest = await request(`/alerts/${String(requestedId)}`) as AlertRow;
      const index = alerts.findIndex((alert) => alert.id === latest.id);
      if (index >= 0) alerts[index] = latest;
      renderAlertList();
      if (selectedId === requestedId && editorGeneration === requestedGeneration &&
          JSON.stringify(editorState()) === requestedState) selectAlert(latest, true);
      showToast("Aktuelle Version geladen.");
    } catch (error) { status((error as Error).message, "error"); }
    finally { alertReloadsInFlight.delete(requestedId); if (button) button.disabled = false; }
  }

  async function save(): Promise<void> {
    if (!currentDoc || !isDirty()) return;
    flushTextHistory();
    const submittedGeneration = editorGeneration;
    if (savesInFlight.has(submittedGeneration)) return;
    const saveAlert = isAlertDirty();
    const saveBox = isBoxDirty();
    const submittedId = selectedId;
    const submittedRecordId = selectedRecordId;
    const submittedRevision = revision;
    const submittedDoc = copy(currentDoc);
    const submittedName = currentName();
    const submittedSnapshot = JSON.stringify({ doc: submittedDoc, name: submittedName });
    const submittedCanvas = { ...canvasSize };
    const submittedPreset = queryDoc<HTMLSelectElement>("[data-box-preset]")?.value ?? "custom";
    let configAttempted = false;
    if (saveAlert && !validateDraft(submittedDoc, submittedName)) return;
    savesInFlight.add(submittedGeneration);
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
      status(""); showToast(finalMessage);
    } catch (error) {
      const issue = error as Error & { status?: number; data?: any };
      if (issue.status === 409 && issue.data?.error === "revision_conflict") {
        if (configAttempted) showConfigConflict();
        else if (saveBox && !saveAlert) showConfigConflict();
        else showConflict();
      } else if (issue.status === 409 && issue.data?.error === "record_identity_conflict") {
        showConflict();
      } else if (issue.data?.error === "validation_failed") {
        const field = issue.data?.fields?.[0] as { field?: string; code?: string } | undefined;
        if (field?.field) {
          for (const element of editorDoc.querySelectorAll<HTMLElement>("[data-layer-id].is-invalid")) element.classList.remove("is-invalid");
          const layerIndex = compositionLayerIndexFromErrorPath(field.field);
          const layer = layerIndex === null ? null : submittedDoc.layers[layerIndex];
          if (layer) {
            invalidLayerIds.add(layer.id);
            for (const element of editorDoc.querySelectorAll<HTMLElement>("[data-canvas] [data-layer-id]")) {
              if (element.dataset.layerId === layer.id) element.classList.add("is-invalid");
            }
            status(`Bitte prüfe die markierte Ebene „${layer.name}“: ${field.field}${field.code ? ` (${field.code})` : ""}.`, "error");
          } else {
            status(`Alert bitte prüfen: ${field.field}${field.code ? ` (${field.code})` : ""}.`, "error");
          }
        } else status("Alert bitte prüfen: Die gespeicherten Werte entsprechen nicht den Editor-Regeln.", "error");
      } else status(issue.message, "error");
    } finally { savesInFlight.delete(submittedGeneration); markDirty(); }
  }

  function validateDraft(doc: AlertDocument, name: string): boolean {
    if (!name.trim()) { status("Bitte einen Namen eingeben.", "error"); return false; }
    if (name.length > 80) { status("Der Alert-Name darf höchstens 80 Zeichen lang sein.", "error"); return false; }
    if (canvasSize.w < 200 || canvasSize.w > 4096 || canvasSize.h < 200 || canvasSize.h > 4096) {
      status("Breite und Höhe der Alert-Box müssen zwischen 200 und 4096 Pixeln liegen.", "error"); return false;
    }
    invalidLayerIds.clear();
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
    const handle = target.closest<HTMLElement>("[data-resize]")?.dataset.resize;
    const visibleGeometry = previewRendered?.layers.find((item) => item.geometry.id === layerId)?.geometry ?? layer;
    selectedLayerId = layerId;
    renderAll();
    if (lockedLayers.has(layerId)) return;
    pointer = { id: event.pointerId, layerId, action: handle ? "resize" : "move", handle: handle ?? "",
      startX: event.clientX, startY: event.clientY,
      original: { x: visibleGeometry.x, y: visibleGeometry.y, w: visibleGeometry.w, h: visibleGeometry.h },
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
      const layer = currentDoc!.layers.find((candidate) => candidate.id === pointer!.layerId);
      const aspectRatio = layer?.type === "avatar" || (layer?.type === "shape" && layer.shape === "circle")
        ? canvasSize.h / canvasSize.w : undefined;
      const keepAspect = event.shiftKey || aspectRatio !== undefined;
      const proposed = pointer.action === "move"
        ? { ...pointer.original, x: pointer.original.x + dx, y: pointer.original.y + dy }
        : resize(pointer.original, pointer.handle, dx, dy, keepAspect, aspectRatio);
      const layerPositions = currentDoc!.layers.map((candidate) => {
        const geometry = previewRendered?.layers.find((item) => item.geometry.id === candidate.id)?.geometry ?? candidate;
        return { id: candidate.id, x: geometry.x, y: geometry.y, w: geometry.w, h: geometry.h };
      });
      const result = pointer.action === "resize"
        ? snapResizeGeometry(layerPositions, pointer.layerId, pointer.original,
          pointer.handle, proposed, keepAspect, event.altKey, 1, aspectRatio)
        : snap(layerPositions as PositionedLayer[], pointer.layerId, proposed, event.altKey);
      lastGuides = result.guides;
      const applied = pointer.action === "move" && layer
        ? { ...result.geometry,
          x: result.geometry.x - (layer.w - result.geometry.w) / 2,
          y: result.geometry.y - (layer.h - result.geometry.h) / 2,
          w: layer.w, h: layer.h } : result.geometry;
      setGeometry(pointer.layerId, applied,
        pointer.action === "move" && layer ? result.geometry : undefined);
      drawGuides(lastGuides);
      return;
    }
    if (timelinePointer?.id === event.pointerId) {
      const scaleMs = Math.max(1, makePreviewScene().visible_ms) * 100 / timelineZoom;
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
    const presetSelect = queryDoc<HTMLSelectElement>("[data-box-preset]"); if (presetSelect) presetSelect.value = preset;
    const out = queryDoc<HTMLElement>("[data-obs-size]");
    if (out) out.textContent = `${String(width)} × ${String(height)} px`;
    const custom = queryDoc<HTMLElement>("[data-custom-size]");
    if (custom) custom.hidden = preset !== "custom";
    renderCanvas();
    renderVisibleTilePreviews(true);
    markDirty();
  }

  function installHandlers(): void {
    renderPresetChoices();
    if (typeof IntersectionObserver !== "undefined") {
      tilePreviewObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const preview = entry.target as HTMLElement;
          delete preview.dataset.previewDeferred;
          const id = Number(preview.closest<HTMLElement>(".alert-tile")?.dataset.alertId);
          const alert = alerts.find((item) => item.id === id);
          if (alert) renderTilePreview(preview, alert);
          tilePreviewObserver?.unobserve(preview);
        }
      });
    }
    alertsList?.setAttribute("role", "list");
    alertsList?.setAttribute("aria-label", "Alerts");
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
      if (button) { button.closest("details")?.removeAttribute("open"); addLayer(button.dataset.addLayer as CompositionLayer["type"]); return; }
      const insert = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-preset-insert]");
      if (insert) { insert.closest("details")?.removeAttribute("open"); insertPreset(queryDoc<HTMLSelectElement>("[data-editor-preset]")?.value ?? ""); return; }
      const importButton = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-starter-import]");
      if (importButton) { importButton.closest("details")?.removeAttribute("open"); importStarter(queryDoc<HTMLSelectElement>("[data-starter-composition]")?.value ?? ""); return; }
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
      if (create) { startNewAlert(); openEditor(); return; }
      const back = (event.target as HTMLElement).closest("[data-alert-back]");
      if (back) { closeEditor(); return; }
      const remove = (event.target as HTMLElement).closest("[data-alert-delete]");
      if (remove) {
        const tile = remove.closest<HTMLElement>(".alert-tile");
        const alertId = Number((remove as HTMLElement).dataset.alertDelete);
        const alert = tile ? alerts.find((item) => item.id === alertId) : null;
        if (alert) void deleteAlertFromOverview(alert); else if (!tile) void deleteSelected();
        return;
      }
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
    queryDoc<HTMLSelectElement>("[data-canvas-zoom]")?.addEventListener("change", (event) => {
      canvasStage.dataset.zoom = (event.target as HTMLSelectElement).value;
    });
    root.addEventListener("keydown", onKeyDown);
    $<HTMLSelectElement>("[data-preview-type]")?.addEventListener("change", (event) => {
      previewType = (event.target as HTMLSelectElement).value;
      renderAll();
    });
    for (const stateButton of root.querySelectorAll<HTMLButtonElement>("[data-preview-state]")) {
      stateButton.addEventListener("click", () => {
        previewState = stateButton.dataset.previewState as RenderState;
        for (const button of root.querySelectorAll<HTMLButtonElement>("[data-preview-state]")) {
          button.setAttribute("aria-pressed", String(button === stateButton));
        }
        renderAll();
      });
    }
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
      const option = editorDoc.createElement("option"); option.value = type; option.textContent = cfg.eventLabels?.[type] ?? "Ereignis"; previewTypeSelect.appendChild(option);
    }
    const boxPreset = queryDoc<HTMLSelectElement>("[data-box-preset]");
    if (boxPreset && cfg.alertBox?.preset) boxPreset.value = cfg.alertBox.preset;
    const canvasZoom = queryDoc<HTMLSelectElement>("[data-canvas-zoom]");
    if (canvasZoom) canvasStage.dataset.zoom = canvasZoom.value;
    const editorSave = $<HTMLButtonElement>("[data-editor-save]");
    if (editorSave) {
      editorSave.addEventListener("click", () => { void save(); });
    }
    // The settings client owns the shared save bar and routes these actions by active panel.
    editorDoc.addEventListener("alertwerk:save-alerts", () => { void save(); });
    editorDoc.addEventListener("alertwerk:discard-alerts", discard);
    editorDoc.addEventListener("alertwerk:section", (event) => {
      const panel = (event as CustomEvent<{ panel?: string }>).detail?.panel;
      if (panel === "alerts") {
        if (editorWorkspace && !editorWorkspace.hidden) openEditor();
        else {
          if (boxSettings && boxSettingsHome && boxSettings.parentElement !== boxSettingsHome) boxSettingsHome.appendChild(boxSettings);
          renderAlertList();
        }
        renderCanvas();
      } else if (editorWorkspace && !editorWorkspace.hidden) {
        stopPreview();
        editorWorkspace.hidden = true; if (alertOverview) alertOverview.hidden = false;
        delete editorDoc.body.dataset.editorOpen;
        if (boxSettings && boxSettingsHome) boxSettingsHome.appendChild(boxSettings);
      }
    });
    editorDoc.addEventListener("alertwerk:rules-changed", () => { void refreshAlertUsage(); });
    editorDoc.addEventListener("alertwerk:alerts-changed", () => { void refreshAlertUsage(); });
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
        renderCanvas(); renderVisibleTilePreviews(); markDirty();
      }
    });
    editorDoc.addEventListener("alertwerk:media-changed", () => { void reloadMedia(); });
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver((entries) => {
        if (entries.some((entry) => entry.contentRect.height > 0)) renderCanvas();
      });
      observer.observe(canvasStage);
      const asidePreview = queryDoc<HTMLElement>("[data-sidebar-preview]");
      if (asidePreview) new ResizeObserver(() => renderSidebarPreview()).observe(asidePreview);
      previewResizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const preview = entry.target as HTMLElement;
          if (preview.dataset.previewDeferred === "true") continue;
          const id = Number(preview.closest<HTMLElement>(".alert-tile")?.dataset.alertId);
          const alert = alerts.find((item) => item.id === id);
          if (alert) renderTilePreview(preview, alert);
        }
      });
    }
  }

  async function load(): Promise<void> {
    const initialMediaGeneration = mediaReloadGeneration;
    const initialUsageGeneration = alertUsageGeneration;
    try {
      const [alertData, mediaData, rawConfigData, voiceData, ruleData] = await Promise.all([
        request("/alerts"), request("/media"), request("/config").catch(() => ({})), request("/voices").catch(() => ({})), request("/rules").catch(() => ({ rules: [] }))
      ]);
      const configData = rawConfigData as any;
      alerts = alertData.alerts as AlertRow[];
      const currentRules = initialUsageGeneration === alertUsageGeneration
        ? ruleData.rules ?? [] : latestRuleSnapshot ?? ruleData.rules ?? [];
      latestRuleSnapshot ??= currentRules;
      applyAlertUsage(currentRules);
      const raidRule = currentRules.find((rule: any) => rule.event_type === "channel.raid" && !rule.is_fallback);
      const raidActions = [...(Array.isArray(raidRule?.always_actions) ? raidRule.always_actions : []),
        ...(Array.isArray(raidRule?.choices) ? raidRule.choices.flatMap((choice: any) => Array.isArray(choice?.actions) ? choice.actions : []) : [])];
      const raidAlert = raidActions.find((action: any) => action?.type === "alert" && Number.isSafeInteger(action.alert_id));
      sidebarAlertId = Number.isSafeInteger(raidAlert?.alert_id) ? raidAlert.alert_id : null;
      if (initialMediaGeneration === mediaReloadGeneration) media = mediaData.media as MediaRow[];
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
      renderSidebarPreview();
      if (alerts.length) selectAlert(alerts[0]!, true); else startNewAlert(true);
      const obsSize = queryDoc<HTMLElement>("[data-obs-size]");
      if (obsSize) obsSize.textContent = `${String(canvasSize.w)} × ${String(canvasSize.h)} px`;
      if (mediaChoice) mediaChoice.replaceChildren();
    } catch (error) { status(`Alerts konnten nicht geladen werden: ${(error as Error).message}`, "error"); }
  }

  async function reloadMedia(): Promise<void> {
    const generation = ++mediaReloadGeneration;
    try {
      const loaded = await request("/media") as { media: MediaRow[] };
      if (generation !== mediaReloadGeneration) return;
      media = loaded.media;
      renderAll();
    } catch (error) { status(`Medien konnten nicht aktualisiert werden: ${(error as Error).message}`, "error"); }
  }

  installHandlers();
  load();
}

export function compositionEditorClientScript(): string {
  return `(()=>{const render=${renderScene.toString()};const overlayCanvasFit=${overlayCanvasFit.toString()};const snapGeometry=${snapGeometry.toString()};const snap=snapGeometry;const snapResizeGeometry=${snapResizeGeometry.toString()};const orderLayersForEditor=${orderLayersForEditor.toString()};const resize=${resizeGeometry.toString()};const clampGeometry=${clampGeometry.toString()};const History=${BoundedHistory.toString()};const animationStyle=${overlayAnimationStyle.toString()};const timing=${overlayTiming.toString()};const fitCanvasPreview=${fitCanvasPreview.toString()};const uniqueAlertCopyName=${uniqueAlertCopyName.toString()};const compositionLayerIndexFromErrorPath=${compositionLayerIndexFromErrorPath.toString()};${resolveSceneClientSource()}const presets=${JSON.stringify(COMPOSITION_PRESETS)};const starters=${JSON.stringify(STARTER_COMPOSITIONS)};const voiceOptions=${JSON.stringify(GOOGLE_TTS_VOICES)};(${initCompositionEditor.toString()})(document.getElementById('composition-editor'),JSON.parse(document.getElementById('settings-data').textContent),render,snap,resize,History,animationStyle,timing,resolveScene,presets,starters,voiceOptions);})();`;
}
