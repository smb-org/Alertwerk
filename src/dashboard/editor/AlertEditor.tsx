import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { EVENT_TYPES, type CanvasSize } from "../../shared/types";
import { CanvasStage } from "./CanvasStage";
import { Inspector } from "./Inspector";
import { canvasHint } from "./drag";
import { LayerList } from "./LayerList";
import { Timeline } from "./Timeline";
import { FrameSettings } from "./FrameSettings";
import type { SceneBackground } from "./SceneBackground";
import { eventLabels, resolveEditorScene, type EditorMedia } from "./preview";
import { useEditor } from "./hooks";
import type { EditorStore } from "./store";
import { EMPTY_CLIP_HINT, previewClipOver, previewStartWaitMs, previewVideoSeconds, useEmptyClip, waitForVideoStart } from "./video-clip";

interface AlertEditorProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  voices: readonly string[];
  onClose: () => void;
  channelId?: string;
  onOpenMedia?: () => void;
  mediaStatus?: "ready" | "loading" | "error";
  onOpenScene: () => void;
  onPreviewTypeChange: () => void;
  onReloadAlert: () => void;
  onReloadConfig: () => void;
  alertReloading: boolean;
  configReloading: boolean;
  testSending: boolean;
  onSendTest: (type: string) => void;
  sceneBackground?: SceneBackground;
  savedSceneSize: CanvasSize;
  sceneSizeDraft: boolean;
  backgroundPending: boolean;
  onBackgroundChange: (background: SceneBackground) => void;
}

const eventTypes = EVENT_TYPES.filter((type) => type !== "stream.online" && type !== "stream.offline");

export function AlertEditor({ store, media, voices, onClose, channelId, onOpenMedia, mediaStatus, onOpenScene, onReloadAlert, onReloadConfig, alertReloading, configReloading,
  onPreviewTypeChange, testSending, onSendTest, sceneBackground, savedSceneSize, sceneSizeDraft, backgroundPending, onBackgroundChange }: AlertEditorProps) {
  const name = useEditor(store, (snapshot) => snapshot.name);
  const alertId = useEditor(store, (snapshot) => snapshot.alert.id);
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const selectedType = useEditor(store, (snapshot) => snapshot.doc?.layers.find((layer) => layer.id === snapshot.selectedLayerId)?.type);
  const sceneWidth = savedSceneSize.w;
  const sceneHeight = savedSceneSize.h;
  const preview = useEditor(store, (snapshot) => snapshot.preview);
  const unsavedChanges = useEditor(store, (snapshot) => snapshot.doc !== null &&
    JSON.stringify({ doc: snapshot.doc, name: snapshot.name }) !== snapshot.savedSnapshot);
  const canUndo = useEditor(store, (snapshot) => snapshot.canUndo);
  const canRedo = useEditor(store, (snapshot) => snapshot.canRedo);
  const conflict = useEditor(store, (snapshot) => snapshot.editorConflict);
  const configConflict = useEditor(store, (snapshot) => snapshot.configConflict);
  const editorOpen = useEditor(store, (snapshot) => snapshot.editorOpen);
  const zoom = useEditor(store, (snapshot) => snapshot.zoom);
  const soundRef = useRef<HTMLAudioElement | null>(null);
  const cycleTimerRef = useRef<number | undefined>(undefined);
  const soundStopRef = useRef<number | undefined>(undefined);
  const rootRef = useRef<HTMLDivElement>(null);
  const emptyClip = useEmptyClip(rootRef, "[data-canvas]");

  function onEditorKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.key.toLowerCase() !== "z") return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
    const changed = event.shiftKey ? store.actions.redo() : store.actions.undo();
    if (changed) event.preventDefault();
  }

  useEffect(() => {
    const root = rootRef.current?.querySelector<HTMLElement>("[data-canvas]");
    const videos = [...(root?.querySelectorAll<HTMLVideoElement>("video") ?? [])];
    const docWindow = root?.ownerDocument.defaultView;
    const scene = doc ? resolveEditorScene(doc, media, savedSceneSize, preview.type, preview.state, undefined, preview.media) : null;
    const sceneDuration = scene?.visible_ms ?? 0;
    const startWaitMs = scene ? previewStartWaitMs(scene) : null;
    const sound = doc?.sound_media_id === null ? undefined : media.find((item) => item.id === doc?.sound_media_id && item.kind === "audio");
    // An empty clip stays hidden and still, like on the overlay.
    const playable = (video: HTMLVideoElement): boolean => video.getAttribute("data-trim-error") !== "empty";
    let cancelWait: (() => void) | undefined;
    const playCycle = (remainingMs: number): void => {
      if (!preview.sound || !sound?.url || !docWindow) return;
      const audio = root?.ownerDocument.createElement("audio");
      if (!audio) return;
      audio.src = sound.url;
      audio.volume = doc?.volume ?? 0.8;
      soundRef.current = audio;
      void audio.play().catch(() => undefined);
      // With `exact` the fixed sound ends with the visible end, like on the overlay.
      if (doc?.duration.exact === true && doc.duration.mode === "media" && sceneDuration > 0) {
        if (soundStopRef.current !== undefined) docWindow.clearTimeout(soundStopRef.current);
        soundStopRef.current = docWindow.setTimeout(() => { audio.pause(); }, Math.max(1, remainingMs));
      }
    };
    if (preview.playing && preview.waiting) {
      // Like the overlay: clock and sound start when every video stands at the start of its clip, at the latest after
      // the start reserve. A repetition that waits starts from 0 again.
      if (store.getTimeSnapshot() >= sceneDuration) store.actions.setPreviewTime(0);
      for (const video of videos) {
        video.pause();
        const target = previewVideoSeconds(video, store.getTimeSnapshot(), media);
        if (playable(video) && Math.abs(video.currentTime - target) > 0.001) {
          try { video.currentTime = target; } catch { /* Metadata may not be ready. */ }
        }
      }
      const start = (): void => store.actions.setPreview({ waiting: false });
      if (docWindow) cancelWait = waitForVideoStart(videos, startWaitMs ?? 0, start, docWindow);
      else start();
    } else if (preview.playing) {
      // A clip that is already over at the playhead holds its last frame.
      const elapsed = store.getTimeSnapshot();
      for (const video of videos) {
        if (playable(video) && !previewClipOver(video, elapsed, media)) void video.play().catch(() => undefined);
      }
      playCycle(sceneDuration - store.getTimeSnapshot());
      if (preview.loop && docWindow && sceneDuration > 0) {
        const repeat = (): void => {
          if (startWaitMs !== null) {
            soundRef.current?.pause();
            store.actions.setPreviewTime(0);
            store.actions.setPreview({ waiting: true });
            return;
          }
          const currentVideos = root?.querySelectorAll<HTMLVideoElement>("video") ?? [];
          for (const video of currentVideos) {
            // Back to the start of the clip, 0 without a trim.
            try { video.currentTime = previewVideoSeconds(video, 0, media); } catch { /* Metadata may not be ready. */ }
            if (playable(video)) void video.play().catch(() => undefined);
          }
          if (preview.sound && sound?.url) {
            soundRef.current?.pause();
            playCycle(sceneDuration);
          }
          store.actions.setPreviewTime(0);
          cycleTimerRef.current = docWindow.setTimeout(repeat, sceneDuration);
        };
        cycleTimerRef.current = docWindow.setTimeout(repeat, Math.max(1, sceneDuration - store.getTimeSnapshot()));
      }
    } else {
      for (const video of videos) video.pause();
      soundRef.current?.pause();
      soundRef.current = null;
      if (cycleTimerRef.current !== undefined) docWindow?.clearTimeout(cycleTimerRef.current);
      cycleTimerRef.current = undefined;
      if (soundStopRef.current !== undefined) docWindow?.clearTimeout(soundStopRef.current);
      soundStopRef.current = undefined;
    }
    return () => {
      cancelWait?.();
      for (const video of videos) video.pause();
      soundRef.current?.pause();
      soundRef.current = null;
      if (cycleTimerRef.current !== undefined) docWindow?.clearTimeout(cycleTimerRef.current);
      cycleTimerRef.current = undefined;
      if (soundStopRef.current !== undefined) docWindow?.clearTimeout(soundStopRef.current);
      soundStopRef.current = undefined;
    };
  }, [doc, media, preview.loop, preview.media, preview.playing, preview.sound, preview.state, preview.type, preview.waiting, savedSceneSize, store]);

  useEffect(() => {
    if (!configConflict) return;
    const details = rootRef.current?.querySelector<HTMLDetailsElement>(".box-settings-editor");
    if (details) details.open = true;
  }, [configConflict, editorOpen]);

  const hasCanvasNotes = emptyClip || sceneSizeDraft || (alertId !== null && unsavedChanges);

  return <div ref={rootRef} className="editor-workspace" data-editor-workspace hidden={!editorOpen} onKeyDown={onEditorKeyDown}>
    <div className="editor-toolbar">
      <button type="button" className="back-button btn-small" data-alert-back onClick={onClose}>← Alerts</button>
      <label className="alert-name-field"><span className="sr-only">Alert-Name</span>
        <input data-alert-name maxLength={80} value={name} onChange={(event) => store.actions.setName(event.currentTarget.value, "debounced")} /></label>
      <button type="button" className="btn-small" data-editor-undo aria-label="Rückgängig" disabled={!canUndo}
        onClick={() => store.actions.undo()}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4 2.5 7.5 6 11M3 7.5h6a4 4 0 1 1 0 8" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg></button>
      <button type="button" className="btn-small" data-editor-redo aria-label="Wiederholen" disabled={!canRedo}
        onClick={() => store.actions.redo()}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m10 4 3.5 3.5L10 11M13 7.5H7a4 4 0 1 0 0 8" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg></button>
      <label className="preview-type">Vorschau<select className="preview-type-select" data-preview-type value={preview.type}
        onChange={(event) => { onPreviewTypeChange(); store.actions.setPreview({ type: event.currentTarget.value }); }}>
        {eventTypes.map((type) => <option key={type} value={type}>{eventLabels[type] ?? type}</option>)}
      </select></label>
      <div className="segmented" aria-label="Zustand">
        {(["normal", "neutral"] as const).map((state) => <button type="button" key={state} data-preview-state={state}
          aria-pressed={preview.state === state} onClick={() => store.actions.setPreview({ state })}>{state === "normal" ? "Normal" : "Neutral"}</button>)}
      </div>
      <span className="spacer" />
      <button type="button" className="btn-small" data-editor-test-send disabled={testSending || alertId === null}
        aria-describedby={alertId !== null && unsavedChanges ? "editor-test-hint" : undefined}
        onClick={() => onSendTest(preview.type)}>Test senden</button>
    </div>
    <div className="editor-conflict" data-editor-conflict role="status" aria-live="polite" hidden={!conflict}>
      <span>Dieser Alert wurde zwischenzeitlich geändert. Lade die aktuelle Version neu.</span>
      <button type="button" disabled={alertReloading} onClick={onReloadAlert}>Neu laden und vergleichen</button>
    </div>
    <div className="editor-layout">
      <LayerList store={store} media={media} savedSceneSize={savedSceneSize} onPreviewTypeChange={onPreviewTypeChange} />
      <section className={`editor-column canvas-column${hasCanvasNotes ? " has-canvas-notes" : ""}`}>
        <div className="canvas-tools"><span data-canvas-dimensions>{doc?.frame
          ? `Rahmen ${doc.frame.w} × ${doc.frame.h} · Szene ${sceneWidth} × ${sceneHeight}`
          : `Rahmen Vollbild · Szene ${sceneWidth} × ${sceneHeight}`}</span>
          <label>Zoom<select data-canvas-zoom value={zoom}
            onChange={(event) => store.actions.setZoom(event.currentTarget.value)}>
            <option value="25">25 %</option><option value="50">50 %</option><option value="75">75 %</option><option value="100">100 %</option>
          </select></label>
          {editorOpen && <details className="box-settings-editor" onToggle={(event) => {
            const details = event.currentTarget;
            const summary = details.querySelector("summary");
            if (details.open && summary) details.style.setProperty("--box-settings-top", `${summary.getBoundingClientRect().bottom + 6}px`);
          }}><summary>Alert-Box</summary><div className="editor-box-summary" data-box-settings-slot>
            <span data-editor-box-summary>Szene · {sceneWidth} × {sceneHeight}</span>
            <button type="button" className="btn-small" data-open-scene-box onClick={onOpenScene}>In Szene ändern</button>
            {configConflict && <div className="box-config-conflict" data-box-conflict-editor role="status" aria-live="polite">
              <span>Die Alert-Box-Einstellungen wurden zwischenzeitlich geändert. Lade die aktuelle Version neu.</span>
              <button type="button" disabled={configReloading} onClick={onReloadConfig}>Neu laden und vergleichen</button>
            </div>}
          </div></details>}
          <FrameSettings store={store} media={media} savedSceneSize={savedSceneSize} background={sceneBackground}
            backgroundPending={backgroundPending} onBackgroundChange={onBackgroundChange} />
        </div>
        <div className="canvas-stage-area"><div className="canvas-frame"><CanvasStage store={store} media={media}
          savedSceneSize={savedSceneSize} background={sceneBackground} /></div></div>
        {hasCanvasNotes && <div className="editor-canvas-notes">
          {sceneSizeDraft && <span className="editor-canvas-note" data-scene-size-draft-hint role="status">Szenengröße noch nicht gespeichert</span>}
          {emptyClip && <span className="editor-canvas-note" data-editor-clip-hint role="status">{EMPTY_CLIP_HINT}</span>}
          {alertId !== null && unsavedChanges && <span className="editor-canvas-note editor-test-hint" id="editor-test-hint"
            data-editor-test-hint role="status">Gespielt wird die gespeicherte Fassung</span>}
        </div>}
        <p className="canvas-hint">{canvasHint(selectedType)}</p>
      </section>
      <Inspector store={store} media={media} voices={voices} savedSceneSize={savedSceneSize}
        channelId={channelId} onOpenMedia={onOpenMedia} mediaStatus={mediaStatus} />
    </div>
    <Timeline store={store} media={media} savedSceneSize={savedSceneSize} />
    <span className="sr-only" data-editor-alert-id={alertId ?? "new"} />
  </div>;
}
