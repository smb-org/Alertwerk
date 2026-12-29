import "../styles/editor.css";
import { hasDirtyDrafts, useDraftRegistry } from "../shell/drafts";
import { useEffect, useMemo, useRef } from "react";
import { EVENT_TYPES, type CanvasSize } from "../../shared/types";
import { sceneVoiceTimes, sceneWindows } from "../../shared/voice-parts-plan";
import { overlayTiming } from "../../stage";
import { CanvasStage } from "./CanvasStage";
import { EditorIcon } from "./EditorIcon";
import { LayerToolbar } from "./LayerToolbar";
import { Inspector } from "./Inspector";
import { canvasHint } from "./drag";
import { attachEditorKeys } from "./editor-keys";
import { EditorTestValues } from "./EditorTestValues";
import { LayerList } from "./LayerList";
import { Timeline } from "./Timeline";
import { FrameSettings } from "./FrameSettings";
import type { SceneBackground } from "./SceneBackground";
import { createPreviewPlayback, type PreviewPlayback } from "./playback";
import { loadPreviewVoice } from "./preview-voice";
import { eventLabels, NAMELESS_HINT, previewSpeech, resolveTimedScene, type EditorMedia } from "./preview";
import { useEditor } from "./hooks";
import { editorSnapshotOf, type EditorStore } from "./store";
import { EMPTY_CLIP_HINT, useEmptyClip } from "./video-clip";
import { CloseButton, closeDetailsOnEscape } from "../shell/close-details";
import { toast } from "../shell/toast";

interface AlertEditorProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  voices: readonly string[];
  onClose: () => void;
  channelId?: string;
  onOpenMedia?: () => void;
  mediaStatus?: "ready" | "loading" | "error";
  onOpenScene: () => void;
  /** Regeln, die den offenen Alert verwenden; `undefined`, solange sie nicht geladen sind. */
  usedBy?: readonly { name: string }[];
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

const ZOOMS = ["25", "50", "75", "100"];
const eventTypes = EVENT_TYPES.filter((type) => type !== "stream.online" && type !== "stream.offline");

export function AlertEditor({ store, media, voices, onClose, channelId, onOpenMedia, mediaStatus, onOpenScene, onReloadAlert, onReloadConfig, alertReloading, configReloading,
  onPreviewTypeChange, testSending, onSendTest, sceneBackground, savedSceneSize, sceneSizeDraft, backgroundPending, onBackgroundChange, usedBy }: AlertEditorProps) {
  const name = useEditor(store, (snapshot) => snapshot.name);
  const alertId = useEditor(store, (snapshot) => snapshot.alert.id);
  const openCount = useEditor(store, (snapshot) => snapshot.openCount);
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const selectedType = useEditor(store, (snapshot) => snapshot.doc?.layers.find((layer) => layer.id === snapshot.selectedLayerId)?.type);
  const hasSeveral = useEditor(store, (snapshot) => snapshot.selectedLayerIds.length > 1);
  const sceneWidth = savedSceneSize.w;
  const sceneHeight = savedSceneSize.h;
  const preview = useEditor(store, (snapshot) => snapshot.preview);
  // Nie zwei gelbe Knöpfe: Solange die Speicherleiste „Speichern“ anbietet, ist „In OBS abspielen“ nur sekundär.
  const othersSaved = !hasDirtyDrafts(useDraftRegistry());
  const unsavedChanges = useEditor(store, (snapshot) => snapshot.doc !== null &&
    editorSnapshotOf(snapshot.doc, snapshot.name) !== snapshot.savedSnapshot);
  const canUndo = useEditor(store, (snapshot) => snapshot.canUndo);
  const canRedo = useEditor(store, (snapshot) => snapshot.canRedo);
  const conflict = useEditor(store, (snapshot) => snapshot.editorConflict);
  const configConflict = useEditor(store, (snapshot) => snapshot.configConflict);
  const editorOpen = useEditor(store, (snapshot) => snapshot.editorOpen);
  const zoom = useEditor(store, (snapshot) => snapshot.zoom);
  const blockTerms = useEditor(store, (snapshot) => snapshot.box.blockTerms);
  const voiceAudios = useEditor(store, (snapshot) => snapshot.voiceAudios);
  const { type: previewType, state: previewState, media: previewMedia, extreme, testValues } = preview;
  const playbackInput = useMemo(() => {
    if (!doc) return null;
    const scene = resolveTimedScene(doc, media, savedSceneSize,
      { type: previewType, state: previewState, media: previewMedia, extreme, testValues }, blockTerms, voiceAudios);
    const speech = previewSpeech(scene, doc, { type: previewType, state: previewState, extreme, testValues, blockTerms, audios: voiceAudios });
    return { scene, speech, windows: sceneWindows(scene, overlayTiming), clips: sceneVoiceTimes(scene)?.clips, media };
  }, [blockTerms, doc, extreme, media, previewMedia, previewState, previewType, savedSceneSize, testValues, voiceAudios]);
  // Das Profilbild zeigt ohne Namen nie etwas, sein Haken zählt hier nicht. Fehlt nur ein Medium, liegt es nicht am Haken.
  const namelessLayers = doc?.layers.filter((layer) => layer.type !== "avatar") ?? [];
  const nothingNameless = previewState === "neutral" && namelessLayers.length > 0 &&
    !namelessLayers.some((layer) => layer.states.includes("neutral"));
  const playbackRef = useRef<PreviewPlayback | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const emptyClip = useEmptyClip(rootRef, "[data-canvas]");

  useEffect(() => editorOpen && rootRef.current ? attachEditorKeys(rootRef.current, store) : undefined, [editorOpen, store]);

  useEffect(() => {
    const canvas = rootRef.current?.querySelector<HTMLElement>("[data-canvas]");
    if (!canvas) return;
    const playback = createPreviewPlayback(store, canvas, channelId === undefined ? undefined : {
      load: (text, voice) => loadPreviewVoice(channelId, text, voice), onIssue: (text) => toast(text, "hint")
    });
    playbackRef.current = playback;
    return () => { playback.dispose(); playbackRef.current = null; };
  }, [channelId, store]);

  useEffect(() => {
    // The timeline may just have asked to wait (a shorter scene): the render that knows it follows at once.
    if (store.getSnapshot().preview.waiting === preview.waiting) playbackRef.current?.update(playbackInput);
  },
    [playbackInput, preview.loop, preview.playing, preview.sound, preview.waiting, store]);

  useEffect(() => {
    if (!configConflict) return;
    const details = rootRef.current?.querySelector<HTMLDetailsElement>(".box-settings-editor");
    if (details) details.open = true;
  }, [configConflict, editorOpen]);

  return <div ref={rootRef} className="editor-workspace" data-editor-workspace data-event={preview.type} hidden={!editorOpen}>
    <div className="editor-top">
    <h1 className="sr-only">Alert bearbeiten</h1>
    <div className="editor-toolbar">
      <button type="button" className="back-button btn-small" data-alert-back onClick={onClose}>Galerie</button>
      <label className="alert-name-field"><span className="sr-only">Alert-Name</span>
        <input data-alert-name maxLength={80} value={name} title={name} onChange={(event) => store.actions.setName(event.currentTarget.value, "debounced")} /></label>
      <span className="spacer" />
      <label className="preview-type" title="Nur für Vorschau und „In OBS abspielen“. Wann der Alert kommt, legst du unter Regeln fest."><span>Vorschau mit:</span><select className="preview-type-select" data-preview-type value={preview.type}
        onChange={(event) => { onPreviewTypeChange(); store.actions.setPreview({ type: event.currentTarget.value }); }}>
        {eventTypes.map((type) => <option key={type} value={type}>{eventLabels[type] ?? type}</option>)}
      </select></label>
      <div className="segmented" role="group" aria-label="Zustand">
        {(["normal", "neutral"] as const).map((state) => <button type="button" key={state} data-preview-state={state}
          aria-pressed={preview.state === state} title={state === "neutral" ? NAMELESS_HINT : undefined}
          onClick={() => store.actions.setPreview({ state })}>{state === "normal" ? "Normal" : "Ohne Namen"}</button>)}
      </div>
      <label className="editor-switch" title="Vorschau mit sehr langem Namen und großen Zahlen. Wird nicht gespeichert oder gesendet.">
        <input type="checkbox" role="switch" data-preview-extreme checked={preview.extreme === true}
          onChange={(event) => store.actions.setPreview({ extreme: event.currentTarget.checked })} />Extremwerte</label>
      <span className="spacer" />
      <button type="button" className="icon-button" data-editor-undo aria-label="Rückgängig" title="Rückgängig (Strg+Z)" aria-keyshortcuts="Control+Z Meta+Z" disabled={!canUndo}
        onClick={() => store.actions.undo()}><EditorIcon name="undo" /></button>
      <button type="button" className="icon-button" data-editor-redo aria-label="Wiederholen" title="Wiederholen (Strg+Umschalt+Z oder Strg+Y)" aria-keyshortcuts="Control+Shift+Z Control+Y Meta+Shift+Z" disabled={!canRedo}
        onClick={() => store.actions.redo()}><EditorIcon name="redo" /></button>
        <div className="editor-notes" data-editor-notes>
          {sceneSizeDraft && <span className="editor-canvas-note" data-scene-size-draft-hint role="status">Szenengröße noch nicht gespeichert</span>}
          {emptyClip && <span className="editor-canvas-note" data-editor-clip-hint role="status">{EMPTY_CLIP_HINT}</span>}
          {alertId !== null && unsavedChanges && <span className="editor-canvas-note editor-test-hint" id="editor-test-hint"
            data-editor-test-hint role="status">Gespielt wird die gespeicherte Fassung</span>}
        </div>
      <button type="button" className={othersSaved ? "btn-primary" : "btn-small"} data-editor-test-send disabled={testSending || alertId === null}
        aria-describedby={alertId !== null && unsavedChanges ? "editor-test-hint" : undefined}
        onClick={() => onSendTest(preview.type)}>In OBS abspielen</button>
      {/* Schließt der Editor oder kommt ein anderer Alert, geht auch das Fenster. */}
      {editorOpen && <EditorTestValues key={openCount} store={store} onPreviewTypeChange={onPreviewTypeChange} />}
    </div>
    </div>
    <div className="editor-conflict" data-editor-conflict role="status" aria-live="polite" hidden={!conflict}>
      <span>Dieser Alert wurde zwischenzeitlich geändert. Lade die aktuelle Version neu.</span>
      <button type="button" disabled={alertReloading} onClick={onReloadAlert}>Neu laden und vergleichen</button>
    </div>
    <div className="editor-layout">
      <LayerList store={store} media={media} savedSceneSize={savedSceneSize} onPreviewTypeChange={onPreviewTypeChange} />
      <section className="editor-column canvas-column">
        <div className="canvas-tools">
          <LayerToolbar store={store} media={media} />
          <span className="toolbar-group canvas-zoom">
            <button type="button" data-zoom-step="-1" aria-label="Verkleinern" title="Verkleinern" disabled={zoom === ZOOMS[0]}
              onClick={() => store.actions.setZoom(ZOOMS[ZOOMS.indexOf(zoom) - 1]!)}><EditorIcon name="minus" /></button>
            <select data-canvas-zoom aria-label="Zoom" value={zoom} onChange={(event) => store.actions.setZoom(event.currentTarget.value)}>
              {ZOOMS.map((value) => <option key={value} value={value}>{value === "100" ? "Einpassen" : `${value} %`}</option>)}
            </select>
            <button type="button" data-zoom-step="1" aria-label="Vergrößern" title="Vergrößern" disabled={zoom === ZOOMS.at(-1)}
              onClick={() => store.actions.setZoom(ZOOMS[ZOOMS.indexOf(zoom) + 1]!)}><EditorIcon name="plus" /></button>
          </span>
          {editorOpen && <details className="box-settings-editor" onKeyDown={closeDetailsOnEscape} onToggle={(event) => {
            const details = event.currentTarget;
            const summary = details.querySelector("summary");
            if (details.open && summary) details.style.setProperty("--box-settings-top", `${summary.getBoundingClientRect().bottom + 6}px`);
          }}><summary className="float-trigger">Alert-Box</summary><div className="editor-box-summary float" data-box-settings-slot>
            <CloseButton />
            <h3 className="float-title">Alert-Box der Szene</h3>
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
          savedSceneSize={savedSceneSize} background={sceneBackground} />{doc && doc.layers.length === 0 && <p className="canvas-empty" data-canvas-empty>Füge eine Ebene hinzu, um zu beginnen.</p>}
          {nothingNameless && <p className="canvas-empty" data-canvas-nameless>
            Für „Ohne Namen“ ist keine Ebene sichtbar. Einschalten unter „Ebene“ → „Sichtbar in“.</p>}</div></div>
        <div className="canvas-foot">
          <span data-canvas-dimensions>{doc?.frame
            ? `Rahmen ${doc.frame.w} × ${doc.frame.h} · Szene ${sceneWidth} × ${sceneHeight}`
            : `Rahmen Vollbild · Szene ${sceneWidth} × ${sceneHeight}`}</span>
          <p className="canvas-hint" title={canvasHint(selectedType, hasSeveral)}>{canvasHint(selectedType, hasSeveral)}</p>
        </div>
      </section>
      <Inspector usedBy={usedBy} store={store} media={media} voices={voices} savedSceneSize={savedSceneSize}
        channelId={channelId} onOpenMedia={onOpenMedia} mediaStatus={mediaStatus} />
      <Timeline store={store} media={media} savedSceneSize={savedSceneSize} />
    </div>
    <span className="sr-only" data-editor-alert-id={alertId ?? "new"} />
  </div>;
}
