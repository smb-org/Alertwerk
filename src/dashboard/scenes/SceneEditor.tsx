import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import type { PositionedLayer } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import type { OverlayInfo } from "../../shared/overlays";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import { arrowStep } from "../editor/layer-actions";
import type { EditorAlert, EditorMedia } from "../editor/preview";
import { SceneBackgroundControl, type SceneBackground } from "../editor/SceneBackground";
import { CloseButton, closeDetailsOnEscape } from "../shell/close-details";
import { toast } from "../shell/toast";
import "../styles/scene.css";
import { clampWidgetPlace } from "../widgets/widget-data";
import { alertFrameIn, alertGeometry, aspectOfWidget, boxGeometry, clampSceneTopfi, widgetTarget,
  type SceneRequest, type SceneTarget, type TopfiFrame } from "./scene-geometry";
import { MAIN_SCENE, neighbourOf, widgetInScene } from "./scene-places";
import { movePlaces, selectionText, toggleAlert, type SceneSelection } from "./scene-selection";
import { inSceneText } from "./scene-texts";
import { SceneGroup } from "./SceneGroup";
import { SceneHead } from "./SceneHead";
import { SceneList } from "./SceneList";
import { SceneSize } from "./SceneSize";
import { SceneStage, type DragPreview } from "./SceneStage";
import { SceneValues } from "./SceneValues";
import type { SceneConfig, SceneSizeControl } from "./use-scene-config";
import type { AlertMove, ScenePlacements } from "./use-scene-placements";
import { isAlertOn, isSwitching, isWidgetOn } from "./use-scene-switches";

export interface SceneEditorProps {
  channelId: string;
  /** Rolle im Kanal: Neue Adresse und Löschen haben nur Owner und Admin. */
  role: string;
  /** Die gezeigte Szene aus der Liste; fehlt nur bei der ersten, solange die Liste nicht geladen ist. */
  info?: OverlayInfo;
  active: boolean;
  request?: SceneRequest;
  /** Ob noch offen ist, wann und ob das verlangte Ziel bereit wird. */
  requestLoading: boolean;
  /** Schlüssel der gezeigten Szene. */
  sceneKey: string;
  /** Ihre Größe: Bühne und Höhe der Rahmen. */
  sceneSize: CanvasSize;
  /** Größe der ersten Szene: die Leinwand jedes Alerts ohne eigenen Rahmen, in jeder Szene. */
  mainSize: CanvasSize;
  alerts: readonly EditorAlert[];
  media: readonly EditorMedia[];
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  config: SceneConfig;
  /** Größe der gezeigten Szene samt Entwurf. */
  size: SceneSizeControl;
  placements: ScenePlacements;
  onSelect: () => void;
  onOpenList: () => void;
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

/** Kopf, Größe und Hintergrund, dazu Bühne und Liste; hält die Auswahl und was die Bühne zeigt. */
function OpenScene({ channelId, role, info, active, request, requestLoading, sceneKey, sceneSize, mainSize, alerts, media,
  topfiSubtitles, topfiPreviewUrl, config, size, placements, onSelect, onOpenList, onOpenAlert,
  onOpenTopfiSettings }: SceneEditorProps) {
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

  const [selected, setSelected] = useState<SceneSelection>([]);
  const [picksSeveral, setPicksSeveral] = useState(false);
  /** Wird gewählt, sobald es in der Szene liegt. */
  const [coming, setComing] = useState<SceneTarget | null>(null);
  /** Zählt hoch, wenn der Fokus auf die gewählte Zeile soll. */
  const [landing, setLanding] = useState(0);
  const [isSolo, setIsSolo] = useState(false);
  const [shownRequestId, setShownRequestId] = useState<number | undefined>();
  const [seenTargets, setSeenTargets] = useState(targets);
  const here = useMemo(() => selected.filter((target) => targets.includes(target)), [selected, targets]);
  // Ohne Auswahl der erste Alert, der hier läuft, dann Topfi, dann ein Widget. Ist alles aus: das Erste.
  const byPriority = [...alerts.map(({ id }) => id), ...(hasTopfi ? ["topfi" as const] : []), ...widgets.map(widgetTarget)];
  const first = byPriority.find((target) => onTargets.has(target)) ?? byPriority[0] ?? null;
  const selectedId = here.at(-1) ?? first;
  const selection = useMemo<SceneSelection>(() => here.length > 0 ? here : first === null ? [] : [first], [first, here]);
  if (seenTargets !== targets) setSeenTargets(targets);
  if (request && request.id !== shownRequestId) {
    setShownRequestId(request.id);
    setComing(null);
    setPicksSeveral(false);
    setSelected([request.target]);
  } else if (coming !== null && targets.includes(coming)) {
    setComing(null);
    setSelected([coming]);
    setLanding((count) => count + 1);
  } else if (settled && here.length > 0 && here.length < selected.length) {
    setSelected(here);
  } else if (settled && here.length === 0) {
    // Einmal gewählt bleibt gewählt: Sonst spränge die Auswahl, sobald irgendwo geschaltet wird.
    const last = selected.at(-1);
    const next = (last === undefined ? null : neighbourOf(seenTargets, last, targets)) ?? first;
    if (next !== null) setSelected([next]);
  }
  /** Eingeschaltetes und das Gewählte; mit „nur diesen“ allein das Gewählte. Beides ändert nichts am Stream. */
  const stageTargets = useMemo<ReadonlySet<SceneTarget>>(() => new Set([...(isSolo ? [] : onTargets), ...selection]),
    [isSolo, onTargets, selection]);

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
    setSelected([target]);
  }

  function toggle(alertId: number): void {
    onSelect();
    setComing(null);
    setSelected(toggleAlert(selection, alertId));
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

  return <div className="scene-overview" data-scene-overview>
    <SceneHead channelId={channelId} sceneKey={sceneKey} info={info} isOwner={role === "owner" || role === "admin"} active={active}
      hasTopfi={hasTopfi} settle={placements.settle} headingRef={headingRef} onOpenList={onOpenList}
      onRenamed={size.renamed} />
    {active && <div className="scene-toolbar" data-scene-toolbar>
      <div className="scene-toolbar-box-row">
        <SceneSize size={size} onReload={() => { void config.reload(); }} reloading={config.reloading} />
      </div>
      <div className="scene-toolbar-background-row">
        <SceneBackgroundControl value={config.background ?? { kind: "checker" }} media={media}
          label={isMain ? undefined : "Hintergrund (alle Szenen)"}
          disabled={config.backgroundPending} onChange={(value) => { void config.changeBackground(value); }} />
      </div>
      <div className="scene-toolbar-actions-row">
        <details className="scene-help" data-scene-help onKeyDown={closeDetailsOnEscape}>
          <summary className="float-trigger" aria-label="Hilfe zur Szenenplatzierung">?</summary>
          <div className="scene-help-popover float">
            <CloseButton />
            <h3 className="float-title">Platzieren</h3>
            <p>Ziehen platziert ein Element. An den Ecken kannst du es skalieren.</p>
            <p>Doppelklick öffnet den Alert-Editor. „Öffnen“ tut dasselbe.</p>
            <p>Umschalt-Klick nimmt Alerts dazu oder heraus.</p>
            <p>Alt+Klick wechselt den Fokus zwischen überlappenden Zielen.</p>
            <p>Alt beim Ziehen deaktiviert das Einrasten.</p>
          </div>
        </details>
      </div>
    </div>}
    <div className="scene-placement-status" role="status" aria-live="polite"
      data-scene-placement-ready={String(placements.ready)}>
      {placements.message ?? (size.obsSize ? <span data-scene-obs-note>Danach in OBS die Quelle auf {size.obsSize.w} × {size.obsSize.h} stellen.</span>
        : <span className="sr-only">Alle Szenenplatzierungen geladen.</span>)}
      {placements.failed && <button type="button" className="btn-small" disabled={placements.retrying}
        onClick={() => { void placements.retry(); }}>Erneut laden</button>}
    </div>
    <SceneWorkspace sceneKey={sceneKey} sceneSize={sceneSize} mainSize={mainSize} alerts={alerts} widgets={widgets}
      hasTopfi={hasTopfi} media={media} background={config.background} active={active} placements={placements}
      selectedId={selectedId} selection={selection} picksSeveral={picksSeveral} onTargets={onTargets} stageTargets={stageTargets}
      topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl} onSelect={select} onToggle={toggle} onOpen={onOpenAlert} onTakeOut={takeOut}>
      <SceneList key={shownRequestId} sceneKey={sceneKey} scenes={scenes} alerts={alerts} widgets={allWidgets} topfiScene={topfiScene}
        selectedId={selectedId} selection={selection} picksSeveral={picksSeveral} onTargets={onTargets} isSolo={isSolo} placements={placements}
        onSelect={select} onToggle={toggle} onPicksSeveral={setPicksSeveral} onOpen={onOpenAlert}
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
  /** Das zuletzt Gewählte. */
  selectedId: SceneTarget | null;
  selection: SceneSelection;
  picksSeveral: boolean;
  /** Was in dieser Szene an ist. */
  onTargets: ReadonlySet<SceneTarget>;
  /** Was die Bühne zeigt, immer samt dem Gewählten. */
  stageTargets: ReadonlySet<SceneTarget>;
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  onSelect: (target: SceneTarget) => void;
  onToggle: (alertId: number) => void;
  onOpen: (alert: EditorAlert) => void;
  onTakeOut: (widget: WidgetView) => void;
  /** Die Liste unter den Zahlenfeldern. */
  children: ReactNode;
}

/** So lange müssen die Pfeiltasten ruhen, bis eine Verschiebung geschrieben wird. */
const NUDGE_REST_MS = 600;

/** Bühne und Seitenspalte mit gemeinsamen Pfeiltasten. Eigene Komponente, damit eine Geste den Kopf nicht neu zeichnet. */
function SceneWorkspace({ sceneKey, sceneSize, mainSize, alerts, widgets, hasTopfi, media, background, active, placements, selectedId,
  selection, picksSeveral, onTargets, stageTargets, topfiSubtitles, topfiPreviewUrl, onSelect, onToggle, onOpen, onTakeOut, children }: SceneWorkspaceProps) {
  const { topfiFrame, pendingFrames, pendingWidgetPlace, ready, topfiReady, widgetsReady, busyAlertIds, topfiBusy, widgetsBusy,
    setNudge, hasScene, placementsOf, switches, commitAlerts, commitTopfi, commitWidget } = placements;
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

  const chosenAlerts = alerts.filter(({ id }) => selection.includes(id));
  const nudge = useRef<{ key: string; alerts?: AlertMove[]; topfi?: TopfiFrame; widget?: { widget: WidgetView; place: WidgetPlace };
    /** Der bisher erreichte Platz, bei Alerts je einer. */
    next: WidgetPlace[]; commit: () => unknown; timer: number } | null>(null);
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

  function handleKey(event: ReactKeyboardEvent<HTMLElement>): void {
    if ((event.target as HTMLElement).closest("input,select,textarea,[contenteditable=true]")) return;
    // Während die Maus zieht, gehört die Auswahl dem Zug.
    if (event.key === "Escape" && selection.length > 1 && selectedId !== null && (dragPreview === null || nudge.current)) onSelect(selectedId);
    const step = arrowStep(event);
    if (step && !(event.target as HTMLElement).closest("button")) handleNudge(event, step);
  }

  function handleNudge(event: ReactKeyboardEvent<HTMLElement>, { dx, dy }: { dx: number; dy: number }): void {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-target-id],[data-scene-id]");
    const targetId = target?.dataset.targetId ?? target?.dataset.sceneId;
    if (selectedId === null || !selection.some((item) => String(item) === targetId)) return;
    const widget = widgets.find((item) => widgetTarget(item) === selectedId);
    if (!selection.every(isReady) || selection.some(isBusy)) return;
    if (selectedId !== "topfi" && chosenAlerts.length === 0 && !widget) return;
    event.preventDefault();

    // Eine Tastenfolge ist eine Verschiebung: geschrieben (und gefragt) wird erst nach einer kurzen Ruhe.
    const key = selection.map(String).sort().join(" ");
    if (nudge.current && nudge.current.key !== key) {
      flushNudge();
      // War einer der Gewählten daran beteiligt, wird er jetzt geschrieben und hat gleich eine neue Revision.
      if (selection.some((item) => typeof item === "number" && placementsOf(item).length > 0)) return;
    }
    const pending = nudge.current;
    if (pending) window.clearTimeout(pending.timer);
    if (chosenAlerts.length > 0) {
      const base = pending?.alerts ?? chosenAlerts.map((alert) => {
        const { x, y, sw } = frameOf(alert);
        return { start: alert, place: { x, y, sw } };
      });
      const next = movePlaces(pending?.next ?? base.map(({ place }) => place), dx, dy);
      nudge.current = { key, alerts: base, next, timer: 0,
        commit: () => commitAlerts(sceneKey, base.map(({ start }, index) => ({ start, place: next[index]! }))) };
    } else if (widget) {
      const base = pending?.widget ?? { widget, place: placeOf(widget) };
      const from = pending?.next[0] ?? base.place;
      const moved = clampWidgetPlace({ ...base.place, x: from.x + dx, y: from.y + dy });
      nudge.current = { key, widget: base, next: [moved], commit: () => commitWidget(sceneKey, base.widget, moved), timer: 0 };
    } else {
      const base = pending?.topfi ?? { ...topfiFrame };
      const from = pending?.next[0] ?? base;
      const moved = clampSceneTopfi({ ...base, x: from.x + dx, y: from.y + dy });
      nudge.current = { key, topfi: base, next: [moved], commit: () => commitTopfi(sceneKey, base, moved), timer: 0 };
    }
    const { alerts: moving, next } = nudge.current;
    setDragPreview(new Map(next.flatMap(({ x, y }, index) => {
      const id = moving ? String(moving[index]!.start.id) : String(selectedId);
      const shown = positions.find((item) => item.id === id);
      return shown ? [[id, { x, y, w: shown.w, h: shown.h }] as const] : [];
    })));
    nudge.current.timer = window.setTimeout(flushNudge, NUDGE_REST_MS);
    setNudge(flushNudge);
  }

  const shared = { sceneKey, sceneSize, mainSize, alerts, widgets, selectedId, frameOf, placeOf, topfiFrame, isReady, isBusy, active,
    commitAlerts, commitTopfi, commitWidget };
  return <section className="scene-view" data-scene-view aria-label="Szene" onKeyDown={handleKey}>
    <div className="scene-view-layout">
      <div className="scene-stage-wrap">
        <SceneStage {...shared} selection={selection} picksSeveral={picksSeveral} hasTopfi={hasTopfi} media={media} background={background} onTargets={onTargets} stageTargets={stageTargets} positions={positions}
          topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl} dragPreview={dragPreview} onDragPreview={setDragPreview}
          onSelect={onSelect} onToggle={onToggle} onOpen={onOpen} />
      </div>
      <div className="scene-list" aria-label="Szenenplatzierungen" data-scene-list>
        {chosenAlerts.length > 1
          ? <SceneGroup alerts={chosenAlerts} onTargets={onTargets} inScene={inSceneText(sceneKey, placements.scenes)}
            isBusy={chosenAlerts.some((alert) => isSwitching(switches.wanted, sceneKey, alert))}
            onSwitch={(on) => switches.switchAlerts(sceneKey, chosenAlerts, on)} />
          : <SceneValues {...shared} commitCrop={placements.commitCrop} onTakeOut={onTakeOut} />}
        {/* Steht immer da: Sonst hört ein Vorleser die erste Zahl nicht. */}
        <p className="sr-only" aria-live="polite" data-selection-count>
          {chosenAlerts.length > 1 || (picksSeveral && chosenAlerts.length > 0) ? selectionText(chosenAlerts.length) : ""}</p>
        {children}
      </div>
    </div>
  </section>;
}
