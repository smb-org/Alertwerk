import { memo, useCallback, useMemo, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { PositionedLayer } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import { addsToSelection } from "../editor/layer-actions";
import { eventKind } from "../event-log/icons";
import { resolveEditorScene, tilePreviewType, type EditorAlert, type EditorMedia } from "../editor/preview";
import { sceneBackgroundStyle, type SceneBackground } from "../editor/SceneBackground";
import { ScenePreview } from "../editor/ScenePreview";
import { TopfiWidgetPreview } from "../editor/TopfiWidgetPreview";
import { WidgetScenePreview } from "../editor/WidgetScenePreview";
import { isWidgetEmpty } from "../widgets/widget-texts";
import { alertGeometry, aspectOfWidget, isWidgetTarget, parseTarget, stackLabels, widgetTarget, type SceneTarget,
  type TopfiFrame } from "./scene-geometry";
import { alertIcon, type SceneIconKind } from "./scene-rows";
import { pendingRuleForAlert } from "./scene-new-alert";
import type { SceneDraft } from "./scene-draft";
import type { SceneSelection } from "./scene-selection";
import { OFF_TEXT } from "./scene-texts";
import { SceneIcon } from "./SceneIcon";
import { commitFocusedField } from "./SceneValues";
import { useSceneDrag, type DragPreview } from "./use-scene-drag";
import type { SceneEdits } from "./use-scene-draft";

interface SceneStageProps extends Pick<SceneEdits, "isReady" | "isLocked" | "hold" | "place" | "isPeeking"> {
  draft: SceneDraft;
  sceneSize: CanvasSize;
  /** Leinwand der Alerts ohne eigenen Rahmen. */
  mainSize: CanvasSize;
  alerts: readonly EditorAlert[];
  hasTopfi: boolean;
  widgets: readonly WidgetView[];
  media: readonly EditorMedia[];
  background?: SceneBackground;
  active: boolean;
  /** Das zuletzt Gewählte. */
  selectedId: SceneTarget | null;
  /** Alles Gewählte. Mehrere Alerts bewegen sich zusammen und haben keine Anfasser. */
  selection: SceneSelection;
  /** Jeder Klick nimmt einen Alert dazu oder heraus, auch ohne Umschalt. */
  picksSeveral: boolean;
  /** Was in dieser Szene an ist; anderes ist nur ein Umriss. */
  onTargets: ReadonlySet<SceneTarget>;
  /** Was zu sehen ist. */
  stageTargets: ReadonlySet<SceneTarget>;
  /** Flächen aller sichtbaren Ziele, ohne die laufende Geste. */
  positions: readonly PositionedLayer[];
  /** Flächen des Gewählten, das nicht zu sehen ist: Ein gemeinsamer Zug nimmt es mit. */
  hiddenPositions: readonly PositionedLayer[];
  frameOf: (alert: EditorAlert) => AlertFrame;
  placeOf: (widget: WidgetView) => WidgetPlace;
  topfiFrame: TopfiFrame;
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  dragPreview: DragPreview | null;
  onDragPreview: (preview: DragPreview | null) => void;
  onSelect: (target: SceneTarget) => void;
  /** Ein Klick auf die leere Bühne. */
  onClear: () => void;
  onToggle: (alertId: number) => void;
  onOpen: (alert: EditorAlert) => void;
  onEditWidget: (target: SceneTarget) => void;
  /** Der Alert, der gerade im Bild spielt. */
  player: ReactNode;
}

/** Die Szene im Kleinen: Ziele wählen, ziehen und an den Ecken skalieren. */
export function SceneStage({ sceneSize, mainSize, alerts, hasTopfi, widgets, media, background, active, selectedId, selection, picksSeveral, draft, isPeeking,
  onTargets, stageTargets, positions, hiddenPositions, frameOf, placeOf, topfiFrame, topfiSubtitles, topfiPreviewUrl, isReady, isLocked, dragPreview, onDragPreview,
  onSelect, onClear, onToggle, onOpen, onEditWidget, hold, place, player }: SceneStageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const image = useMemo(() => sceneBackgroundStyle(background, media), [background, media]);
  const labelPositions = useMemo(() => stackLabels(positions.filter(({ id }) => !isWidgetTarget(parseTarget(id)))
    .map(({ id, x, y }) => ({ id, x: dragPreview?.get(id)?.x ?? x, y: dragPreview?.get(id)?.y ?? y })), selectedId),
  [dragPreview, positions, selectedId]);

  const toggles = useCallback((event: Parameters<typeof addsToSelection>[0], target: SceneTarget): target is number =>
    typeof target === "number" && (picksSeveral || addsToSelection(event)), [picksSeveral]);

  const { takeSuppressed, cycleFocusAtPoint } = useSceneDrag({ stageRef, sceneSize, alerts, widgets, positions, hiddenPositions, selection,
    selectedId, onTargets, frameOf, isReady, hold, place, toggles, onSelect, onDragPreview });

  function click(event: ReactMouseEvent, target: SceneTarget): void {
    if (takeSuppressed()) event.stopPropagation();
    else if (event.altKey) { event.stopPropagation(); cycleFocusAtPoint(event.clientX, event.clientY); }
    else if (toggles(event, target)) onToggle(target);
    else onSelect(target);
  }

  /** Was ein Ziel trifft, kommt auch hier an; das Loslassen nach einem Zug hebt nichts auf. */
  function clickStage(event: ReactMouseEvent): void {
    if (!takeSuppressed() && !(event.target as HTMLElement).closest("[data-scene-id]")) onClear();
  }

  const onKey = (event: ReactKeyboardEvent<HTMLElement>, target: SceneTarget): void =>
    selectOnKey(event, () => { if (toggles(event, target)) onToggle(target); else onSelect(target); });

  /**
   * Der Umriss eines Ausgeschalteten gehört zu dem, was draußen den Fokus hat: Er nimmt ihn nicht, sonst verschwände er beim
   * Greifen. Ohne Inhalt und Anfasser; die Zeile nennt Vorlesern schon alles.
   */
  const ghost = { "aria-hidden": true, onMouseDown: (event: ReactMouseEvent) => event.preventDefault() } as const;

  function commitNumber(event: ReactPointerEvent): void {
    const focused = document.activeElement;
    commitFocusedField();
    if ((event.target as HTMLElement).closest(".is-ghost") && focused instanceof HTMLInputElement) focused.focus({ preventScroll: true });
  }

  const topfiDisabled = !isReady("topfi");
  const iconForAlert = (alert: EditorAlert): SceneIconKind => {
    const pending = isPeeking ? undefined : pendingRuleForAlert(draft, alert.record_id);
    return pending ? { type: "alert", event: pending.event_type } : alertIcon(alert);
  };
  const topfiDrag = dragPreview?.get("topfi");
  return <div ref={stageRef} className="scene-stage" data-scene-stage data-bg={image.dataBg}
    aria-label="Konfigurierte Szene" data-crowded={alerts.filter(({ id }) => stageTargets.has(id)).length > 12 ? "" : undefined}
    onPointerDownCapture={commitNumber} onClick={clickStage} style={{ aspectRatio: `${String(sceneSize.w)} / ${String(sceneSize.h)}`,
      "--scene-ratio": String(sceneSize.w / sceneSize.h), ...image.style } as CSSProperties}>
    {alerts.map((alert) => {
      if (!stageTargets.has(alert.id)) return null;
      const frame = frameOf(alert);
      const dragGeometry = dragPreview?.get(String(alert.id));
      const geometry = alertGeometry(frame, sceneSize);
      const selected = selection.includes(alert.id);
      const frameDisabled = !isReady(alert.id);
      const isGhost = !onTargets.has(alert.id);
      return <div key={alert.id} className={`scene-frame ${isGhost ? "is-ghost" : selected ? "is-selected" : "is-outline"}`} data-scene-id={alert.id}
        {...(isGhost ? ghost : { tabIndex: frameDisabled ? -1 : 0 })} data-event-kind={eventKindOf(iconForAlert(alert))}
        data-scene-alert={alert.id} role="group" aria-label={`${alert.name} in der Szene${selected && (picksSeveral || selection.length > 1) ? ", gewählt" : ""}`}
        aria-disabled={frameDisabled}
        style={{ left: `${String(dragGeometry?.x ?? frame.x)}%`, top: `${String(dragGeometry?.y ?? frame.y)}%`,
          width: `${String(dragGeometry?.w ?? frame.sw)}%`,
          aspectRatio: `${String(frame.w)} / ${String(frame.h)}`, zIndex: selected || isGhost ? 10 : 1 }}
        onClick={(event) => click(event, alert.id)} onKeyDown={(event) => onKey(event, alert.id)}
        onDoubleClick={(event) => { if (!isLocked && !event.altKey && !toggles(event, alert.id)) onOpen(alert); }}>
        {selected && !isGhost && active && <AlertContent alert={alert} media={media} mainSize={mainSize} />}
        {selected && !isGhost && selection.length === 1 && <CornerHandles name={alert.name} disabled={frameDisabled} />}
        <span className="sr-only" data-scene-frame-geometry>{geometry.x},{geometry.y},{geometry.w},{geometry.h}</span>
      </div>;
    })}
    {hasTopfi && stageTargets.has("topfi") && <div className={`scene-topfi${selectedId === "topfi" ? " is-selected" : " is-outline"}`} data-scene-id="topfi" data-scene-topfi
      role="group" aria-label="Topfi in der Szene" title="Topfi · festes Widget" aria-disabled={topfiDisabled}
      tabIndex={topfiDisabled ? -1 : 0}
      style={{ left: `${String(topfiDrag?.x ?? topfiFrame.x)}%`, top: `${String(topfiDrag?.y ?? topfiFrame.y)}%`,
        width: `${String(topfiDrag?.w ?? topfiFrame.sw)}%`, aspectRatio: "1 / 1", zIndex: selectedId === "topfi" ? 10 : 3 }}
      onClick={(event) => click(event, "topfi")} onKeyDown={(event) => onKey(event, "topfi")}>
      {selectedId === "topfi" && active && <TopfiWidgetPreview previewUrl={topfiPreviewUrl} subtitles={topfiSubtitles} />}
      {selectedId === "topfi" && <CornerHandles name="Topfi" disabled={topfiDisabled} />}
    </div>}
    {/* Unter den Alerts wie im Overlay. Seinen Namen trägt nur ein Umriss oder eines, das noch nichts zeigt. */}
    {widgets.map((widget) => {
      const target = widgetTarget(widget);
      if (!stageTargets.has(target)) return null;
      const isGhost = !onTargets.has(target);
      const place = placeOf(widget);
      const dragGeometry = dragPreview?.get(target);
      const selected = selectedId === target;
      const disabled = !isReady(target);
      return <div key={target} className={`scene-widget ${isGhost ? "is-ghost" : selected ? "is-selected" : "is-outline"}`} data-scene-id={target}
        role="group" aria-label={`${widget.name} in der Szene`} aria-disabled={disabled} {...(isGhost ? ghost : { tabIndex: disabled ? -1 : 0 })}
        style={{ left: `${String(dragGeometry?.x ?? place.x)}%`, top: `${String(dragGeometry?.y ?? place.y)}%`,
          width: `${String(dragGeometry?.w ?? place.sw)}%`, aspectRatio: String(aspectOfWidget(widget)), zIndex: selected || isGhost ? 10 : 0 }}
        onClick={(event) => click(event, target)} onKeyDown={(event) => onKey(event, target)}
        onDoubleClick={(event) => { if (!isLocked && !event.altKey && !event.shiftKey) onEditWidget(target); }}>
        {isGhost ? <span className="scene-frame-name"><SceneIcon icon={{ type: "widget", kind: widget.kind }} size={14} />{offName(widget.name)}</span>
          : widget.kind === "web_page" ? <WebPagePlaceholder name={widget.name} host={widget.address_host} />
          : isWidgetEmpty(widget) ? <span className="scene-widget-name">{widget.name}</span>
          : active && <WidgetScenePreview id={widget.id} kind={widget.kind} name={widget.name} settings={widget.settings} media={media} />}
        {selected && !isGhost && <CornerHandles name={widget.name} disabled={disabled} />}
      </div>;
    })}
    {alerts.map((alert) => {
      if (!stageTargets.has(alert.id)) return null;
      const label = labelPositions.get(String(alert.id));
      if (!label) return null;
      const isGhost = !onTargets.has(alert.id);
      return <span key={`scene-label-${String(alert.id)}`} className={`scene-frame-name${selection.includes(alert.id) || isGhost ? " is-selected" : ""}`} data-scene-label={alert.id}
        style={{ left: `${String(label.x)}%`, top: `calc(${String(label.y)}% + ${String(3 + label.stackIndex * 19)}px)`,
          zIndex: selection.includes(alert.id) || isGhost ? 11 : 9 }}><SceneIcon icon={iconForAlert(alert)} size={14} />{isGhost ? offName(alert.name) : alert.name}</span>;
    })}
    {hasTopfi && stageTargets.has("topfi") && (() => {
      const label = labelPositions.get("topfi");
      return label && <span className="scene-frame-name" data-scene-label="topfi"
        style={{ left: `${String(label.x)}%`, top: `calc(${String(label.y)}% + ${String(3 + label.stackIndex * 19)}px)`,
          zIndex: selectedId === "topfi" ? 11 : 9 }}><SceneIcon icon={{ type: "topfi" }} size={14} />Topfi</span>;
    })()}
    {player}
    <div className="scene-guides" data-scene-guides aria-hidden="true" />
  </div>;
}

const offName = (name: string): string => `${name} · ${OFF_TEXT}`;

/** Die Linie seines Ereignisses gibt dem Rahmen die Farbe. */
function eventKindOf(icon: SceneIconKind): string | undefined {
  return icon.type === "alert" && icon.event ? eventKind(icon.event) : undefined;
}

/** Eine fremde Seite lädt nie im Dashboard. Von ihrer Adresse steht hier nur der Host. */
function WebPagePlaceholder({ name, host }: { name: string; host: string | null }) {
  return <span className="scene-widget-name scene-widget-page">
    <span title={name}>{name}</span><span title={host ?? undefined}>{host ?? "Adresse fehlt"}</span>
  </span>;
}

/** Was ein Alert zeigt. Eigene Komponente, damit ein Zug an vielen ihren Inhalt nicht jedes Mal neu rechnet. */
const AlertContent = memo(function AlertContent({ alert, media, mainSize }: {
  alert: EditorAlert; media: readonly EditorMedia[]; mainSize: CanvasSize;
}) {
  const scene = useMemo(() => resolveEditorScene(alert.doc, media, mainSize, tilePreviewType(alert), "normal"), [alert, mainSize, media]);
  return <ScenePreview scene={scene} canvasSize={scene.canvas} className="scene-frame-preview" canvasClassName="alert-preview-canvas"
    ariaLabel={`Vorschau: ${alert.name}`} ttsActive={alert.doc.tts.enabled} active />;
});

/** Allein der Fokus wählt nichts aus: Beim Weitergehen per Tab würden die Felder zu einem anderen Ziel gehören. */
function selectOnKey(event: ReactKeyboardEvent<HTMLElement>, select: () => void): void {
  if ((event.key !== "Enter" && event.key !== " ") || event.target !== event.currentTarget) return;
  event.preventDefault();
  if (!event.repeat) select();
}

function CornerHandles({ name, disabled }: { name: string; disabled?: boolean }) {
  return <>{(["nw", "ne", "se", "sw"] as const).map((handle) => <button key={handle} type="button"
    className={`scene-resize-handle resize-${handle}`} data-scene-resize={handle} aria-label={`${name} skalieren ${handle}`}
    disabled={disabled} />)}</>;
}
