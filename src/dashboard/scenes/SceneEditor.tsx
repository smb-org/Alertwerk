import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import type { Geometry, PositionedLayer } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import { BoxSettings } from "../editor/BoxSettings";
import type { EditorAlert, EditorMedia } from "../editor/preview";
import { SceneBackgroundControl, type SceneBackground } from "../editor/SceneBackground";
import type { EditorStore } from "../editor/store";
import { copyText } from "../shell/clipboard";
import { CloseButton, closeDetailsOnEscape } from "../shell/close-details";
import { toast } from "../shell/toast";
import "../styles/scene.css";
import { clampWidgetPlace } from "../widgets/widget-data";
import { alertFrameIn, alertGeometry, aspectOfWidget, boxGeometry, clampSceneAlert, clampSceneTopfi, widgetTarget,
  type SceneRequest, type SceneTarget, type TopfiFrame } from "./scene-geometry";
import { MAIN_SCENE, neighbourOf, widgetInScene } from "./scene-places";
import { SceneList } from "./SceneList";
import { SceneStage, type DragPreview } from "./SceneStage";
import { SceneValues } from "./SceneValues";
import type { SceneConfig } from "./use-scene-config";
import type { ScenePlacements } from "./use-scene-placements";
import { isAlertOn, isWidgetOn } from "./use-scene-switches";

export interface SceneEditorProps {
  /** Hält den Entwurf der Szenengröße, den auch der Alert-Editor zeigt. */
  store: EditorStore;
  active: boolean;
  request?: SceneRequest;
  /** Ob noch offen ist, wann und ob das verlangte Ziel bereit wird. */
  requestLoading: boolean;
  /** Schlüssel der gezeigten Szene. */
  sceneKey: string;
  title: string;
  /** Ihre Größe: Bühne und Höhe der Rahmen. */
  sceneSize: CanvasSize;
  /** Größe der ersten Szene: die Leinwand jedes Alerts ohne eigenen Rahmen, in jeder Szene. */
  mainSize: CanvasSize;
  alerts: readonly EditorAlert[];
  media: readonly EditorMedia[];
  /** Adresse der ersten Szene. */
  overlayUrl: string;
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  config: SceneConfig;
  placements: ScenePlacements;
  onSelect: () => void;
  onOpenAlert: (alert: EditorAlert) => void;
  /** Kanal › Topfi, wo er sich abschalten lässt. */
  onOpenTopfiSettings: () => void;
}

/**
 * Der Editor einer Szene. Jede hat ihre eigene Instanz: Gesten, getippte Zahlen, Auswahl und „nur diesen zeigen“ enden
 * mit ihr.
 */
export function SceneEditor(props: SceneEditorProps) {
  return <OpenScene key={props.sceneKey} {...props} />;
}

/** Kopf mit Größe und Hintergrund, dazu Bühne und Liste; hält die Auswahl und was die Bühne zeigt. */
function OpenScene({ store, active, request, requestLoading, sceneKey, title, sceneSize, mainSize, alerts, media, overlayUrl,
  topfiSubtitles, topfiPreviewUrl, config, placements, onSelect, onOpenAlert, onOpenTopfiSettings }: SceneEditorProps) {
  const { widgets: allWidgets, topfiScene, scenes, settled, putWidget } = placements;
  const { wanted, moveTopfi } = placements.switches;
  const widgets = useMemo(() => allWidgets.filter((widget) => widgetInScene(widget, sceneKey).place !== null), [allWidgets, sceneKey]);
  const hasTopfi = topfiScene === sceneKey;
  const isMain = sceneKey === MAIN_SCENE;
  /** Jedes Ziel in der Reihenfolge der Liste. */
  const targets = useMemo<readonly SceneTarget[]>(() => [...widgets.map(widgetTarget), ...(hasTopfi ? ["topfi" as const] : []),
    ...alerts.map(({ id }) => id)], [alerts, hasTopfi, widgets]);
  /** Was in dieser Szene an ist. Topfi hat keinen Schalter. */
  const onTargets = useMemo<ReadonlySet<SceneTarget>>(() => new Set<SceneTarget>([
    ...alerts.filter((alert) => isAlertOn(wanted, sceneKey, alert)).map(({ id }) => id),
    ...(hasTopfi ? ["topfi" as const] : []),
    ...widgets.filter((widget) => isWidgetOn(wanted, sceneKey, widget)).map(widgetTarget)
  ]), [alerts, hasTopfi, sceneKey, wanted, widgets]);

  const [selected, setSelected] = useState<SceneTarget | null>(null);
  /** Wird gewählt, sobald es in der Szene liegt. */
  const [coming, setComing] = useState<SceneTarget | null>(null);
  /** Zählt hoch, wenn der Fokus auf die gewählte Zeile soll. */
  const [landing, setLanding] = useState(0);
  const [isSolo, setIsSolo] = useState(false);
  const [shownRequestId, setShownRequestId] = useState<number | undefined>();
  const [seenTargets, setSeenTargets] = useState(targets);
  const isHere = selected !== null && targets.includes(selected);
  // Ohne Auswahl der erste Alert, der hier läuft, dann Topfi, dann ein Widget. Ist alles aus: das Erste.
  const byPriority = [...alerts.map(({ id }) => id), ...(hasTopfi ? ["topfi" as const] : []), ...widgets.map(widgetTarget)];
  const first = byPriority.find((target) => onTargets.has(target)) ?? byPriority[0] ?? null;
  const selectedId = isHere ? selected : first;
  if (seenTargets !== targets) setSeenTargets(targets);
  if (request && request.id !== shownRequestId) {
    setShownRequestId(request.id);
    setComing(null);
    setSelected(request.target);
  } else if (coming !== null && targets.includes(coming)) {
    setComing(null);
    setSelected(coming);
    setLanding((count) => count + 1);
  } else if (!isHere && settled) {
    // Einmal gewählt bleibt gewählt: Sonst spränge die Auswahl, sobald irgendwo geschaltet wird.
    const next = (selected === null ? null : neighbourOf(seenTargets, selected, targets)) ?? first;
    if (next !== null) setSelected(next);
  }
  /** Eingeschaltetes und das Gewählte; mit „nur diesen“ allein das Gewählte. Beides ändert nichts am Stream. */
  const stageTargets = useMemo<ReadonlySet<SceneTarget>>(() => new Set([...(isSolo ? [] : onTargets),
    ...(selectedId === null ? [] : [selectedId])]), [isSolo, onTargets, selectedId]);

  const focusedRequestId = useRef<number | undefined>(undefined);
  const waitingRequestId = useRef<number | undefined>(undefined);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!active || !request || typeof request.target === "number" || focusedRequestId.current === request.id) return;
    // Solange das Ziel lädt, hält die Überschrift den Fokus. Steht er danach woanders, bleibt er dort.
    const isTaken = waitingRequestId.current === request.id && document.activeElement !== headingRef.current;
    if (requestLoading) waitingRequestId.current = request.id;
    if (!requestLoading || isTaken) focusedRequestId.current = request.id;
    if (isTaken) return;
    const frame = document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${request.target}"]`);
    const away = frame ? null : document.querySelector<HTMLElement>(`[data-away-id="${request.target}"]`);
    if (away) {
      // Es liegt nicht in dieser Szene: Der Fokus geht auf seine Zeile, nicht auf ihren Knopf.
      away.scrollIntoView({ block: "center" });
      away.focus({ preventScroll: true });
      return;
    }
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]");
    if (stage) scrollToStage(stage);
    const locked = !frame || frame.getAttribute("aria-disabled") === "true";
    (locked ? headingRef.current : frame)?.focus({ preventScroll: true });
  }, [active, request, requestLoading]);

  useEffect(() => {
    if (landing === 0) return;
    // Nur, wenn der gedrückte Knopf weg ist oder jetzt einem anderen Widget gilt; sonst ist der Fokus schon weiter.
    const at = document.activeElement;
    if (at && at !== document.body && !at.matches("[data-scene-take-out]")) return;
    const list = document.querySelector<HTMLElement>("[data-scene-list]");
    (list?.querySelector<HTMLElement>(".scene-list-row[aria-current]") ?? list?.querySelector<HTMLElement>("input[type=search]"))?.focus();
  }, [landing]);

  function select(target: SceneTarget): void {
    onSelect();
    setComing(null);
    setSelected(target);
  }

  function addWidget(widget: WidgetView): void {
    // `place` ist der Platz in der ersten Szene, ohne einen dort der Standardplatz.
    void putWidget(sceneKey, widget, widget.place).then((isAdded) => { if (isAdded) setComing(widgetTarget(widget)); });
  }

  function takeOut(widget: WidgetView): void {
    void putWidget(sceneKey, widget, null).then((isOut) => {
      if (!isOut) return;
      toast("Aus der Szene genommen.");
      setLanding((count) => count + 1);
    });
  }

  async function copyOverlayUrl(): Promise<void> {
    if (!overlayUrl) return;
    await copyText(overlayUrl, { success: "Overlay-URL kopiert.", failure: "Die Overlay-URL konnte nicht kopiert werden." });
  }

  return <div className="scene-overview" data-scene-overview>
    <h1 className="panel-title" data-panel-heading="scene" ref={headingRef} tabIndex={-1}>{title}</h1>
    {active && <div className="scene-toolbar" data-scene-toolbar>
      {/* Größe und Adresse meinen beide die erste Szene. */}
      {isMain && <div className="scene-toolbar-box-row">
        <BoxSettings store={store} onReload={() => { void config.reload(); }} reloading={config.reloading} />
      </div>}
      <div className="scene-toolbar-background-row">
        <SceneBackgroundControl value={config.background ?? { kind: "checker" }} media={media}
          disabled={config.backgroundPending} onChange={(value) => { void config.changeBackground(value); }} />
      </div>
      <div className="scene-toolbar-actions-row">
        {isMain && <button type="button" className="btn-small" data-copy-overlay-url disabled={!overlayUrl}
          onClick={() => { void copyOverlayUrl(); }}>Overlay-URL kopieren</button>}
        <details className="scene-help" data-scene-help onKeyDown={closeDetailsOnEscape}>
          <summary className="float-trigger" aria-label="Hilfe zur Szenenplatzierung">?</summary>
          <div className="scene-help-popover float">
            <CloseButton />
            <h3 className="float-title">Platzieren</h3>
            <p>Ziehen platziert ein Element. An den Ecken kannst du es skalieren.</p>
            <p>Doppelklick öffnet den Alert-Editor. „Öffnen“ tut dasselbe.</p>
            <p>Alt+Klick wechselt den Fokus zwischen überlappenden Zielen.</p>
            <p>Alt beim Ziehen deaktiviert das Einrasten.</p>
          </div>
        </details>
      </div>
    </div>}
    <div className="scene-placement-status" role="status" aria-live="polite"
      data-scene-placement-ready={String(placements.ready)}>
      {placements.message ?? <span className="sr-only">Alle Szenenplatzierungen geladen.</span>}
      {placements.failed && <button type="button" className="btn-small" disabled={placements.retrying}
        onClick={() => { void placements.retry(); }}>Erneut laden</button>}
    </div>
    <SceneWorkspace sceneKey={sceneKey} sceneSize={sceneSize} mainSize={mainSize} alerts={alerts} widgets={widgets}
      hasTopfi={hasTopfi} media={media} background={config.background} active={active} placements={placements}
      selectedId={selectedId} onTargets={onTargets} stageTargets={stageTargets}
      topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl} onSelect={select} onOpen={onOpenAlert} onTakeOut={takeOut}>
      <SceneList key={shownRequestId} sceneKey={sceneKey} scenes={scenes} alerts={alerts} widgets={allWidgets} topfiScene={topfiScene}
        selectedId={selectedId} onTargets={onTargets} isSolo={isSolo} placements={placements} onSelect={select} onOpen={onOpenAlert}
        onSolo={setIsSolo} onAddWidget={addWidget} onOpenTopfiSettings={onOpenTopfiSettings}
        onMoveTopfi={() => { void moveTopfi(sceneKey).then((isMoved) => { if (isMoved) setComing("topfi"); }); }} />
    </SceneWorkspace>
  </div>;
}

/** Holt die Bühne ganz unter Kopfzeile und Reiter ins Bild. */
function scrollToStage(stage: HTMLElement): void {
  const bounds = stage.getBoundingClientRect();
  const tabs = document.querySelector<HTMLElement>(".side-nav [role=tablist]");
  const tabBounds = tabs?.getBoundingClientRect();
  const tabsOverlapStage = Boolean(tabBounds && tabBounds.left < bounds.right && tabBounds.right > bounds.left);
  const headerBottom = document.querySelector(".global-header")?.getBoundingClientRect().bottom ?? 0;
  const visibleTop = tabsOverlapStage ? tabBounds!.bottom : headerBottom;
  const stageVisible = bounds.top >= visibleTop && bounds.bottom <= window.innerHeight && bounds.left >= 0 &&
    bounds.right <= window.innerWidth;
  if (!stageVisible) stage.scrollIntoView({ block: "nearest", inline: "nearest" });

  const afterScroll = stage.getBoundingClientRect();
  const delta = afterScroll.top < visibleTop ? afterScroll.top - visibleTop
    : afterScroll.bottom > window.innerHeight ? afterScroll.bottom - window.innerHeight : 0;
  if (delta !== 0) window.scrollBy({ top: delta, left: 0 });
}

interface SceneWorkspaceProps {
  sceneKey: string;
  sceneSize: CanvasSize;
  mainSize: CanvasSize;
  alerts: readonly EditorAlert[];
  /** Nur die Widgets, die in dieser Szene liegen. */
  widgets: readonly WidgetView[];
  hasTopfi: boolean;
  media: readonly EditorMedia[];
  background?: SceneBackground;
  active: boolean;
  placements: ScenePlacements;
  selectedId: SceneTarget | null;
  /** Was in dieser Szene an ist. */
  onTargets: ReadonlySet<SceneTarget>;
  /** Was die Bühne zeigt, immer samt dem Gewählten. */
  stageTargets: ReadonlySet<SceneTarget>;
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  onSelect: (target: SceneTarget) => void;
  onOpen: (alert: EditorAlert) => void;
  onTakeOut: (widget: WidgetView) => void;
  /** Die Liste unter den Zahlenfeldern. */
  children: ReactNode;
}

/** So lange müssen die Pfeiltasten ruhen, bis eine Verschiebung geschrieben wird. */
const NUDGE_REST_MS = 600;

/** Bühne und Seitenspalte mit gemeinsamen Pfeiltasten. Eigene Komponente, damit eine Geste den Kopf nicht neu zeichnet. */
function SceneWorkspace({ sceneKey, sceneSize, mainSize, alerts, widgets, hasTopfi, media, background, active, placements, selectedId,
  onTargets, stageTargets, topfiSubtitles, topfiPreviewUrl, onSelect, onOpen, onTakeOut, children }: SceneWorkspaceProps) {
  const { topfiFrame, pendingFrames, pendingWidgetPlace, ready, topfiReady, widgetsReady, busyAlertIds, topfiBusy, widgetsBusy,
    setNudge, hasScene, commitAlert, commitTopfi, commitWidget } = placements;
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);

  const frameOf = useCallback((alert: EditorAlert): AlertFrame =>
    pendingFrames.find((item) => item.scene === sceneKey && item.id === alert.id)?.frame ?? alertFrameIn(alert, sceneKey, mainSize),
  [mainSize, pendingFrames, sceneKey]);
  const placeOf = useCallback((widget: WidgetView): WidgetPlace =>
    pendingWidgetPlace?.scene === sceneKey && pendingWidgetPlace.id === widget.id ? pendingWidgetPlace.place
      : widgetInScene(widget, sceneKey).place ?? widget.place, [pendingWidgetPlace, sceneKey]);
  const isReady = useCallback((target: SceneTarget): boolean => target === "topfi" ? topfiReady
    : typeof target === "number" ? ready : widgetsReady, [ready, topfiReady, widgetsReady]);
  const isBusy = useCallback((target: SceneTarget): boolean => target === "topfi" ? topfiBusy
    : typeof target === "number" ? busyAlertIds.has(target) : widgetsBusy, [busyAlertIds, topfiBusy, widgetsBusy]);
  const positions = useMemo((): PositionedLayer[] => [
    ...alerts.filter((alert) => stageTargets.has(alert.id))
      .map((alert) => ({ id: String(alert.id), ...alertGeometry(frameOf(alert), sceneSize) })),
    ...(hasTopfi && stageTargets.has("topfi") ? [{ id: "topfi", ...boxGeometry(topfiFrame, 1, sceneSize) }] : []),
    ...widgets.filter((widget) => stageTargets.has(widgetTarget(widget)))
      .map((widget) => ({ id: widgetTarget(widget), ...boxGeometry(placeOf(widget), aspectOfWidget(widget), sceneSize) }))
  ], [alerts, frameOf, hasTopfi, placeOf, sceneSize, stageTargets, topfiFrame, widgets]);

  const nudge = useRef<{ id: SceneTarget; alert?: { alert: EditorAlert; frame: AlertFrame }; topfi?: TopfiFrame;
    widget?: { widget: WidgetView; place: WidgetPlace }; next: { x: number; y: number }; commit: () => unknown; timer: number } | null>(null);
  const flushNudge = useCallback((): unknown => {
    const pending = nudge.current;
    if (!pending) return undefined;
    window.clearTimeout(pending.timer);
    nudge.current = null;
    setDragPreview(null);
    setNudge(null);
    return hasScene(sceneKey) ? pending.commit() : undefined;
  }, [hasScene, sceneKey, setNudge]);
  // Beim Verlassen der Szene geht eine noch ruhende Verschiebung nicht verloren, außer es gibt die Szene nicht mehr.
  useEffect(() => () => { flushNudge(); }, [flushNudge]);
  useEffect(() => { if (!active) flushNudge(); }, [active, flushNudge]);

  function handleNudge(event: ReactKeyboardEvent<HTMLElement>): void {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    if ((event.target as HTMLElement).closest("button,input,select,textarea,[contenteditable=true]")) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-target-id],[data-scene-id]");
    const targetId = target?.dataset.targetId ?? target?.dataset.sceneId;
    if (!target || targetId !== String(selectedId)) return;
    if (selectedId === null) return;
    const step = event.shiftKey ? 5 : 0.5;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    const alert = alerts.find((item) => item.id === selectedId);
    const widget = widgets.find((item) => widgetTarget(item) === selectedId);
    if (!isReady(selectedId) || isBusy(selectedId)) return;
    if (selectedId !== "topfi" && !alert && !widget) return;
    event.preventDefault();

    // Eine Tastenfolge ist eine Verschiebung: geschrieben (und gefragt) wird erst nach einer kurzen Ruhe.
    if (nudge.current && nudge.current.id !== selectedId) flushNudge();
    const shown = positions.find((item) => item.id === String(selectedId));
    if (!shown) return;
    const pending = nudge.current;
    if (pending) window.clearTimeout(pending.timer);
    let geometry: Geometry;
    if (alert) {
      const base = pending?.alert ?? { alert, frame: frameOf(alert) };
      const from = pending?.next ?? base.frame;
      const moved = clampSceneAlert({ ...base.frame, x: from.x + dx, y: from.y + dy });
      // `shown` is still the saved place, so the preview adds every step so far.
      geometry = { x: shown.x + moved.x - base.frame.x, y: shown.y + moved.y - base.frame.y, w: shown.w, h: shown.h };
      nudge.current = { id: alert.id, alert: base, next: moved, commit: () => commitAlert(sceneKey, base.alert, moved), timer: 0 };
    } else if (widget) {
      const base = pending?.widget ?? { widget, place: placeOf(widget) };
      const from = pending?.next ?? base.place;
      const moved = clampWidgetPlace({ ...base.place, x: from.x + dx, y: from.y + dy });
      geometry = { x: moved.x, y: moved.y, w: shown.w, h: shown.h };
      nudge.current = { id: selectedId, widget: base, next: moved, commit: () => commitWidget(sceneKey, base.widget, moved), timer: 0 };
    } else {
      const base = pending?.topfi ?? { ...topfiFrame };
      const from = pending?.next ?? base;
      const moved = clampSceneTopfi({ ...base, x: from.x + dx, y: from.y + dy });
      geometry = { x: moved.x, y: moved.y, w: shown.w, h: shown.h };
      nudge.current = { id: "topfi", topfi: base, next: moved, commit: () => commitTopfi(sceneKey, base, moved), timer: 0 };
    }
    setDragPreview({ id: String(selectedId), geometry });
    nudge.current.timer = window.setTimeout(flushNudge, NUDGE_REST_MS);
    setNudge(flushNudge);
  }

  const shared = { sceneKey, sceneSize, mainSize, alerts, widgets, selectedId, frameOf, placeOf, topfiFrame, isReady, isBusy, active,
    commitAlert, commitTopfi, commitWidget };
  return <section className="scene-view" data-scene-view aria-label="Szene" onKeyDown={handleNudge}>
    <div className="scene-view-layout">
      <div className="scene-stage-wrap">
        <SceneStage {...shared} hasTopfi={hasTopfi} media={media} background={background} onTargets={onTargets} stageTargets={stageTargets} positions={positions}
          topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl} dragPreview={dragPreview} onDragPreview={setDragPreview}
          onSelect={onSelect} onOpen={onOpen} />
      </div>
      <div className="scene-list" aria-label="Szenenplatzierungen" data-scene-list>
        <SceneValues {...shared} commitCrop={placements.commitCrop} onTakeOut={onTakeOut} />
        {children}
      </div>
    </div>
  </section>;
}
