import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import type { PositionedLayer } from "../../editor";
import type { AlertFrame } from "../../shared/types";
import type { OverlayInfo } from "../../shared/overlays";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import { arrowStep } from "../editor/layer-actions";
import type { EditorAlert, EditorMedia } from "../editor/preview";
import { SceneBackgroundControl, type SceneBackground } from "../editor/SceneBackground";
import { CloseButton, closeDetailsOnEscape } from "../shell/close-details";
import { toast } from "../shell/toast";
import { widgetGoneText } from "../widgets/widget-texts";
import "../styles/scene.css";
import { alertFrameIn, alertGeometry, aspectOfWidget, boxGeometry, widgetTarget,
  type SceneRequest, type SceneTarget } from "./scene-geometry";
import { alertInScene, MAIN_SCENE, neighbourOf, sceneOfTopfi, widgetInScene } from "./scene-places";
import { movePlaces, selectionText, toggleAlert, type SceneSelection } from "./scene-selection";
import { takenOutElements } from "./scene-draft";
import { inSceneText, takenOutText } from "./scene-texts";
import { SceneConflicts } from "./SceneConflicts";
import { SceneGroup } from "./SceneGroup";
import { SceneHead } from "./SceneHead";
import { SceneList } from "./SceneList";
import { SceneSize } from "./SceneSize";
import { SceneStage, type DragPreview } from "./SceneStage";
import { SceneValues } from "./SceneValues";
import type { SceneConfig } from "./use-scene-config";
import type { SceneEdits } from "./use-scene-draft";

export interface SceneEditorProps {
  channelId: string;
  /** Rolle im Kanal: Eine neue Adresse geben nur Owner und Admin. */
  role: string;
  /** Die gezeigte Szene aus der Liste; fehlt nur bei der ersten, solange die Liste nicht geladen ist. */
  info?: OverlayInfo;
  active: boolean;
  request?: SceneRequest;
  /** Ob noch offen ist, wann und ob das verlangte Ziel bereit wird. */
  requestLoading: boolean;
  /** Schlüssel der gezeigten Szene. */
  sceneKey: string;
  /** Alle Alerts mit dem Entwurf darüber, dazu die Regeln, die sie benutzen. */
  alerts: readonly EditorAlert[];
  media: readonly EditorMedia[];
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  config: SceneConfig;
  edits: SceneEdits;
  onOpenList: () => void;
  onOpenAlert: (alert: EditorAlert) => void;
  /** „Widgets“ mit diesem Widget. */
  onOpenWidget: (id: number) => void;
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

/** Schon ausgeführte „Hinzufügen zu“. Außerhalb der Komponente: Ein neu aufgebauter Editor wiederholt keines. */
const addedRequests = new WeakSet<SceneRequest>();

/** Kopf, Größe und Hintergrund, dazu Bühne und Liste; hält die Auswahl und was die Bühne zeigt. */
function OpenScene({ channelId, role, info, active, request, requestLoading, sceneKey, alerts: allAlerts, media, topfiSubtitles,
  topfiPreviewUrl, config, edits, onOpenList, onOpenAlert, onOpenWidget,
  onOpenTopfiSettings }: SceneEditorProps) {
  const { widgets: allWidgets, topfiScene, scenes, settled, isLocked, obsSize, message, remedy } = edits;
  const widgets = useMemo(() => allWidgets.filter((widget) => widgetInScene(widget, sceneKey).place !== null), [allWidgets, sceneKey]);
  const alerts = useMemo(() => allAlerts.filter((alert) => alertInScene(alert, sceneKey).isPlaced), [allAlerts, sceneKey]);
  const hasTopfi = topfiScene === sceneKey;
  const isMain = sceneKey === MAIN_SCENE;
  /** Jedes Ziel in der Reihenfolge der Liste. */
  const targets = useMemo<readonly SceneTarget[]>(() => [...widgets.map(widgetTarget), ...(hasTopfi ? ["topfi" as const] : []),
    ...alerts.map(({ id }) => id)], [alerts, hasTopfi, widgets]);
  /** Was in dieser Szene an ist. Topfi hat keinen Schalter. */
  const onTargets = useMemo<ReadonlySet<SceneTarget>>(() => new Set<SceneTarget>([
    ...alerts.filter((alert) => alertInScene(alert, sceneKey).on).map(({ id }) => id),
    ...(hasTopfi ? ["topfi" as const] : []),
    ...widgets.filter((widget) => widgetInScene(widget, sceneKey).shown).map(widgetTarget)
  ]), [alerts, hasTopfi, sceneKey, widgets]);

  const [selected, setSelected] = useState<SceneSelection>([]);
  const [picksSeveral, setPicksSeveral] = useState(false);
  /** Wird gewählt, sobald es in der Szene liegt; mit `add` nur, wenn die Nummer noch dieses Widget meint. */
  const [coming, setComing] = useState<{ target: SceneTarget; add?: string } | null>(null);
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
  const recordOf = (target: SceneTarget): string | undefined =>
    allWidgets.find((widget) => widgetTarget(widget) === target)?.record_id;
  /** „Hinzufügen zu“, aber die Nummer meint nicht mehr das Widget, das beim Klick zu sehen war. */
  const isRefused = request?.add !== undefined && !requestLoading && recordOf(request.target) !== request.add;
  if (request && request.id !== shownRequestId) {
    setShownRequestId(request.id);
    setComing(request.add === undefined ? null : { target: request.target, add: request.add });
    setPicksSeveral(false);
    // Ein hinzuzufügendes Widget wird erst gewählt, wenn es in der Szene liegt und noch dasselbe ist.
    setSelected(request.add === undefined ? [request.target] : []);
  } else if (coming !== null && targets.includes(coming.target)) {
    setComing(null);
    if (coming.add === undefined || recordOf(coming.target) === coming.add) {
      setSelected([coming.target]);
      setLanding((count) => count + 1);
    }
  } else if (!edits.isPeeking && settled && here.length > 0 && here.length < selected.length) {
    setSelected(here);
    // Der gespeicherte Stand ist nur ein Blick: Die Auswahl des Entwurfs bleibt dabei stehen.
  } else if (!edits.isPeeking && settled && here.length === 0) {
    // Einmal gewählt bleibt gewählt: Sonst spränge die Auswahl, sobald irgendwo geschaltet wird.
    const last = selected.at(-1);
    const next = (last === undefined ? null : neighbourOf(seenTargets, last, targets)) ?? first;
    if (next !== null) setSelected([next]);
  }
  /** Eingeschaltetes und das Gewählte; mit „nur diesen“ allein das Gewählte. Beides ändert nichts am Stream. */
  const stageTargets = useMemo<ReadonlySet<SceneTarget>>(() => new Set([...(isSolo ? [] : onTargets), ...selection]),
    [isSolo, onTargets, selection]);

  /** Das verlangte Widget liegt noch nicht in der Szene, kommt aber dazu. */
  const isAwaitingAdd = request?.add !== undefined && !isRefused && !targets.includes(request.target);
  const { isReady, putWidget } = edits;
  useEffect(() => {
    if (!active || request?.add === undefined || request.scene !== sceneKey || addedRequests.has(request)) return;
    if (isRefused) {
      addedRequests.add(request);
      toast(widgetGoneText, "hint");
      return;
    }
    const widget = allWidgets.find((item) => widgetTarget(item) === request.target);
    if (!widget || !isReady(request.target)) return;
    addedRequests.add(request);
    // Liegt es inzwischen doch hier, ändert das nichts.
    putWidget(widget, true);
  }, [active, allWidgets, isReady, isRefused, putWidget, request, sceneKey]);

  const focusedRequestId = useRef<number | undefined>(undefined);
  const waitingRequestId = useRef<number | undefined>(undefined);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!active || !request || focusedRequestId.current === request.id) return;
    if (typeof request.target === "number") {
      // Ein Alert ist in der Liste gewählt. Der Fokus geht auf seine Zeile, ob er in dieser Szene liegt oder nicht.
      if (requestLoading) return;
      focusedRequestId.current = request.id;
      if (!focusAwayRow(request.target)) {
        document.querySelector<HTMLElement>(`[data-scene-list] .scene-list-row[data-target-id="${request.target}"]`)?.focus();
      }
      return;
    }
    // Abgelehnt: Der Fokus bleibt, wo er ist.
    if (isRefused) { focusedRequestId.current = request.id; return; }
    // Solange das Ziel lädt, hält die Überschrift den Fokus. Steht er danach woanders, bleibt er dort.
    const isTaken = waitingRequestId.current === request.id && document.activeElement !== headingRef.current;
    const isWaiting = requestLoading || isAwaitingAdd;
    if (isWaiting) waitingRequestId.current = request.id;
    if (!isWaiting || isTaken) focusedRequestId.current = request.id;
    if (isTaken) return;
    // Nicht auf die Zeile unter „Nicht in dieser Szene“: Von dort verschwindet es gleich.
    if (isAwaitingAdd) { headingRef.current?.focus({ preventScroll: true }); return; }
    const frame = document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${request.target}"]`);
    if (!frame && focusAwayRow(request.target)) return;
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]");
    if (stage) scrollToStage(stage);
    const locked = !frame || frame.getAttribute("aria-disabled") === "true";
    (locked ? headingRef.current : frame)?.focus({ preventScroll: true });
  }, [active, isAwaitingAdd, isRefused, request, requestLoading]);

  useEffect(() => {
    if (landing === 0) return;
    // Nur, wenn der gedrückte Knopf weg ist oder jetzt einem anderen Widget gilt; sonst ist der Fokus schon weiter.
    const at = document.activeElement;
    if (at && at !== document.body && !at.matches("[data-scene-take-out]")) return;
    const list = document.querySelector<HTMLElement>("[data-scene-list]");
    (list?.querySelector<HTMLElement>(".scene-list-row[aria-current]") ?? list?.querySelector<HTMLElement>("input[type=search]"))?.focus();
  }, [landing]);

  function select(target: SceneTarget): void {
    setComing(null);
    setSelected([target]);
  }

  function toggle(alertId: number): void {
    setComing(null);
    setSelected(toggleAlert(selection, alertId));
  }

  function addWidget(widget: WidgetView): void {
    edits.putWidget(widget, true);
    setComing({ target: widgetTarget(widget) });
  }

  function addAlert(alert: EditorAlert): void {
    edits.putAlert(alert, true);
    setComing({ target: alert.id });
  }

  function takeOut(target: SceneTarget): void {
    const alert = alerts.find(({ id }) => id === target);
    const widget = widgets.find((item) => widgetTarget(item) === target);
    if (alert) edits.putAlert(alert, false);
    else if (widget) edits.putWidget(widget, false);
    setLanding((count) => count + 1);
  }

  /** Mit der Entscheidung verschwinden ihre Knöpfe. */
  function decide(run: () => void): void {
    run();
    setLanding((count) => count + 1);
  }

  const takenOut = edits.isPeeking ? [] : takenOutElements(edits.draft, edits.saved);
  const note = message ?? (takenOut.length > 0 ? `${takenOutText(takenOut)} Deine Änderung ist nicht gespeichert.` : undefined) ?? (edits.isPeeking ? "Das ist der gespeicherte Stand."
    : edits.isDirty ? "Noch nicht gespeichert: Im Stream gilt der alte Stand." : undefined);

  return <div className="scene-overview" data-scene-overview data-peek={edits.isPeeking ? "" : undefined}>
    <SceneHead channelId={channelId} sceneKey={sceneKey} info={info} isOwner={role === "owner" || role === "admin"} active={active}
      hasTopfi={sceneOfTopfi(edits.saved.scenes) === sceneKey} hasFurtherScenes={(scenes?.length ?? 0) > 1} isLocked={edits.isBusy} headingRef={headingRef} onOpenList={onOpenList} />
    {active && <div className="scene-toolbar" data-scene-toolbar>
      <div className="scene-toolbar-box-row">
        <SceneSize key={edits.discards} size={edits.sceneSize} isDisabled={isLocked || !edits.hasSize} onChange={edits.resize} />
      </div>
      <div className="scene-toolbar-background-row">
        <SceneBackgroundControl value={config.background ?? { kind: "checker" }} media={media}
          label={isMain ? undefined : "Hintergrund (alle Szenen)"}
          disabled={edits.isBusy || config.backgroundPending} onChange={(value) => { void config.changeBackground(value); }} />
      </div>
      <div className="scene-toolbar-actions-row">
        <button type="button" className="scene-show-saved" data-scene-show-saved aria-pressed={edits.isPeeking} disabled={!edits.isDirty}
          onClick={() => edits.showSaved(!edits.isPeeking)}>Gespeicherten Stand zeigen</button>
        <details className="scene-help" data-scene-help onKeyDown={closeDetailsOnEscape}>
          <summary className="float-trigger" aria-label="Hilfe zur Szenenplatzierung">?</summary>
          <div className="scene-help-popover float">
            <CloseButton />
            <h3 className="float-title">Platzieren</h3>
            <p>Änderungen gelten erst nach „Speichern“.</p>
            <p>Ziehen platziert ein Element. An den Ecken kannst du es skalieren.</p>
            <p>Doppelklick öffnet den Alert-Editor. „Öffnen“ tut dasselbe.</p>
            <p>Doppelklick oder Stift öffnen die Einstellungen eines Widgets.</p>
            <p>Umschalt-Klick nimmt Alerts dazu oder heraus.</p>
            <p>Alt+Klick wechselt den Fokus zwischen überlappenden Zielen.</p>
            <p>Alt beim Ziehen deaktiviert das Einrasten.</p>
          </div>
        </details>
      </div>
    </div>}
    <div className="scene-placement-status" role="status" aria-live="polite"
      data-scene-placement-ready={String(edits.ready && !isLocked)}>
      {note}
      {!message && obsSize && <span data-scene-obs-note>Danach in OBS die Quelle auf {obsSize.w} × {obsSize.h} stellen.</span>}
      {!note && !obsSize && <span className="sr-only">Alle Szenenplatzierungen geladen.</span>}
      {remedy && <button type="button" className="btn-small" disabled={remedy.isRunning} onClick={remedy.run}>{remedy.label}</button>}
    </div>
    {edits.conflicts.length > 0 && <SceneConflicts conflicts={edits.conflicts} nameOf={(key) => scenes?.find((scene) => scene.key === key)?.name}
      onKeep={() => decide(edits.keepMine)} onTake={() => decide(edits.takeTheirs)} />}
    <SceneWorkspace sceneKey={sceneKey} alerts={alerts} widgets={widgets}
      hasTopfi={hasTopfi} media={media} background={config.background} active={active} edits={edits}
      selectedId={selectedId} selection={selection} picksSeveral={picksSeveral} onTargets={onTargets} stageTargets={stageTargets}
      topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl} onSelect={select} onToggle={toggle} onOpen={onOpenAlert} onOpenWidget={onOpenWidget} onTakeOut={takeOut}>
      <SceneList key={shownRequestId} sceneKey={sceneKey} scenes={scenes} alerts={allAlerts} widgets={allWidgets} topfiScene={topfiScene}
        selectedId={selectedId} selection={selection} picksSeveral={picksSeveral} onTargets={onTargets} isSolo={isSolo} edits={edits}
        onSelect={select} onToggle={toggle} onPicksSeveral={setPicksSeveral} onOpen={onOpenAlert} onOpenWidget={onOpenWidget}
        onSolo={setIsSolo} onAddWidget={addWidget} onAddAlert={addAlert} onOpenTopfiSettings={onOpenTopfiSettings}
        onBringTopfi={() => { edits.bringTopfi(); setComing({ target: "topfi" }); }} />
    </SceneWorkspace>
  </div>;
}

/** Es liegt nicht in dieser Szene: Der Fokus geht auf seine Zeile, nicht auf ihren Knopf. `false`, wenn es keine hat. */
function focusAwayRow(target: SceneTarget): boolean {
  const away = document.querySelector<HTMLElement>(`[data-away-id="${String(target)}"]`);
  away?.scrollIntoView({ block: "center" });
  away?.focus({ preventScroll: true });
  return away !== null;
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
  /** Nur die Alerts und Widgets, die in dieser Szene liegen. */
  alerts: readonly EditorAlert[];
  widgets: readonly WidgetView[];
  hasTopfi: boolean;
  media: readonly EditorMedia[];
  background?: SceneBackground;
  active: boolean;
  edits: SceneEdits;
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
  onOpenWidget: (id: number) => void;
  onTakeOut: (target: SceneTarget) => void;
  /** Die Liste unter den Zahlenfeldern. */
  children: ReactNode;
}

/** Bühne und Seitenspalte mit gemeinsamen Pfeiltasten. Eigene Komponente, damit eine Geste den Kopf nicht neu zeichnet. */
function SceneWorkspace({ sceneKey, alerts, widgets, hasTopfi, media, background, active, edits, selectedId,
  selection, picksSeveral, onTargets, stageTargets, topfiSubtitles, topfiPreviewUrl, onSelect, onToggle, onOpen, onOpenWidget, onTakeOut, children }: SceneWorkspaceProps) {
  const { sceneSize, mainSize, topfiFrame, isReady, isLocked, hold, place } = edits;
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);

  const frameOf = useCallback((alert: EditorAlert): AlertFrame => alertFrameIn(alert, sceneKey, mainSize), [mainSize, sceneKey]);
  const placeOf = useCallback((widget: WidgetView): WidgetPlace => widgetInScene(widget, sceneKey).place ?? widget.place, [sceneKey]);
  const positions = useMemo((): PositionedLayer[] => [
    ...alerts.filter((alert) => stageTargets.has(alert.id))
      .map((alert) => ({ id: String(alert.id), ...alertGeometry(frameOf(alert), sceneSize) })),
    ...(hasTopfi && stageTargets.has("topfi") ? [{ id: "topfi", ...boxGeometry(topfiFrame, 1, sceneSize) }] : []),
    ...widgets.filter((widget) => stageTargets.has(widgetTarget(widget)))
      .map((widget) => ({ id: widgetTarget(widget), ...boxGeometry(placeOf(widget), aspectOfWidget(widget), sceneSize) }))
  ], [alerts, frameOf, hasTopfi, placeOf, sceneSize, stageTargets, topfiFrame, widgets]);

  const chosenAlerts = alerts.filter(({ id }) => selection.includes(id));
  function handleKey(event: ReactKeyboardEvent<HTMLElement>): void {
    if ((event.target as HTMLElement).closest("input,select,textarea,[contenteditable=true]")) return;
    // Während die Maus zieht, gehört die Auswahl dem Zug.
    if (event.key === "Escape" && selection.length > 1 && selectedId !== null && dragPreview === null) onSelect(selectedId);
    const step = arrowStep(event);
    if (step && !(event.target as HTMLElement).closest("button")) handleNudge(event, step);
  }

  function handleNudge(event: ReactKeyboardEvent<HTMLElement>, { dx, dy }: { dx: number; dy: number }): void {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-target-id],[data-scene-id]");
    const targetId = target?.dataset.targetId ?? target?.dataset.sceneId;
    if (selectedId === null || !selection.some((item) => String(item) === targetId)) return;
    // Während die Maus zieht, gilt der Zug.
    if (dragPreview !== null || !selection.every(isReady)) return;
    const widget = widgets.find((item) => widgetTarget(item) === selectedId);
    const places = selectedId === "topfi" ? [topfiFrame] : widget ? [placeOf(widget)] : chosenAlerts.map(frameOf);
    if (places.length === 0) return;
    event.preventDefault();
    const moved = movePlaces(places, dx, dy);
    const targets = chosenAlerts.length > 0 ? chosenAlerts.map(({ id }) => id) : [selectedId];
    place(targets.flatMap((target, index) => {
      const held = hold(target);
      return held ? [{ held, patch: { ...(dx !== 0 ? { x: moved[index]!.x } : {}), ...(dy !== 0 ? { y: moved[index]!.y } : {}) } }] : [];
    }));
  }

  const shared = { sceneSize, alerts, widgets, selectedId, frameOf, placeOf, topfiFrame, isReady, isLocked, hold, place };
  return <section className="scene-view" data-scene-view aria-label="Szene" onKeyDown={handleKey}>
    <div className="scene-view-layout">
      <div className="scene-stage-wrap">
        <SceneStage {...shared} mainSize={mainSize} active={active} selection={selection} picksSeveral={picksSeveral} hasTopfi={hasTopfi} media={media} background={background} onTargets={onTargets} stageTargets={stageTargets} positions={positions}
          topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl} dragPreview={dragPreview} onDragPreview={setDragPreview}
          onSelect={onSelect} onToggle={onToggle} onOpen={onOpen} onOpenWidget={onOpenWidget} />
      </div>
      <div className="scene-list" aria-label="Szenenplatzierungen" data-scene-list>
        {chosenAlerts.length > 1
          ? <SceneGroup alerts={chosenAlerts} onTargets={onTargets} inScene={inSceneText(sceneKey, edits.scenes)}
            isLocked={isLocked} onSwitch={(on) => edits.switchOn(chosenAlerts.map(({ id }) => id), on)} />
          : <SceneValues {...shared} onTakeOut={onTakeOut} />}
        {/* Steht immer da: Sonst hört ein Vorleser die erste Zahl nicht. */}
        <p className="sr-only" aria-live="polite" data-selection-count>
          {chosenAlerts.length > 1 || (picksSeveral && chosenAlerts.length > 0) ? selectionText(chosenAlerts.length) : ""}</p>
        {children}
      </div>
    </div>
  </section>;
}
