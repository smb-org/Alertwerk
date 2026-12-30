import { useCallback, useEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent } from "react";
import { clampGeometry, resizeGeometry, snapGeometry, snapResizeGeometry, type Geometry, type PositionedLayer } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import { resolveEditorScene, tilePreviewType, type EditorAlert, type EditorMedia } from "../editor/preview";
import { sceneBackgroundStyle, type SceneBackground } from "../editor/SceneBackground";
import { ScenePreview } from "../editor/ScenePreview";
import { TopfiWidgetPreview } from "../editor/TopfiWidgetPreview";
import { WidgetScenePreview } from "../editor/WidgetScenePreview";
import { isWidgetEmpty } from "../widgets/widget-texts";
import { alertGeometry, aspectOfWidget, isWidgetTarget, parseTarget, stackLabels, targetsAt, widgetTarget, type SceneTarget,
  type TopfiFrame } from "./scene-geometry";
import { commitFocusedNumber } from "./SceneValues";
import type { PlacementCommits } from "./use-scene-placements";

/** Wo ein Ziel während einer Geste steht, noch ungespeichert. */
export interface DragPreview { id: string; geometry: Geometry }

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
  selectedId: SceneTarget | null;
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
  onOpen: (alert: EditorAlert) => void;
}

interface ActiveDrag {
  /** Die Szene, in der die Geste begann. */
  scene: string;
  id: string;
  handle: string;
  pointerId: number;
  startX: number;
  startY: number;
  original: Geometry;
  current: Geometry;
  alert: EditorAlert | null;
  frame: AlertFrame | null;
  topfiFrame: TopfiFrame | null;
  widget: WidgetView | null;
  /** Breite durch Höhe in Pixeln. */
  aspect: number;
  captureElement: HTMLElement;
  captured: boolean;
  moved: boolean;
  altKey: boolean;
}

/** Die Szene im Kleinen: Ziele wählen, ziehen und an den Ecken skalieren. */
export function SceneStage({ sceneKey, sceneSize, mainSize, alerts, hasTopfi, widgets, media, background, active, selectedId, onTargets, stageTargets,
  positions, frameOf, placeOf, topfiFrame, topfiSubtitles, topfiPreviewUrl, isReady, isBusy, dragPreview, onDragPreview, onSelect, onOpen,
  commitAlert, commitTopfi, commitWidget }: SceneStageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const activeDrag = useRef<ActiveDrag | null>(null);
  const suppressNextClick = useRef(false);
  const suppressNextClickTimer = useRef<number | null>(null);
  const image = useMemo(() => sceneBackgroundStyle(background, media), [background, media]);
  const selectedAlert = alerts.find((alert) => alert.id === selectedId) ?? null;
  const selectedScene = useMemo(() => selectedAlert
    ? resolveEditorScene(selectedAlert.doc, media, mainSize, tilePreviewType(selectedAlert), "normal") : null,
  [mainSize, media, selectedAlert]);
  const labelPositions = useMemo(() => stackLabels(positions.filter(({ id }) => !isWidgetTarget(parseTarget(id)))
    .map(({ id, x, y }) => dragPreview?.id === id ? { id, x: dragPreview.geometry.x, y: dragPreview.geometry.y } : { id, x, y }), selectedId),
  [dragPreview, positions, selectedId]);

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
      if (sceneTarget !== selectedId) onSelect(sceneTarget);
      if (isBusy(sceneTarget)) return;
      const handle = target.closest<HTMLElement>("[data-scene-resize]")?.dataset.sceneResize ?? "";
      const geometry = positions.find((item) => item.id === id);
      if (!geometry) return;
      const alert = alerts.find((item) => item.id === sceneTarget) ?? null;
      const frame = alert ? frameOf(alert) : null;
      const startTopfi = id === "topfi" ? { ...topfiFrame } : null;
      const widget = widgets.find((item) => widgetTarget(item) === sceneTarget) ?? null;
      const aspect = frame ? frame.w / frame.h : widget ? aspectOfWidget(widget) : 1;
      activeDrag.current = { scene: sceneKey, id, handle, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
        original: { x: geometry.x, y: geometry.y, w: geometry.w, h: geometry.h },
        current: { x: geometry.x, y: geometry.y, w: geometry.w, h: geometry.h }, alert, frame,
        topfiFrame: startTopfi, widget, aspect, captureElement: element, captured: false, moved: false, altKey: event.altKey };
    };

    const pointerMove = (event: PointerEvent): void => {
      const drag = activeDrag.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= 3) {
        drag.moved = true;
        try { drag.captureElement.setPointerCapture(event.pointerId); drag.captured = true; }
        catch { /* Pointer capture is optional in test environments. */ }
        event.preventDefault();
      }
      if (!drag.moved) return;
      const bounds = stage.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return;
      const dx = (event.clientX - drag.startX) / bounds.width * 100;
      const dy = (event.clientY - drag.startY) / bounds.height * 100;
      const ratio = drag.aspect * (sceneSize.h / sceneSize.w);
      const proposed = drag.handle
        ? resizeGeometry(drag.original, drag.handle, dx, dy, true, ratio)
        : { ...drag.original, x: drag.original.x + dx, y: drag.original.y + dy };
      const result = drag.handle
        ? snapResizeGeometry(positions, drag.id, drag.original, drag.handle, proposed, true, event.altKey, 1, ratio)
        : snapGeometry(positions, drag.id, proposed, event.altKey);
      const next = clampGeometry(result.geometry);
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
      drag.current = next;
      onDragPreview({ id: drag.id, geometry: next });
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
      if (JSON.stringify(current.current) === JSON.stringify(current.original)) {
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
      if (current.id === "topfi" && current.topfiFrame) {
        commitTopfi(current.scene, current.topfiFrame,
          { x: current.current.x, y: current.current.y, sw: current.current.w });
      } else if (current.widget) {
        commitWidget(current.scene, current.widget, { x: current.current.x, y: current.current.y, sw: current.current.w });
      } else if (current.alert && current.frame) {
        commitAlert(current.scene, current.alert, { x: current.current.x, y: current.current.y, sw: current.current.w });
      }
    };

    const pointerCancel = (event: PointerEvent): void => {
      const current = activeDrag.current;
      if (!current || event.pointerId !== current.pointerId) return;
      activeDrag.current = null;
      onDragPreview(null);
      suppressNextClick.current = false;
      stage.querySelector<HTMLElement>("[data-scene-guides]")?.replaceChildren();
      const element = stage.querySelector<HTMLElement>(`[data-scene-id="${current.id}"]`);
      if (element) Object.assign(element.style, { left: `${String(current.original.x)}%`, top: `${String(current.original.y)}%`,
        width: `${String(current.original.w)}%` });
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
  }, [alerts, positions, frameOf, isBusy, isReady, commitAlert, onSelect, commitTopfi,
    commitWidget, onDragPreview, sceneKey, sceneSize, selectedId, topfiFrame, widgets, cycleFocusAtPoint]);

  useEffect(() => {
    const drag = activeDrag.current;
    if (!drag || !isBusy(parseTarget(drag.id))) return;
    activeDrag.current = null;
    onDragPreview(null);
    const stage = stageRef.current;
    if (!stage) return;
    stage.querySelector<HTMLElement>("[data-scene-guides]")?.replaceChildren();
    const geometry = positions.find((item) => item.id === drag.id);
    const element = stage.querySelector<HTMLElement>(`[data-scene-id="${drag.id}"]`);
    if (geometry && element) Object.assign(element.style, {
      left: `${String(geometry.x)}%`, top: `${String(geometry.y)}%`, width: `${String(geometry.w)}%`
    });
    if (drag.captured) {
      try { drag.captureElement.releasePointerCapture(drag.pointerId); }
      catch { /* Pointer capture is optional in test environments. */ }
    }
  }, [positions, isBusy, onDragPreview]);

  function click(event: ReactMouseEvent, target: SceneTarget): void {
    if (suppressNextClick.current) { suppressNextClick.current = false; event.stopPropagation(); }
    else if (event.altKey) { event.stopPropagation(); cycleFocusAtPoint(event.clientX, event.clientY); }
    else onSelect(target);
  }

  const topfiDisabled = !isReady("topfi") || isBusy("topfi");
  const topfiDrag = dragPreview?.id === "topfi" ? dragPreview.geometry : null;
  return <div ref={stageRef} className="scene-stage" data-scene-stage data-bg={image.dataBg}
    aria-label="Konfigurierte Szene" data-crowded={alerts.filter(({ id }) => stageTargets.has(id)).length > 12 ? "" : undefined}
    onPointerDownCapture={commitFocusedNumber} style={{ aspectRatio: `${String(sceneSize.w)} / ${String(sceneSize.h)}`,
      "--scene-ratio": String(sceneSize.w / sceneSize.h), ...image.style } as CSSProperties}>
    {alerts.map((alert) => {
      if (!stageTargets.has(alert.id)) return null;
      const frame = frameOf(alert);
      const dragGeometry = dragPreview?.id === String(alert.id) ? dragPreview.geometry : null;
      const geometry = alertGeometry(frame, sceneSize);
      const selected = selectedId === alert.id;
      const frameDisabled = !isReady(alert.id) || isBusy(alert.id);
      return <div key={alert.id} className={`scene-frame${selected ? " is-selected" : " is-outline"}${onTargets.has(alert.id) ? "" : " is-off"}`} data-scene-id={alert.id}
        data-scene-alert={alert.id} role="group" aria-label={`${alert.name} in der Szene`}
        aria-disabled={frameDisabled} tabIndex={frameDisabled ? -1 : 0}
        style={{ left: `${String(dragGeometry?.x ?? frame.x)}%`, top: `${String(dragGeometry?.y ?? frame.y)}%`,
          width: `${String(dragGeometry?.w ?? frame.sw)}%`,
          aspectRatio: `${String(frame.w)} / ${String(frame.h)}`, zIndex: selected ? 10 : 1 }}
        onClick={(event) => click(event, alert.id)} onKeyDown={(event) => selectOnKey(event, () => onSelect(alert.id))}
        onDoubleClick={() => onOpen(alert)}>
        {selected && active && selectedScene && <ScenePreview scene={selectedScene} canvasSize={selectedScene.canvas}
          className="scene-frame-preview" canvasClassName="alert-preview-canvas" ariaLabel={`Vorschau: ${alert.name}`}
          ttsActive={selectedAlert?.doc.tts.enabled ?? false} active />}
        {selected && <CornerHandles name={alert.name} disabled={frameDisabled} />}
        <span className="sr-only" data-scene-frame-geometry>{geometry.x},{geometry.y},{geometry.w},{geometry.h}</span>
      </div>;
    })}
    {hasTopfi && stageTargets.has("topfi") && <div className={`scene-topfi${selectedId === "topfi" ? " is-selected" : " is-outline"}`} data-scene-id="topfi" data-scene-topfi
      role="group" aria-label="Topfi in der Szene" title="Topfi · festes Widget" aria-disabled={topfiDisabled}
      tabIndex={topfiDisabled ? -1 : 0}
      style={{ left: `${String(topfiDrag?.x ?? topfiFrame.x)}%`, top: `${String(topfiDrag?.y ?? topfiFrame.y)}%`,
        width: `${String(topfiDrag?.w ?? topfiFrame.sw)}%`, aspectRatio: "1 / 1", zIndex: selectedId === "topfi" ? 10 : 3 }}
      onClick={(event) => click(event, "topfi")} onKeyDown={(event) => selectOnKey(event, () => onSelect("topfi"))}>
      {selectedId === "topfi" && active && <TopfiWidgetPreview previewUrl={topfiPreviewUrl} subtitles={topfiSubtitles} />}
      {selectedId === "topfi" && <CornerHandles name="Topfi" disabled={topfiDisabled} />}
    </div>}
    {/* Unter den Alerts wie im Overlay. Seinen Namen trägt nur eines, das hier aus ist oder noch nichts zeigt. */}
    {widgets.map((widget) => {
      const target = widgetTarget(widget);
      if (!stageTargets.has(target)) return null;
      const isOn = onTargets.has(target);
      const place = placeOf(widget);
      const dragGeometry = dragPreview?.id === target ? dragPreview.geometry : null;
      const selected = selectedId === target;
      const disabled = !isReady(target) || isBusy(target);
      return <div key={target} className={`scene-widget${selected ? " is-selected" : " is-outline"}${isOn ? "" : " is-off"}`} data-scene-id={target}
        role="group" aria-label={`${widget.name} in der Szene`} aria-disabled={disabled} tabIndex={disabled ? -1 : 0}
        style={{ left: `${String(dragGeometry?.x ?? place.x)}%`, top: `${String(dragGeometry?.y ?? place.y)}%`,
          width: `${String(dragGeometry?.w ?? place.sw)}%`, aspectRatio: String(aspectOfWidget(widget)), zIndex: selected ? 10 : 0 }}
        onClick={(event) => click(event, target)} onKeyDown={(event) => selectOnKey(event, () => onSelect(target))}>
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
      return <span key={`scene-label-${String(alert.id)}`} className={`scene-frame-name${selectedId === alert.id ? " is-selected" : ""}`} data-scene-label={alert.id}
        style={{ left: `${String(label.x)}%`, top: `calc(${String(label.y)}% + ${String(3 + label.stackIndex * 19)}px)`,
          zIndex: selectedId === alert.id ? 11 : 9 }}>{alert.name}{onTargets.has(alert.id) ? "" : " · aus"}</span>;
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

/** Focus alone selects nothing: tabbing past would hand the shared fields to another target. */
export function selectOnKey(event: ReactKeyboardEvent<HTMLElement>, select: () => void): void {
  if ((event.key !== "Enter" && event.key !== " ") || event.target !== event.currentTarget) return;
  event.preventDefault();
  select();
}

function CornerHandles({ name, disabled }: { name: string; disabled?: boolean }) {
  return <>{(["nw", "ne", "se", "sw"] as const).map((handle) => <button key={handle} type="button"
    className={`scene-resize-handle resize-${handle}`} data-scene-resize={handle} aria-label={`${name} skalieren ${handle}`}
    disabled={disabled} />)}</>;
}
