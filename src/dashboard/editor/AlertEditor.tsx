import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { EVENT_TYPES } from "../../shared/types";
import { BoxSettings } from "./BoxSettings";
import { CanvasStage } from "./CanvasStage";
import { Inspector } from "./Inspector";
import { LayerList } from "./LayerList";
import { Timeline } from "./Timeline";
import { FrameSettings } from "./FrameSettings";
import type { SceneBackground } from "./SceneBackground";
import { eventLabels, resolveEditorScene, type EditorMedia } from "./preview";
import { useEditor } from "./hooks";
import type { EditorStore } from "./store";

interface AlertEditorProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  voices: readonly string[];
  onClose: () => void;
  onReloadAlert: () => void;
  onReloadConfig: () => void;
  alertReloading: boolean;
  configReloading: boolean;
  testSending: boolean;
  onSendTest: (type: string) => void;
  overlayUrl: string;
  sceneBackground?: SceneBackground;
  backgroundPending: boolean;
  onBackgroundChange: (background: SceneBackground) => void;
}

const eventTypes = EVENT_TYPES.filter((type) => type !== "stream.online" && type !== "stream.offline");

export function AlertEditor({ store, media, voices, onClose, onReloadAlert, onReloadConfig, alertReloading, configReloading,
  testSending, onSendTest, overlayUrl, sceneBackground, backgroundPending, onBackgroundChange }: AlertEditorProps) {
  const name = useEditor(store, (snapshot) => snapshot.name);
  const alertId = useEditor(store, (snapshot) => snapshot.alert.id);
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const box = useEditor(store, (snapshot) => snapshot.box);
  const preview = useEditor(store, (snapshot) => snapshot.preview);
  const canUndo = useEditor(store, (snapshot) => snapshot.canUndo);
  const canRedo = useEditor(store, (snapshot) => snapshot.canRedo);
  const conflict = useEditor(store, (snapshot) => snapshot.editorConflict);
  const editorOpen = useEditor(store, (snapshot) => snapshot.editorOpen);
  const zoom = useEditor(store, (snapshot) => snapshot.zoom);
  const soundRef = useRef<HTMLAudioElement | null>(null);
  const cycleTimerRef = useRef<number | undefined>(undefined);
  const rootRef = useRef<HTMLDivElement>(null);

  function onEditorKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.key.toLowerCase() !== "z") return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
    const changed = event.shiftKey ? store.actions.redo() : store.actions.undo();
    if (changed) event.preventDefault();
  }

  useEffect(() => {
    const root = rootRef.current?.querySelector<HTMLElement>("[data-canvas]");
    const videos = root?.querySelectorAll<HTMLVideoElement>("video") ?? [];
    const docWindow = root?.ownerDocument.defaultView;
    const sceneDuration = doc ? resolveEditorScene(doc, media, store.getSnapshot().box, preview.type, preview.state).visible_ms : 0;
    const sound = doc?.sound_media_id === null ? undefined : media.find((item) => item.id === doc?.sound_media_id && item.kind === "audio");
    const playCycle = (): void => {
      if (!preview.sound || !sound?.url || !docWindow) return;
      const audio = root?.ownerDocument.createElement("audio");
      if (!audio) return;
      audio.src = sound.url;
      audio.volume = doc?.volume ?? 0.8;
      soundRef.current = audio;
      void audio.play().catch(() => undefined);
    };
    if (preview.playing) {
      for (const video of videos) void video.play().catch(() => undefined);
      playCycle();
      if (preview.loop && docWindow && sceneDuration > 0) {
        const repeat = (): void => {
          const currentVideos = root?.querySelectorAll<HTMLVideoElement>("video") ?? [];
          for (const video of currentVideos) {
            try { video.currentTime = 0; } catch { /* Metadata may not be ready. */ }
            void video.play().catch(() => undefined);
          }
          if (preview.sound && sound?.url) {
            soundRef.current?.pause();
            playCycle();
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
    }
    return () => {
      for (const video of videos) video.pause();
      soundRef.current?.pause();
      soundRef.current = null;
      if (cycleTimerRef.current !== undefined) docWindow?.clearTimeout(cycleTimerRef.current);
      cycleTimerRef.current = undefined;
    };
  }, [doc, media, preview.loop, preview.playing, preview.sound, preview.state, preview.type, store]);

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
        onChange={(event) => store.actions.setPreview({ type: event.currentTarget.value })}>
        {eventTypes.map((type) => <option key={type} value={type}>{eventLabels[type] ?? type}</option>)}
      </select></label>
      <div className="segmented" aria-label="Zustand">
        {(["normal", "neutral"] as const).map((state) => <button type="button" key={state} data-preview-state={state}
          aria-pressed={preview.state === state} onClick={() => store.actions.setPreview({ state })}>{state === "normal" ? "Normal" : "Neutral"}</button>)}
      </div>
      <span className="spacer" /><button type="button" className="btn-small" data-editor-test-send disabled={testSending}
        onClick={() => onSendTest(preview.type)}>Test senden</button>
    </div>
    <div className="editor-conflict" data-editor-conflict role="status" aria-live="polite" hidden={!conflict}>
      <span>Dieser Alert wurde zwischenzeitlich geändert. Lade die aktuelle Version neu.</span>
      <button type="button" disabled={alertReloading} onClick={onReloadAlert}>Neu laden und vergleichen</button>
    </div>
    <div className="editor-layout">
      <LayerList store={store} media={media} />
      <section className="editor-column canvas-column">
        <div className="canvas-tools"><span data-canvas-dimensions>{doc?.frame
          ? `Rahmen ${doc.frame.w} × ${doc.frame.h} · Szene ${box.w} × ${box.h}`
          : `Rahmen Vollbild · Szene ${box.w} × ${box.h}`}</span>
          <label>Zoom<select data-canvas-zoom value={zoom}
            onChange={(event) => store.actions.setZoom(event.currentTarget.value)}>
            <option value="25">25 %</option><option value="50">50 %</option><option value="75">75 %</option><option value="100">100 %</option>
          </select></label>
          {editorOpen && <details className="box-settings-editor"><summary>Alert-Box</summary><div data-box-settings-slot>
            <BoxSettings store={store} overlayUrl={overlayUrl} onReload={onReloadConfig} reloading={configReloading} />
          </div></details>}
          <FrameSettings store={store} media={media} sceneSize={{ w: box.w, h: box.h }} background={sceneBackground}
            backgroundPending={backgroundPending} onBackgroundChange={onBackgroundChange} />
        </div>
        <div className="canvas-stage-area"><div className="canvas-frame"><CanvasStage store={store} media={media} background={sceneBackground} /></div></div>
        <p className="canvas-hint">Ziehen zum Verschieben · Umschalt hält das Verhältnis · Alt deaktiviert Einrasten · Pfeiltasten verschieben.</p>
      </section>
      <Inspector store={store} media={media} voices={voices} />
    </div>
    <Timeline store={store} media={media} />
    <span className="sr-only" data-editor-alert-id={alertId ?? "new"} />
  </div>;
}
