import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { Geometry, PositionedLayer } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import { BoxSettings } from "../editor/BoxSettings";
import type { EditorAlert, EditorMedia } from "../editor/preview";
import { SceneBackgroundControl, type SceneBackground } from "../editor/SceneBackground";
import type { EditorStore } from "../editor/store";
import { copyText } from "../shell/clipboard";
import { CloseButton, closeDetailsOnEscape } from "../shell/close-details";
import "../styles/scene.css";
import { clampWidgetPlace } from "../widgets/widget-data";
import { alertFrameIn, alertGeometry, aspectOfWidget, boxGeometry, clampSceneAlert, clampSceneTopfi, widgetTarget,
  type SceneRequest, type SceneTarget, type TopfiFrame } from "./scene-geometry";
import { MAIN_SCENE, widgetInScene } from "./scene-places";
import { SceneList } from "./SceneList";
import { SceneStage, type DragPreview } from "./SceneStage";
import { SceneValues } from "./SceneValues";
import type { SceneConfig } from "./use-scene-config";
import type { ScenePlacements } from "./use-scene-placements";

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
}

const topfiVisibilityKey = "system:topfi";

/**
 * Der Editor einer Szene. Jede hat ihre eigene Instanz: Gesten, getippte Zahlen, Auswahl und Ausgeblendetes enden mit ihr.
 * Bliebe das Ausgeblendete, fehlte in der nächsten Szene etwas, das dort niemand ausgeblendet hat.
 */
export function SceneEditor(props: SceneEditorProps) {
  return <OpenScene key={props.sceneKey} {...props} />;
}

/** Kopf mit Größe und Hintergrund, dazu Bühne und Liste; hält Auswahl und Sichtbarkeit im Editor. */
function OpenScene({ store, active, request, requestLoading, sceneKey, title, sceneSize, mainSize, alerts, media, overlayUrl,
  topfiSubtitles, topfiPreviewUrl, config, placements, onSelect, onOpenAlert }: SceneEditorProps) {
  const { widgets: allWidgets, topfiScene } = placements;
  const widgets = useMemo(() => allWidgets.filter((widget) => widgetInScene(widget, sceneKey).place !== null), [allWidgets, sceneKey]);
  const hasTopfi = topfiScene === sceneKey;
  const isMain = sceneKey === MAIN_SCENE;
  const [selectedSceneId, setSelectedSceneId] = useState<SceneTarget | null>(null);
  const [visibilityState, setVisibilityState] = useState<{ alerts: readonly EditorAlert[]; widgets: readonly WidgetView[];
    hasTopfi: boolean; hiddenKeys: ReadonlySet<string> }>(() => ({ alerts, widgets, hasTopfi, hiddenKeys: new Set() }));
  /** Jedes Ziel in der Reihenfolge der Liste mit dem Schlüssel, unter dem es ausgeblendet ist. */
  const visibilityKeys = useMemo(() => new Map<SceneTarget, string>([
    ...alerts.map((alert) => [alert.id, `alert:${alert.record_id}`] as const),
    ...(hasTopfi ? [["topfi", topfiVisibilityKey] as const] : []),
    ...widgets.map((widget) => [widgetTarget(widget), `widget:${widget.record_id}`] as const)
  ]), [alerts, hasTopfi, widgets]);
  if (visibilityState.alerts !== alerts || visibilityState.widgets !== widgets || visibilityState.hasTopfi !== hasTopfi) {
    const keys = [...visibilityKeys.values()];
    let hiddenKeys = visibilityState.hiddenKeys;
    if (keys.length > 0 && keys.every((key) => hiddenKeys.has(key))) {
      const next = new Set(hiddenKeys);
      next.delete(keys[0]!);
      hiddenKeys = next;
    }
    setVisibilityState({ alerts, widgets, hasTopfi, hiddenKeys });
  }
  const [shownRequestId, setShownRequestId] = useState<number | undefined>();
  if (request && request.id !== shownRequestId) {
    setShownRequestId(request.id);
    setSelectedSceneId(request.target);
    if (typeof request.target !== "number") {
      const shownKey = visibilityKeys.get(request.target);
      setVisibilityState((current) => ({ ...current,
        hiddenKeys: new Set([...current.hiddenKeys].filter((key) => key !== shownKey)) }));
    }
  }
  const hiddenVisibilityKeys = visibilityState.hiddenKeys;
  const hiddenTargets = useMemo<ReadonlySet<SceneTarget>>(() => new Set([...visibilityKeys]
    .filter(([, key]) => hiddenVisibilityKeys.has(key)).map(([target]) => target)), [hiddenVisibilityKeys, visibilityKeys]);
  const focusedRequestId = useRef<number | undefined>(undefined);
  const waitingRequestId = useRef<number | undefined>(undefined);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sceneTargets = useMemo(() => [...visibilityKeys.keys()], [visibilityKeys]);
  const visibleTargets = useMemo(() => sceneTargets.filter((target) => !hiddenTargets.has(target)), [hiddenTargets, sceneTargets]);
  const focusedTarget = selectedSceneId !== null && visibleTargets.includes(selectedSceneId)
    ? selectedSceneId : visibleTargets[0] ?? null;

  function toggleVisibility(target: SceneTarget): void {
    const visibilityKey = visibilityKeys.get(target);
    if (!visibilityKey) return;
    if (hiddenVisibilityKeys.has(visibilityKey)) {
      setVisibilityState((current) => ({ ...current,
        hiddenKeys: new Set([...current.hiddenKeys].filter((item) => item !== visibilityKey)) }));
      return;
    }
    if (visibleTargets.length <= 1) return;
    setVisibilityState((current) => ({ ...current, hiddenKeys: new Set([...current.hiddenKeys, visibilityKey]) }));
    if (focusedTarget === target) {
      const start = sceneTargets.indexOf(target);
      const next = [...sceneTargets.slice(start + 1), ...sceneTargets.slice(0, start)]
        .find((item) => item !== target && !hiddenTargets.has(item));
      if (next !== undefined) setSelectedSceneId(next);
    }
  }

  useEffect(() => {
    if (!active || !request || typeof request.target === "number" || focusedRequestId.current === request.id) return;
    // Solange das Ziel lädt, hält die Überschrift den Fokus. Steht er danach woanders, bleibt er dort.
    const isTaken = waitingRequestId.current === request.id && document.activeElement !== headingRef.current;
    if (requestLoading) waitingRequestId.current = request.id;
    if (!requestLoading || isTaken) focusedRequestId.current = request.id;
    if (isTaken) return;
    const frame = document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${request.target}"]`);
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]");
    if (stage) scrollToStage(stage);
    const locked = !frame || frame.getAttribute("aria-disabled") === "true";
    (locked ? headingRef.current : frame)?.focus({ preventScroll: true });
  }, [active, request, requestLoading]);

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
      selectedId={focusedTarget} hiddenTargets={hiddenTargets} visibleTargetCount={visibleTargets.length}
      topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl}
      onSelect={(target) => {
        onSelect();
        if (!hiddenTargets.has(target)) setSelectedSceneId(target);
      }} onToggleVisibility={toggleVisibility}
      onShowAll={() => setVisibilityState((current) => ({ ...current, hiddenKeys: new Set() }))}
      onShowOnly={(only) => setVisibilityState((current) => ({ ...current, hiddenKeys: new Set([...visibilityKeys]
        .filter(([target]) => target !== only).map(([, key]) => key)) }))}
      onOpen={onOpenAlert} />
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
  hiddenTargets: ReadonlySet<SceneTarget>;
  visibleTargetCount: number;
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  onSelect: (target: SceneTarget) => void;
  onToggleVisibility: (target: SceneTarget) => void;
  onShowAll: () => void;
  onShowOnly: (target: SceneTarget) => void;
  onOpen: (alert: EditorAlert) => void;
}

/** So lange müssen die Pfeiltasten ruhen, bis eine Verschiebung geschrieben wird. */
const NUDGE_REST_MS = 600;

/** Bühne und Seitenspalte mit gemeinsamen Pfeiltasten. Eigene Komponente, damit eine Geste den Kopf nicht neu zeichnet. */
function SceneWorkspace({ sceneKey, sceneSize, mainSize, alerts, widgets, hasTopfi, media, background, active, placements, selectedId,
  hiddenTargets, visibleTargetCount, topfiSubtitles, topfiPreviewUrl, onSelect, onToggleVisibility, onShowAll, onShowOnly,
  onOpen }: SceneWorkspaceProps) {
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
    ...alerts.filter((alert) => !hiddenTargets.has(alert.id))
      .map((alert) => ({ id: String(alert.id), ...alertGeometry(frameOf(alert), sceneSize) })),
    ...(hasTopfi && !hiddenTargets.has("topfi") ? [{ id: "topfi", ...boxGeometry(topfiFrame, 1, sceneSize) }] : []),
    ...widgets.filter((widget) => !hiddenTargets.has(widgetTarget(widget)))
      .map((widget) => ({ id: widgetTarget(widget), ...boxGeometry(placeOf(widget), aspectOfWidget(widget), sceneSize) }))
  ], [alerts, frameOf, hasTopfi, hiddenTargets, placeOf, sceneSize, topfiFrame, widgets]);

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
    if (selectedId !== "topfi" && ((!alert && !widget) || hiddenTargets.has(selectedId))) return;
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
        <SceneStage {...shared} hasTopfi={hasTopfi} media={media} background={background} hiddenTargets={hiddenTargets} positions={positions}
          topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl} dragPreview={dragPreview} onDragPreview={setDragPreview}
          onSelect={onSelect} onOpen={onOpen} />
      </div>
      <div className="scene-list" aria-label="Szenenplatzierungen">
        <SceneValues {...shared} commitCrop={placements.commitCrop} />
        <SceneList alerts={alerts} hasTopfi={hasTopfi} widgets={widgets} selectedId={selectedId} hiddenTargets={hiddenTargets}
          visibleTargetCount={visibleTargetCount} isReady={isReady} isBusy={isBusy} onSelect={onSelect} onOpen={onOpen}
          onToggleVisibility={onToggleVisibility} onShowAll={onShowAll} onShowOnly={onShowOnly} />
      </div>
    </div>
  </section>;
}
