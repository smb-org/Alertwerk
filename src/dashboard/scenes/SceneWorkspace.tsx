/** Liste, Bühne und Einstellungen nebeneinander, mit gemeinsamen Pfeiltasten und Escape. */
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import type { PositionedLayer } from "../../editor";
import type { AlertFrame } from "../../shared/types";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import { arrowStep } from "../editor/layer-actions";
import type { EditorAlert, EditorMedia } from "../editor/preview";
import type { SceneBackground } from "../editor/SceneBackground";
import type { SceneConnection } from "./scene-connection";
import { goToRow } from "./scene-focus";
import { alertFrameIn, alertGeometry, aspectOfWidget, boxGeometry, isWidgetTarget, parseTarget, widgetTarget, type SceneTarget } from "./scene-geometry";
import { widgetInScene } from "./scene-places";
import { movePlaces, selectionText, type SceneSelection } from "./scene-selection";
import type { SceneRow } from "./scene-rows";
import { ColumnToggle } from "./SceneBars";
import { SceneGone } from "./SceneGone";
import { SceneGroup } from "./SceneGroup";
import { SceneStage } from "./SceneStage";
import { SceneValues } from "./SceneValues";
import { useCovered } from "./use-covered";
import type { SceneColumns } from "./use-scene-columns";
import type { SceneEdits } from "./use-scene-draft";
import type { DragPreview } from "./use-scene-drag";
import { useSceneOutline } from "./use-scene-outline";

interface SceneWorkspaceProps {
  sceneKey: string;
  sceneName: string;
  connection?: SceneConnection;
  /** „in Gaming“ */
  inScene: string;
  columns: SceneColumns;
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
  /** Was die Bühne zeigt; der Umriss eines Ausgeschalteten kommt hier dazu. */
  stageTargets: ReadonlySet<SceneTarget>;
  /** Die Zeile des Gewählten, wenn es mit dem Entwurf nicht mehr hier liegt. */
  goneRow: SceneRow | undefined;
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  onSelect: (target: SceneTarget) => void;
  onClear: () => void;
  onToggle: (alertId: number) => void;
  onOpen: (alert: EditorAlert) => void;
  /** Ein Doppelklick auf ein Widget der Bühne. */
  onEditWidget: (target: SceneTarget) => void;
  onOpenTopfiSettings: () => void;
  onSwitch: (targets: readonly SceneTarget[], on: boolean) => void;
  onTakeOut: (targets: readonly SceneTarget[]) => void;
  onPutBack: (target: SceneTarget) => void;
  onDropChange: (target: SceneTarget) => void;
  /** Wie das Gewählte heißt; so heißt auch die rechte Spalte. */
  chosenName: string | undefined;
  list: ReactNode;
  /** „Hinzufügen“ über der Bühne, solange die Liste eingeklappt ist. */
  barAction: ReactNode;
  /** Für die Statuszeile: was zuletzt geschehen ist. */
  announcement: string;
  /** Zwischen den beiden Knöpfen zum Einklappen. */
  status: ReactNode;
  /** Zwischen der Zeile und der Bühne; die Bühne wird um so viel kleiner. */
  notice: ReactNode;
  tools: ReactNode;
  /** Die Einstellungen der Szene; sie blenden sich aus, solange etwas gewählt ist. */
  sceneSettings: ReactNode;
  /** Rechts der Inhalt des gewählten Widgets. */
  widgetContent: ReactNode;
  /** Der Alert, der gerade im Bild spielt. So lange zeigt die Bühne daneben nur Widgets, und nichts lässt sich ziehen. */
  player: (frameOf: (alert: EditorAlert) => AlertFrame) => ReactNode;
  isPlaying: boolean;
  /** „Alert testen“: liegt über den Einstellungen, in einer Spalte direkt unter dem Bild. */
  testWindow: ReactNode;
}

const nothing: SceneSelection = [];
/** Solange etwas spielt, trägt die Bühne keine Rahmen und Anfasser. Gewählt bleibt, was gewählt ist. */
const noneChosen = { selection: nothing, selectedId: null, isReady: () => false };

/** Eigene Komponente, damit eine Geste Liste, Zeilen und Einstellungen der Szene nicht neu zeichnet. */
export function SceneWorkspace({ sceneKey, sceneName, connection, inScene, columns, alerts, widgets, hasTopfi, media, background, active, edits, selectedId, selection,
  picksSeveral, onTargets, stageTargets: staged, goneRow, topfiSubtitles, topfiPreviewUrl, onSelect, onClear, onToggle, onOpen, onEditWidget,
  onOpenTopfiSettings, onSwitch, onTakeOut, onPutBack, onDropChange, chosenName, list, barAction, announcement, status, notice, tools, sceneSettings,
  widgetContent, player, isPlaying, testWindow }: SceneWorkspaceProps) {
  const { sceneSize, mainSize, topfiFrame, isReady, isLocked, hold, place } = edits;
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);
  const [listId, settingsId] = [useId(), useId()];
  const listRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLElement>(null);
  const listToggle = useRef<HTMLButtonElement>(null);
  const settingsToggle = useRef<HTMLButtonElement>(null);
  const isSingle = columns.count === 1;
  const { open } = columns;

  // Mit der Spalte verschwindet, was den Fokus hatte, auch wenn sie nur das schmalere Fenster einklappt.
  useLayoutEffect(() => {
    for (const [isOpen, column, toggle] of [[open.list, listRef, listToggle], [open.settings, settingsRef, settingsToggle]] as const) {
      if (!isOpen && column.current?.contains(document.activeElement)) toggle.current?.focus();
    }
  }, [open.list, open.settings]);

  useCovered(settingsRef, Boolean(testWindow) && !isSingle);

  const frameOf = useCallback((alert: EditorAlert): AlertFrame => alertFrameIn(alert, sceneKey, mainSize), [mainSize, sceneKey]);
  const placeOf = useCallback((widget: WidgetView): WidgetPlace => widgetInScene(widget, sceneKey).place ?? widget.place, [sceneKey]);
  const { outlined, watch } = useSceneOutline();
  const outlinedKey = outlined.filter((target) => !onTargets.has(target)).join(" ");
  /** Mit dem Umriss dessen, was hier liegt und aus ist. Was nicht hier liegt, zeichnet die Bühne nicht. */
  const stageTargets = useMemo<ReadonlySet<SceneTarget>>(() => isPlaying ? new Set([...staged].filter(isWidgetTarget))
    : outlinedKey === "" ? staged : new Set([...staged, ...outlinedKey.split(" ").map(parseTarget)]), [isPlaying, outlinedKey, staged]);
  const alertPosition = useCallback((alert: EditorAlert): PositionedLayer =>
    ({ id: String(alert.id), ...alertGeometry(frameOf(alert), sceneSize) }), [frameOf, sceneSize]);
  const hiddenPositions = useMemo(() => alerts.filter(({ id }) => selection.includes(id) && !stageTargets.has(id)).map(alertPosition),
    [alertPosition, alerts, selection, stageTargets]);
  const positions = useMemo((): PositionedLayer[] => [
    ...alerts.filter((alert) => stageTargets.has(alert.id)).map(alertPosition),
    ...(hasTopfi && stageTargets.has("topfi") ? [{ id: "topfi", ...boxGeometry(topfiFrame, 1, sceneSize) }] : []),
    ...widgets.filter((widget) => stageTargets.has(widgetTarget(widget)))
      .map((widget) => ({ id: widgetTarget(widget), ...boxGeometry(placeOf(widget), aspectOfWidget(widget), sceneSize) }))
  ], [alertPosition, alerts, hasTopfi, placeOf, sceneSize, stageTargets, topfiFrame, widgets]);

  const chosenAlerts = alerts.filter(({ id }) => selection.includes(id));
  function handleKey(event: ReactKeyboardEvent<HTMLElement>): void {
    if ((event.target as HTMLElement).closest("input,select,textarea,[contenteditable=true]")) return;
    // Während die Maus zieht, gehört die Auswahl dem Zug.
    if (event.key === "Escape" && selectedId !== null && dragPreview === null) {
      // Von mehreren bleibt erst das zuletzt Gewählte, dann nichts.
      if (selection.length > 1) onSelect(selectedId);
      else onClear();
    }
    const step = arrowStep(event);
    if (step && !(event.target as HTMLElement).closest("button")) handleNudge(event, step);
  }

  function handleNudge(event: ReactKeyboardEvent<HTMLElement>, { dx, dy }: { dx: number; dy: number }): void {
    // In der Liste wählen die Pfeile; nur auf der Bühne verschieben sie.
    const targetId = (event.target as HTMLElement).closest<HTMLElement>("[data-scene-id]")?.dataset.sceneId;
    if (selectedId === null || !selection.some((item) => String(item) === targetId)) return;
    // Während die Maus zieht, gilt der Zug.
    if (isPlaying || dragPreview !== null || !selection.every(isReady)) return;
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
  const listColumn = <div key="list" ref={listRef} id={listId} className="scene-column scene-list" role="group" aria-label="Szenenplatzierungen"
    data-scene-list hidden={!open.list}>{list}</div>;
  const testSlot = testWindow && <div key="test" className="scene-test-slot">{testWindow}</div>;
  const middle = <div key="middle" className="scene-middle" data-scene-middle
    style={{ "--scene-ratio": String(sceneSize.w / sceneSize.h) } as CSSProperties}>
    <div className="scene-bar">
      {!isSingle && <ColumnToggle ref={listToggle} column="list" columns={columns} controls={listId} />}
      {!isSingle && !open.list && barAction}
      {status}
      {!isSingle && <ColumnToggle ref={settingsToggle} column="settings" columns={columns} controls={settingsId} />}
    </div>
    {notice}
    <div className="scene-stage-wrap" data-tall={sceneSize.h > sceneSize.w ? "" : undefined}>
      <SceneStage {...shared} {...(isPlaying ? noneChosen : { selection })} draft={edits.draft} isPeeking={edits.isPeeking}
        mainSize={mainSize} active={active} picksSeveral={picksSeveral} hasTopfi={hasTopfi}
        media={media} background={background} onTargets={onTargets} stageTargets={stageTargets} positions={positions} hiddenPositions={hiddenPositions}
        topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl} dragPreview={dragPreview} onDragPreview={setDragPreview}
        onSelect={onSelect} onClear={onClear} onToggle={onToggle} onOpen={onOpen} onEditWidget={onEditWidget} player={player(frameOf)} />
    </div>
    {isSingle && testSlot}
    {tools}
    {/* Steht immer da und nie in einer Spalte, die zu sein kann: Sonst hört ein Vorleser die erste Zahl nicht. */}
    <p className="sr-only" aria-live="polite" data-selection-count>
      {chosenAlerts.length > 1 || (picksSeveral && chosenAlerts.length > 0) ? selectionText(chosenAlerts.length) : ""}</p>
    <p className="sr-only" aria-live="polite" data-scene-announce>{announcement}</p>
  </div>;
  const settingsColumn = <section key="settings" ref={settingsRef} id={settingsId} className="scene-column scene-settings-column"
    aria-label={chosenName ?? "Einstellungen"} data-scene-settings hidden={!open.settings}>
    {isSingle && selectedId !== null && <button type="button" className="scene-link scene-back-to-list" onClick={goToRow}>Zurück zur Liste</button>}
    {sceneSettings}
    {chosenAlerts.length > 1
      ? <SceneGroup alerts={chosenAlerts} onTargets={onTargets} inScene={inScene}
        isLocked={isLocked} onSwitch={(on) => onSwitch(chosenAlerts.map(({ id }) => id), on)} onTakeOut={onTakeOut} />
      : goneRow ? <SceneGone row={goneRow} draft={edits.draft} sceneName={sceneName} isLocked={isLocked} onPutBack={onPutBack} onDropChange={onDropChange} />
      : selectedId !== null && <SceneValues {...shared} sceneKey={sceneKey} sceneName={sceneName} connection={connection} scenes={edits.scenes} saved={edits.saved} draft={edits.draft}
        onSwitch={onSwitch} mainSize={mainSize} media={media} active={active} onTargets={onTargets} onTakeOut={onTakeOut}
        onOpen={onOpen} widgetContent={widgetContent} onOpenTopfiSettings={onOpenTopfiSettings} removePendingAlertRule={edits.removePendingAlertRule} />}
  </section>;

  // In einer Spalte steht die Bühne oben, auch für die Tabulatortaste.
  return <section className="scene-view" data-scene-view aria-label="Szene" onKeyDown={handleKey} {...watch}>
    {isSingle ? [middle, listColumn, settingsColumn] : [listColumn, middle, settingsColumn, testSlot]}
  </section>;
}
