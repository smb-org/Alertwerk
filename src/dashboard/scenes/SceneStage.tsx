import { memo, useCallback, useEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent } from "react";
import { clampGeometry, dragTogether, resizeGeometry, snapGeometry, snapResizeGeometry, type Geometry, type PositionedLayer,
  type SnapGuide } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import { addsToSelection } from "../editor/layer-actions";
import { resolveEditorScene, tilePreviewType, type EditorAlert, type EditorMedia } from "../editor/preview";
import { sceneBackgroundStyle, type SceneBackground } from "../editor/SceneBackground";
import { ScenePreview } from "../editor/ScenePreview";
import { TopfiWidgetPreview } from "../editor/TopfiWidgetPreview";
import { WidgetScenePreview } from "../editor/WidgetScenePreview";
import { isWidgetEmpty } from "../widgets/widget-texts";
import { alertGeometry, aspectOfWidget, isWidgetTarget, parseTarget, stackLabels, targetsAt, widgetTarget, type SceneTarget,
  type TopfiFrame } from "./scene-geometry";
import type { SceneSelection } from "./scene-selection";
import { commitFocusedNumber } from "./SceneValues";
import type { PlacementCommits } from "./use-scene-placements";

/** Wo die bewegten Ziele während einer Geste stehen, noch ungespeichert; der Schlüssel ist `data-scene-id`. */
export type DragPreview = ReadonlyMap<string, Geometry>;

interface SceneStageProps extends PlacementCommits {
  sceneKey: string;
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
  /** Was in dieser Szene an ist; anderes ist blass. */
  onTargets: ReadonlySet<SceneTarget>;
  /** Was zu sehen ist. */
  stageTargets: ReadonlySet<SceneTarget>;
  /** Flächen aller sichtbaren Ziele, ohne die laufende Geste. */
  positions: readonly PositionedLayer[];
  frameOf: (alert: EditorAlert) => AlertFrame;
  placeOf: (widget: WidgetView) => WidgetPlace;
  topfiFrame: TopfiFrame;
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  isReady: (target: SceneTarget) => boolean;
  isBusy: (target: SceneTarget) => boolean;
  dragPreview: DragPreview | null;
  onDragPreview: (preview: DragPreview | null) => void;
  onSelect: (target: SceneTarget) => void;
  onToggle: (alertId: number) => void;
  onOpen: (alert: EditorAlert) => void;
}

interface DragPart { id: string; alert: EditorAlert | null; original: Geometry; current: Geometry }

interface ActiveDrag {
  /** Die Szene, in der die Geste begann. */
  scene: string;
  id: string;
  handle: string;
  pointerId: number;
  startX: number;
  startY: number;
  /** Was sich bewegt: das gegriffene Ziel, bei mehreren gewählten Alerts alle. */
  parts: DragPart[];
  topfiFrame: TopfiFrame | null;
  widget: WidgetView | null;
  /** Breite durch Höhe in Pixeln. */
  aspect: number;
  captureElement: HTMLElement;
  captured: boolean;
  moved: boolean;
  altKey: boolean;
  /** Mit Umschalt auf einen nicht gewählten gedrückt: Ohne Bewegung kommt er dazu, mit Bewegung zieht man nur ihn. */
  picksOnMove: SceneTarget | null;
}

/** Die Szene im Kleinen: Ziele wählen, ziehen und an den Ecken skalieren. */
export function SceneStage({ sceneKey, sceneSize, mainSize, alerts, hasTopfi, widgets, media, background, active, selectedId, selection, picksSeveral,
  onTargets, stageTargets, positions, frameOf, placeOf, topfiFrame, topfiSubtitles, topfiPreviewUrl, isReady, isBusy, dragPreview, onDragPreview,
  onSelect, onToggle, onOpen, commitAlerts, commitTopfi, commitWidget }: SceneStageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const activeDrag = useRef<ActiveDrag | null>(null);
  const suppressNextClick = useRef(false);
  const suppressNextClickTimer = useRef<number | null>(null);
  const image = useMemo(() => sceneBackgroundStyle(background, media), [background, media]);
  const labelPositions = useMemo(() => stackLabels(positions.filter(({ id }) => !isWidgetTarget(parseTarget(id)))
    .map(({ id, x, y }) => ({ id, x: dragPreview?.get(id)?.x ?? x, y: dragPreview?.get(id)?.y ?? y })), selectedId),
  [dragPreview, positions, selectedId]);

  const toggles = useCallback((event: Parameters<typeof addsToSelection>[0], target: SceneTarget): target is number =>
    typeof target === "number" && (picksSeveral || addsToSelection(event)), [picksSeveral]);

  const cycleFocusAtPoint = useCallback((clientX: number, clientY: number): void => {
    const bounds = stageRef.current?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
    const x = (clientX - bounds.left) / bounds.width * 100;
    const y = (clientY - bounds.top) / bounds.height * 100;
    const hitIds = targetsAt(positions, x, y);
    if (hitIds.length === 0) return;
    const currentIndex = hitIds.findIndex((id) => id === selectedId);
    const next = hitIds[(currentIndex + 1) % hitIds.length];
    if (next !== undefined) {
      onSelect(next);
      const target = [...(stageRef.current?.querySelectorAll<HTMLElement>("[data-scene-id]") ?? [])]
        .find((element) => element.dataset.sceneId === String(next));
      target?.focus({ preventScroll: true });
    }
  }, [positions, onSelect, selectedId]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const pointerDown = (event: PointerEvent): void => {
      suppressNextClick.current = false;
      if (suppressNextClickTimer.current !== null) window.clearTimeout(suppressNextClickTimer.current);
      if ((stage.ownerDocument.defaultView?.innerWidth ?? 1440) < 900) return;
      const target = event.target as HTMLElement;
      const element = target.closest<HTMLElement>("[data-scene-id]");
      const id = element?.dataset.sceneId;
      if (!element || !id) return;
      const sceneTarget = parseTarget(id);
      if (!isReady(sceneTarget)) return;
      const isChosen = selection.includes(sceneTarget);
      const joins = !isChosen && toggles(event, sceneTarget);
      // Mehrere Gewählte bleiben es, bis klar ist, dass niemand sie zusammen zieht.
      if (!isChosen && !joins) onSelect(sceneTarget);
      const handle = target.closest<HTMLElement>("[data-scene-resize]")?.dataset.sceneResize ?? "";
      const moving = isChosen ? selection : [sceneTarget];
      if (moving.some(isBusy)) return;
      const parts = positions.filter((item) => moving.includes(parseTarget(item.id))).map((item): DragPart => {
        const geometry = { x: item.x, y: item.y, w: item.w, h: item.h };
        return { id: item.id, alert: alerts.find((alert) => String(alert.id) === item.id) ?? null, original: geometry, current: geometry };
      });
      if (!parts.some((part) => part.id === id)) return;
      const alert = alerts.find((item) => item.id === sceneTarget);
      const frame = alert ? frameOf(alert) : null;
      const startTopfi = id === "topfi" ? { ...topfiFrame } : null;
      const widget = widgets.find((item) => widgetTarget(item) === sceneTarget) ?? null;
      const aspect = frame ? frame.w / frame.h : widget ? aspectOfWidget(widget) : 1;
      activeDrag.current = { scene: sceneKey, id, handle, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
        parts, topfiFrame: startTopfi, widget, aspect, captureElement: element, captured: false, moved: false, altKey: event.altKey,
        picksOnMove: joins ? sceneTarget : null };
    };

    const pointerMove = (event: PointerEvent): void => {
      const drag = activeDrag.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= 3) {
        drag.moved = true;
        try { drag.captureElement.setPointerCapture(event.pointerId); drag.captured = true; }
        catch { /* Pointer capture is optional in test environments. */ }
        event.preventDefault();
        if (drag.picksOnMove !== null) onSelect(drag.picksOnMove);
      }
      if (!drag.moved) return;
      const bounds = stage.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return;
      const dx = (event.clientX - drag.startX) / bounds.width * 100;
      const dy = (event.clientY - drag.startY) / bounds.height * 100;
      const result = moveParts(drag, positions, dx, dy, sceneSize, event.altKey);
      if (!stage.querySelector<HTMLElement>(`[data-scene-id="${drag.id}"]`)) return;
      const guideLayer = stage.querySelector<HTMLElement>("[data-scene-guides]");
      if (guideLayer) {
        guideLayer.replaceChildren();
        for (const guide of result.guides) {
          const line = stage.ownerDocument.createElement("i");
          line.className = guide.axis === "x" ? "snap-guide snap-guide-x" : "snap-guide snap-guide-y";
          line.style[guide.axis === "x" ? "left" : "top"] = `${String(guide.value)}%`;
          guideLayer.appendChild(line);
        }
      }
      drag.parts = drag.parts.map((part, index) => ({ ...part, current: result.geometries[index]! }));
      onDragPreview(new Map(drag.parts.map((part) => [part.id, part.current])));
    };

    const pointerUp = (event: PointerEvent): void => {
      const current = activeDrag.current;
      if (!current || event.pointerId !== current.pointerId) return;
      activeDrag.current = null;
      onDragPreview(null);
      stage.querySelector<HTMLElement>("[data-scene-guides]")?.replaceChildren();
      if (current.moved) {
        suppressNextClick.current = true;
        suppressNextClickTimer.current = window.setTimeout(() => {
          suppressNextClick.current = false;
          suppressNextClickTimer.current = null;
        }, 0);
      }
      if (current.parts.every((part) => JSON.stringify(part.current) === JSON.stringify(part.original))) {
        if (!current.moved && current.altKey) {
          cycleFocusAtPoint(event.clientX, event.clientY);
          suppressNextClick.current = true;
          suppressNextClickTimer.current = window.setTimeout(() => {
            suppressNextClick.current = false;
            suppressNextClickTimer.current = null;
          }, 0);
        }
        return;
      }
      const places = current.parts.map(({ current: { x, y, w } }) => ({ x, y, sw: w }));
      if (current.topfiFrame) void commitTopfi(current.scene, current.topfiFrame, places[0]!);
      else if (current.widget) void commitWidget(current.scene, current.widget, places[0]!);
      else void commitAlerts(current.scene, current.parts.flatMap(({ alert }, index) => alert ? [{ start: alert, place: places[index]! }] : []));
    };

    const pointerCancel = (event: PointerEvent): void => {
      const current = activeDrag.current;
      if (!current || event.pointerId !== current.pointerId) return;
      activeDrag.current = null;
      onDragPreview(null);
      suppressNextClick.current = false;
      stage.querySelector<HTMLElement>("[data-scene-guides]")?.replaceChildren();
      for (const { id, original } of current.parts) placeElement(stage, id, original);
    };

    stage.addEventListener("pointerdown", pointerDown);
    stage.ownerDocument.addEventListener("pointermove", pointerMove);
    stage.ownerDocument.addEventListener("pointerup", pointerUp);
    stage.ownerDocument.addEventListener("pointercancel", pointerCancel);
    return () => {
      if (suppressNextClickTimer.current !== null) window.clearTimeout(suppressNextClickTimer.current);
      stage.removeEventListener("pointerdown", pointerDown);
      stage.ownerDocument.removeEventListener("pointermove", pointerMove);
      stage.ownerDocument.removeEventListener("pointerup", pointerUp);
      stage.ownerDocument.removeEventListener("pointercancel", pointerCancel);
    };
  }, [alerts, positions, frameOf, isBusy, isReady, commitAlerts, onSelect, commitTopfi,
    commitWidget, onDragPreview, sceneKey, sceneSize, selection, toggles, topfiFrame, widgets, cycleFocusAtPoint]);

  useEffect(() => {
    const drag = activeDrag.current;
    if (!drag?.parts.some((part) => isBusy(parseTarget(part.id)))) return;
    activeDrag.current = null;
    onDragPreview(null);
    const stage = stageRef.current;
    if (!stage) return;
    stage.querySelector<HTMLElement>("[data-scene-guides]")?.replaceChildren();
    for (const { id } of drag.parts) {
      const geometry = positions.find((item) => item.id === id);
      if (geometry) placeElement(stage, id, geometry);
    }
    if (drag.captured) {
      try { drag.captureElement.releasePointerCapture(drag.pointerId); }
      catch { /* Pointer capture is optional in test environments. */ }
    }
  }, [positions, isBusy, onDragPreview]);

  function click(event: ReactMouseEvent, target: SceneTarget): void {
    if (suppressNextClick.current) { suppressNextClick.current = false; event.stopPropagation(); }
    else if (event.altKey) { event.stopPropagation(); cycleFocusAtPoint(event.clientX, event.clientY); }
    else if (toggles(event, target)) onToggle(target);
    else onSelect(target);
  }

  const onKey = (event: ReactKeyboardEvent<HTMLElement>, target: SceneTarget): void =>
    selectOnKey(event, () => { if (toggles(event, target)) onToggle(target); else onSelect(target); });

  const topfiDisabled = !isReady("topfi") || isBusy("topfi");
  const topfiDrag = dragPreview?.get("topfi");
  return <div ref={stageRef} className="scene-stage" data-scene-stage data-bg={image.dataBg}
    aria-label="Konfigurierte Szene" data-crowded={alerts.filter(({ id }) => stageTargets.has(id)).length > 12 ? "" : undefined}
    onPointerDownCapture={commitFocusedNumber} style={{ aspectRatio: `${String(sceneSize.w)} / ${String(sceneSize.h)}`,
      "--scene-ratio": String(sceneSize.w / sceneSize.h), ...image.style } as CSSProperties}>
    {alerts.map((alert) => {
      if (!stageTargets.has(alert.id)) return null;
      const frame = frameOf(alert);
      const dragGeometry = dragPreview?.get(String(alert.id));
      const geometry = alertGeometry(frame, sceneSize);
      const selected = selection.includes(alert.id);
      const frameDisabled = !isReady(alert.id) || isBusy(alert.id);
      return <div key={alert.id} className={`scene-frame${selected ? " is-selected" : " is-outline"}${onTargets.has(alert.id) ? "" : " is-off"}`} data-scene-id={alert.id}
        data-scene-alert={alert.id} role="group" aria-label={`${alert.name} in der Szene${selected && (picksSeveral || selection.length > 1) ? ", gewählt" : ""}`}
        aria-disabled={frameDisabled} tabIndex={frameDisabled ? -1 : 0}
        style={{ left: `${String(dragGeometry?.x ?? frame.x)}%`, top: `${String(dragGeometry?.y ?? frame.y)}%`,
          width: `${String(dragGeometry?.w ?? frame.sw)}%`,
          aspectRatio: `${String(frame.w)} / ${String(frame.h)}`, zIndex: selected ? 10 : 1 }}
        onClick={(event) => click(event, alert.id)} onKeyDown={(event) => onKey(event, alert.id)}
        onDoubleClick={(event) => { if (!toggles(event, alert.id)) onOpen(alert); }}>
        {selected && active && <AlertContent alert={alert} media={media} mainSize={mainSize} />}
        {selected && selection.length === 1 && <CornerHandles name={alert.name} disabled={frameDisabled} />}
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
    {/* Unter den Alerts wie im Overlay. Seinen Namen trägt nur eines, das hier aus ist oder noch nichts zeigt. */}
    {widgets.map((widget) => {
      const target = widgetTarget(widget);
      if (!stageTargets.has(target)) return null;
      const isOn = onTargets.has(target);
      const place = placeOf(widget);
      const dragGeometry = dragPreview?.get(target);
      const selected = selectedId === target;
      const disabled = !isReady(target) || isBusy(target);
      return <div key={target} className={`scene-widget${selected ? " is-selected" : " is-outline"}${isOn ? "" : " is-off"}`} data-scene-id={target}
        role="group" aria-label={`${widget.name} in der Szene`} aria-disabled={disabled} tabIndex={disabled ? -1 : 0}
        style={{ left: `${String(dragGeometry?.x ?? place.x)}%`, top: `${String(dragGeometry?.y ?? place.y)}%`,
          width: `${String(dragGeometry?.w ?? place.sw)}%`, aspectRatio: String(aspectOfWidget(widget)), zIndex: selected ? 10 : 0 }}
        onClick={(event) => click(event, target)} onKeyDown={(event) => onKey(event, target)}>
        {isWidgetEmpty(widget) ? <span className="scene-widget-name">{widget.name}</span>
          : active && <WidgetScenePreview id={widget.id} kind={widget.kind} name={widget.name} settings={widget.settings} media={media} />}
        {!isOn && !isWidgetEmpty(widget) && <span className="scene-frame-name">{widget.name} · ausgeblendet</span>}
        {selected && <CornerHandles name={widget.name} disabled={disabled} />}
      </div>;
    })}
    {alerts.map((alert) => {
      if (!stageTargets.has(alert.id)) return null;
      const label = labelPositions.get(String(alert.id));
      if (!label) return null;
      return <span key={`scene-label-${String(alert.id)}`} className={`scene-frame-name${selection.includes(alert.id) ? " is-selected" : ""}`} data-scene-label={alert.id}
        style={{ left: `${String(label.x)}%`, top: `calc(${String(label.y)}% + ${String(3 + label.stackIndex * 19)}px)`,
          zIndex: selection.includes(alert.id) ? 11 : 9 }}>{alert.name}{onTargets.has(alert.id) ? "" : " · aus"}</span>;
    })}
    {hasTopfi && stageTargets.has("topfi") && (() => {
      const label = labelPositions.get("topfi");
      return label && <span className="scene-frame-name" data-scene-label="topfi"
        style={{ left: `${String(label.x)}%`, top: `calc(${String(label.y)}% + ${String(3 + label.stackIndex * 19)}px)`,
          zIndex: selectedId === "topfi" ? 11 : 9 }}>Topfi</span>;
    })()}
    <div className="scene-guides" data-scene-guides aria-hidden="true" />
  </div>;
}

/** Was ein Alert zeigt. Eigene Komponente, damit ein Zug an vielen ihren Inhalt nicht jedes Mal neu rechnet. */
const AlertContent = memo(function AlertContent({ alert, media, mainSize }: {
  alert: EditorAlert; media: readonly EditorMedia[]; mainSize: CanvasSize;
}) {
  const scene = useMemo(() => resolveEditorScene(alert.doc, media, mainSize, tilePreviewType(alert), "normal"), [alert, mainSize, media]);
  return <ScenePreview scene={scene} canvasSize={scene.canvas} className="scene-frame-preview" canvasClassName="alert-preview-canvas"
    ariaLabel={`Vorschau: ${alert.name}`} ttsActive={alert.doc.tts.enabled} active />;
});

/** Wohin die bewegten Ziele kommen; `dx` und `dy` in Prozent der Szene seit dem Druck. */
function moveParts({ parts, id, handle, aspect }: ActiveDrag, positions: readonly PositionedLayer[], dx: number, dy: number,
  sceneSize: CanvasSize, noSnap: boolean): { geometries: Geometry[]; guides: SnapGuide[] } {
  if (parts.length > 1) return dragTogether(parts.map((part) => part.original),
    positions.filter((item) => !parts.some((part) => part.id === item.id)), dx, dy, noSnap);
  const { original } = parts[0]!;
  const ratio = aspect * (sceneSize.h / sceneSize.w);
  const { geometry, guides } = handle
    ? snapResizeGeometry(positions, id, original, handle, resizeGeometry(original, handle, dx, dy, true, ratio), true, noSnap, 1, ratio)
    : snapGeometry(positions, id, { ...original, x: original.x + dx, y: original.y + dy }, noSnap);
  return { geometries: [clampGeometry(geometry)], guides };
}

function placeElement(stage: HTMLElement, id: string, { x, y, w }: Geometry): void {
  const element = stage.querySelector<HTMLElement>(`[data-scene-id="${id}"]`);
  if (element) Object.assign(element.style, { left: `${String(x)}%`, top: `${String(y)}%`, width: `${String(w)}%` });
}

/** Focus alone selects nothing: tabbing past would hand the shared fields to another target. */
export function selectOnKey(event: ReactKeyboardEvent<HTMLElement>, select: () => void): void {
  if ((event.key !== "Enter" && event.key !== " ") || event.target !== event.currentTarget) return;
  event.preventDefault();
  if (!event.repeat) select();
}

function CornerHandles({ name, disabled }: { name: string; disabled?: boolean }) {
  return <>{(["nw", "ne", "se", "sw"] as const).map((handle) => <button key={handle} type="button"
    className={`scene-resize-handle resize-${handle}`} data-scene-resize={handle} aria-label={`${name} skalieren ${handle}`}
    disabled={disabled} />)}</>;
}
