import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OverlayInfo } from "../../shared/overlays";
import type { WidgetView } from "../../shared/widgets";
import type { EditorAlert, EditorMedia } from "../editor/preview";
import { useConnectionStatus } from "../sections/connection-data";
import { toast } from "../shell/toast";
import { widgetGoneText } from "../widgets/widget-texts";
import "../styles/scene.css";
import { addBlockedReason, addStock, type AddEntry } from "./scene-add";
import { connectionOf, isStatusUnknown } from "./scene-connection";
import { focusAwayRow, focusRow, focusSelection, focusSettings, goToSettings, scrollToStage } from "./scene-focus";
import { widgetTarget, type SceneRequest, type SceneTarget } from "./scene-geometry";
import { alertInScene, MAIN_SCENE, neighbourOf, widgetInScene } from "./scene-places";
import { selectionText, toggleAlert, type SceneSelection } from "./scene-selection";
import { addedText, sceneContentText } from "./scene-texts";
import { SceneAddButton } from "./SceneAddButton";
import { SceneAddDialog } from "./SceneAddDialog";
import { SceneStatus, SceneTools } from "./SceneBars";
import { SceneConflicts } from "./SceneConflicts";
import { SceneHead } from "./SceneHead";
import { SceneList } from "./SceneList";
import { SceneSettings } from "./SceneSettings";
import { SceneWorkspace } from "./SceneWorkspace";
import { useSceneColumns } from "./use-scene-columns";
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
 * Der Editor einer Szene. Jede hat ihre eigene Instanz: Gesten, getippte Zahlen, Auswahl und „Nur Gewähltes“ enden
 * mit ihr.
 */
export function SceneEditor(props: SceneEditorProps) {
  return <OpenScene key={props.sceneKey} {...props} />;
}

/** Schon ausgeführte „Hinzufügen zu“. Außerhalb der Komponente: Ein neu aufgebauter Editor wiederholt keines. */
const addedRequests = new WeakSet<SceneRequest>();

/** Kopf und die drei Spalten; hält die Auswahl und was die Bühne zeigt. */
function OpenScene({ channelId, role, info, active, request, requestLoading, sceneKey, alerts: allAlerts, media, topfiSubtitles,
  topfiPreviewUrl, config, edits, onOpenList, onOpenAlert, onOpenWidget,
  onOpenTopfiSettings }: SceneEditorProps) {
  const { widgets: allWidgets, topfiScene, scenes, settled } = edits;
  const widgets = useMemo(() => allWidgets.filter((widget) => widgetInScene(widget, sceneKey).place !== null), [allWidgets, sceneKey]);
  const alerts = useMemo(() => allAlerts.filter((alert) => alertInScene(alert, sceneKey).isPlaced), [allAlerts, sceneKey]);
  const hasTopfi = topfiScene === sceneKey;
  const name = info?.name ?? "Erste Szene";
  const columns = useSceneColumns();
  const { reveal } = columns;
  const status = useConnectionStatus(channelId, { enabled: active });
  const connection = info && connectionOf(info, status.data, isStatusUnknown(status));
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
  const [isAdding, setAdding] = useState(false);
  /** Was das Fenster „Hinzufügen“ zuletzt in den Entwurf gelegt hat, für die Statuszeile. */
  const [added, setAdded] = useState("");
  const [listQuery, setListQuery] = useState("");
  if (isAdding && !active) setAdding(false);
  const [shownRequestId, setShownRequestId] = useState<number | undefined>();
  const [revealedRequestId, setRevealedRequestId] = useState<number | undefined>();
  const [seenTargets, setSeenTargets] = useState(targets);
  const here = useMemo(() => selected.filter((target) => targets.includes(target)), [selected, targets]);
  const selectedId = here.at(-1) ?? null;
  if (seenTargets !== targets) setSeenTargets(targets);
  const recordOf = (target: SceneTarget): string | undefined =>
    allWidgets.find((widget) => widgetTarget(widget) === target)?.record_id;
  /** „Hinzufügen zu“, aber die Nummer meint nicht mehr das Widget, das beim Klick zu sehen war. */
  const isRefused = request?.add !== undefined && !requestLoading && recordOf(request.target) !== request.add;
  if (request && request.id !== shownRequestId) {
    setShownRequestId(request.id);
    setListQuery("");
    setAdding(false);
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
  } else if (!edits.isPeeking && settled && selected.length > 0 && here.length === 0) {
    // Das Gewählte ist weg: Weiter geht es beim Nachbarn.
    const next = neighbourOf(seenTargets, selected.at(-1)!, targets);
    setSelected(next === null ? [] : [next]);
  }
  // „Nur Gewähltes“ endet mit der Auswahl, sonst bliebe die Bühne leer.
  if (isSolo && selected.length === 0) setIsSolo(false);
  // Der Sprung endet auf einer Zeile: Dafür muss die Liste offen sein.
  if (request && !requestLoading && request.id !== revealedRequestId) {
    setRevealedRequestId(request.id);
    if (typeof request.target === "number" || (request.add === undefined && !targets.includes(request.target))) reveal("list");
  }
  /** Eingeschaltetes und das Gewählte; mit „Nur Gewähltes“ allein das Gewählte. Beides ändert nichts am Stream. */
  const stageTargets = useMemo<ReadonlySet<SceneTarget>>(() => new Set([...(isSolo && here.length > 0 ? [] : onTargets), ...here]),
    [here, isSolo, onTargets]);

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
      if (!focusAwayRow(request.target)) focusRow(request.target);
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
    if (at && at !== document.body && !at.matches("[data-scene-remove]")) return;
    focusSelection();
  }, [landing]);

  // Mit der Auswahl verschwinden ihre Felder und Knöpfe, auch der, der den Fokus hatte.
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    if (selectedId === null && hadFocus.current) focusSettings();
    hadFocus.current = false;
  }, [selectedId]);

  function select(target: SceneTarget): void {
    setComing(null);
    setSelected([target]);
  }

  function clear(): void {
    hadFocus.current = document.querySelector("[data-scene-values]")?.contains(document.activeElement) ?? false;
    setComing(null);
    setSelected([]);
  }

  function toggle(alertId: number): void {
    setComing(null);
    setSelected(toggleAlert(here, alertId));
  }

  function addWidget(widget: WidgetView): void {
    edits.putWidget(widget, true);
    setComing({ target: widgetTarget(widget) });
  }

  function addAlert(alert: EditorAlert): void {
    edits.putAlert(alert, true);
    setComing({ target: alert.id });
  }

  function takeOut(gone: readonly SceneTarget[]): void {
    for (const target of gone) {
      const alert = alerts.find(({ id }) => id === target);
      const widget = widgets.find((item) => widgetTarget(item) === target);
      if (alert) edits.putAlert(alert, false);
      else if (widget) edits.putWidget(widget, false);
    }
    if (gone.length > 1) setPicksSeveral(false);
    setLanding((count) => count + 1);
  }

  const overviewRef = useRef<HTMLDivElement>(null);
  /** Der Knopf „Hinzufügen“, der gerade zu sehen ist: am Kopf der Liste oder über der Bühne. */
  const addButton = (): HTMLElement | null => [...overviewRef.current?.querySelectorAll<HTMLElement>("[data-scene-add]") ?? []]
    .find((button) => button.closest("[hidden]") === null) ?? null;
  const returnsToButton = useRef(false);
  // Erst ohne das Fenster: Solange es offen ist, nimmt nichts dahinter den Fokus an.
  useLayoutEffect(() => {
    if (!isAdding && returnsToButton.current) addButton()?.focus({ preventScroll: true });
    returnsToButton.current = false;
  }, [isAdding]);

  function closeAdd(): void {
    returnsToButton.current = true;
    setAdding(false);
  }

  /** Aus dem Fenster: in den Entwurf, gewählt, der Fokus auf seine Zeile. */
  function pickAdded({ target, name }: AddEntry): void {
    setAdding(false);
    // Die Zeile soll zu sehen sein.
    setListQuery("");
    if (!columns.open.list) reveal("list");
    const alert = allAlerts.find(({ id }) => id === target);
    const widget = allWidgets.find((item) => widgetTarget(item) === target);
    if (alert) addAlert(alert);
    else if (widget) addWidget(widget);
    else bringTopfi();
    setAdded(addedText(target === "topfi" ? "topfi" : "other", name));
  }

  function bringTopfi(): void {
    edits.bringTopfi();
    setComing({ target: "topfi" });
  }

  /** Mit der Entscheidung verschwinden ihre Knöpfe. */
  function decide(run: () => void): void {
    run();
    setLanding((count) => count + 1);
  }

  const chosenName = here.length > 1 ? selectionText(here.length) : selectedId === "topfi" ? "Topfi"
    : (alerts.find(({ id }) => id === selectedId) ?? widgets.find((widget) => widgetTarget(widget) === selectedId))?.name;
  const isSingle = columns.count === 1;
  const addAction = <SceneAddButton isPrimary={settled && targets.length === 0} isOpen={isAdding} onOpen={() => setAdding(true)} />;

  return <div ref={overviewRef} className="scene-overview" data-scene-overview data-columns={columns.count} data-peek={edits.isPeeking ? "" : undefined}>
    <SceneHead name={name} active={active} headingRef={headingRef} isPeeking={edits.isPeeking} isDirty={edits.isDirty}
      onShowSaved={edits.showSaved} onOpenList={onOpenList} />
    <SceneWorkspace sceneKey={sceneKey} columns={columns} alerts={alerts} widgets={widgets} hasTopfi={hasTopfi} media={media}
      background={config.background} active={active} edits={edits} selectedId={selectedId} selection={here} picksSeveral={picksSeveral}
      onTargets={onTargets} stageTargets={stageTargets} topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl}
      onSelect={select} onClear={clear} onToggle={toggle} onOpen={onOpenAlert} onOpenWidget={onOpenWidget} onTakeOut={takeOut}
      onOpenTopfiSettings={onOpenTopfiSettings} chosenName={chosenName}
      barAction={addAction} announcement={added}
      list={<SceneList key={shownRequestId} addAction={addAction} query={listQuery} onQuery={setListQuery} sceneKey={sceneKey} scenes={scenes} alerts={allAlerts} widgets={allWidgets} topfiScene={topfiScene}
        selectedId={selectedId} selection={here} picksSeveral={picksSeveral} onTargets={onTargets} edits={edits}
        onSelect={select} onToggle={toggle} onPicksSeveral={setPicksSeveral} onOpen={onOpenAlert} onOpenWidget={onOpenWidget}
        onOpenSettings={isSingle ? goToSettings : undefined} onAddWidget={addWidget} onAddAlert={addAlert}
        onOpenTopfiSettings={onOpenTopfiSettings} onBringTopfi={bringTopfi} />}
      status={<SceneStatus edits={edits} size={edits.sceneSize} connection={connection} />}
      notice={edits.conflicts.length > 0 && <SceneConflicts conflicts={edits.conflicts}
        nameOf={(key) => scenes?.find((scene) => scene.key === key)?.name}
        onKeep={() => decide(edits.keepMine)} onTake={() => decide(edits.takeTheirs)} />}
      tools={active && <SceneTools config={config} media={media} isMain={sceneKey === MAIN_SCENE} isBusy={edits.isBusy}
        isSolo={isSolo && here.length > 0} hasSelection={here.length > 0} onSolo={setIsSolo}>
        {isSingle && chosenName !== undefined && <button type="button" className="scene-link" aria-label={`Einstellungen: ${chosenName}`}
          onClick={goToSettings}>Einstellungen</button>}
      </SceneTools>}
      sceneSettings={active && <SceneSettings channelId={channelId} sceneKey={sceneKey} name={name} info={info} connection={connection}
        content={sceneContentText({ widgets: widgets.length, alerts: alerts.length, hasTopfi })}
        isOwner={role === "owner" || role === "admin"} isHidden={here.length > 0} edits={edits} onOpenList={onOpenList} />} />
    {isAdding && active && <SceneAddDialog sceneName={name} anchor={addButton} onPick={pickAdded} onClose={closeAdd}
      stock={addStock({ sceneKey, scenes, alerts: allAlerts, widgets: allWidgets, topfiScene,
        blockedReason: addBlockedReason(edits) })} />}
  </div>;
}
