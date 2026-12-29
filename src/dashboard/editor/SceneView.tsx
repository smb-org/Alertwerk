import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { clampGeometry, cropFrameToContentDetailed, resizeGeometry, snapGeometry, snapResizeGeometry, type CropClampField,
  type Geometry, type PositionedLayer } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import { widgetKindInfo, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import { sceneBackgroundStyle, type SceneBackground } from "./SceneBackground";
import { ScenePreview } from "./ScenePreview";
import { TopfiWidgetPreview } from "./TopfiWidgetPreview";
import { WidgetScenePreview } from "./WidgetScenePreview";
import { resolveEditorScene, tilePreviewType, type EditorAlert, type EditorMedia } from "./preview";
import { confirmLive, mayBeLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { eventLine, Glyph } from "../event-log/icons";
import { clampWidgetPlace } from "../widgets/widget-data";
import { isWidgetEmpty } from "../widgets/widget-texts";

export interface SceneViewProps {
  alerts: readonly EditorAlert[];
  media: readonly EditorMedia[];
  savedSceneSize: CanvasSize;
  pendingFrames: Readonly<Record<number, AlertFrame>>;
  placementReady: boolean;
  topfiPlacementReady: boolean;
  disabledAlertIds: ReadonlySet<number>;
  topfiDisabled: boolean;
  widgets: readonly WidgetView[];
  /** Neuer Platz eines Widgets, solange er gespeichert wird. */
  pendingWidgetPlace: { id: number; place: WidgetPlace } | null;
  widgetPlacementReady: boolean;
  widgetsDisabled: boolean;
  selectedId: SceneTarget | null;
  hiddenTargets: ReadonlySet<SceneTarget>;
  visibleTargetCount: number;
  active?: boolean;
  topfiFrame: { x: number; y: number; sw: number };
  topfiSubtitles?: boolean;
  topfiPreviewUrl?: string;
  background?: SceneBackground;
  onSelect: (id: SceneTarget) => void;
  onToggleVisibility: (id: SceneTarget) => void;
  onShowAll: () => void;
  onShowOnly: (target: SceneTarget) => void;
  onOpen: (alert: EditorAlert) => void;
  onAlertPlacementCommit: (alert: EditorAlert, frame: AlertFrame, doc?: EditorAlert["doc"], confirmed?: true) => unknown;
  onTopfiPlacementCommit: (start: { x: number; y: number; sw: number }, frame: { x: number; y: number; sw: number }) => unknown;
  /** `start` ist der Stand, mit dem die Geste begann. */
  onWidgetPlacementCommit: (start: WidgetView, place: WidgetPlace) => unknown;
  /** A keyboard move that still rests: `flush` writes it at once, `null` once nothing waits. */
  onNudgeChange: (flush: (() => unknown) | null) => void;
}

interface SceneGeometry extends Geometry { id: string }
interface SceneLabelPosition { x: number; y: number; stackIndex: number }
interface CropWarning {
  alert: EditorAlert;
  doc: EditorAlert["doc"];
  left: number;
  top: number;
  changes: string[];
  trigger: HTMLButtonElement;
}

/** Ein Alert über seine ID, Topfi oder ein Widget. */
export type SceneTarget = number | "topfi" | `widget:${number}`;

/** Ein Klick, der die Szene für ein Ziel öffnet. Die eigene Kennung macht auch den zweiten Klick wirksam. */
export interface SceneRequest { id: number; target: SceneTarget }

interface ActiveDrag {
  id: string;
  handle: string;
  pointerId: number;
  startX: number;
  startY: number;
  original: Geometry;
  current: Geometry;
  alert: EditorAlert | null;
  frame: AlertFrame | null;
  topfiFrame: { x: number; y: number; sw: number } | null;
  widget: WidgetView | null;
  /** Breite durch Höhe in Pixeln. */
  aspect: number;
  captureElement: HTMLElement;
  captured: boolean;
  moved: boolean;
  altKey: boolean;
}

/** So lange müssen die Pfeiltasten ruhen, bis eine Verschiebung geschrieben wird. */
const NUDGE_REST_MS = 600;

export function SceneView({ alerts, media, savedSceneSize, pendingFrames, placementReady, topfiPlacementReady, disabledAlertIds, topfiDisabled,
  widgets, pendingWidgetPlace, widgetPlacementReady, widgetsDisabled, selectedId, hiddenTargets,
  visibleTargetCount, active = true, topfiFrame, topfiSubtitles = true, topfiPreviewUrl, background, onSelect, onOpen,
  onToggleVisibility, onShowAll, onShowOnly, onAlertPlacementCommit, onTopfiPlacementCommit, onWidgetPlacementCommit,
  onNudgeChange }: SceneViewProps) {
  const sceneStageRef = useRef<HTMLDivElement>(null);
  const activeDrag = useRef<ActiveDrag | null>(null);
  const [dragPreview, setDragPreview] = useState<{ id: string; geometry: Geometry } | null>(null);
  const suppressNextClick = useRef(false);
  const [listQuery, setListQuery] = useState("");
  const suppressNextClickTimer = useRef<number | null>(null);
  const cropWarningRef = useRef<HTMLDivElement>(null);
  // Die Rückfrage gehört zum gewählten Ziel: Wechselt es oder verlässt man die Szene, verfällt sie.
  const [cropState, setCropState] = useState<{ active: boolean; target: SceneTarget | null; warning: CropWarning | null }>(
    () => ({ active, target: selectedId, warning: null }));
  if (cropState.active !== active || cropState.target !== selectedId) setCropState({ active, target: selectedId, warning: null });
  const cropWarning = cropState.warning;
  const setCropWarning = useCallback((warning: CropWarning | null): void => setCropState({ active, target: selectedId, warning }), [active, selectedId]);
  const savedSceneSizeRef = useRef({ w: savedSceneSize.w, h: savedSceneSize.h });
  useLayoutEffect(() => {
    const previous = savedSceneSizeRef.current;
    if (previous.w !== savedSceneSize.w || previous.h !== savedSceneSize.h) {
      const warning = cropWarning;
      const activeElement = warning?.trigger.ownerDocument.activeElement;
      const focusIsInWarning = activeElement !== null && activeElement !== undefined && cropWarningRef.current?.contains(activeElement);
      setCropWarning(null);
      if (focusIsInWarning && warning?.trigger.isConnected) warning.trigger.focus({ preventScroll: true });
    }
    savedSceneSizeRef.current = { w: savedSceneSize.w, h: savedSceneSize.h };
  }, [cropWarning, savedSceneSize.h, savedSceneSize.w, setCropWarning]);
  useLayoutEffect(() => {
    const warning = cropWarning;
    if (!warning) return;
    cropWarningRef.current?.querySelector<HTMLButtonElement>("[data-crop-warning-cancel]")?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setCropWarning(null);
      warning.trigger.focus({ preventScroll: true });
    };
    warning.trigger.ownerDocument.addEventListener("keydown", onKeyDown);
    return () => warning.trigger.ownerDocument.removeEventListener("keydown", onKeyDown);
  }, [cropWarning, setCropWarning]);
  const image = useMemo(() => sceneBackgroundStyle(background, media), [background, media]);
  const selectedAlert = alerts.find((alert) => alert.id === selectedId) ?? null;
  const selectedWidget = widgets.find((widget) => widgetTarget(widget) === selectedId) ?? null;
  const selectedScene = useMemo(() => selectedAlert
    ? resolveEditorScene(selectedAlert.doc, media, savedSceneSize, tilePreviewType(selectedAlert), "normal") : null,
  [media, savedSceneSize, selectedAlert]);

  const frameForAlert = useCallback((alert: EditorAlert): AlertFrame =>
    pendingFrames[alert.id] ?? alert.doc.frame ?? defaultAlertFrame(undefined, savedSceneSize), [pendingFrames, savedSceneSize]);

  const geometryForAlert = useCallback((alert: EditorAlert): SceneGeometry => {
    const frame = frameForAlert(alert);
    return { id: String(alert.id), x: frame.x, y: frame.y, w: frame.sw,
      h: frame.sw * (savedSceneSize.w / savedSceneSize.h) * (frame.h / frame.w) };
  }, [frameForAlert, savedSceneSize]);

  const placeOfWidget = useCallback((widget: WidgetView): WidgetPlace =>
    pendingWidgetPlace?.id === widget.id ? pendingWidgetPlace.place : widget.place, [pendingWidgetPlace]);

  const isReady = useCallback((target: SceneTarget): boolean => target === "topfi" ? topfiPlacementReady
    : typeof target === "number" ? placementReady : widgetPlacementReady, [placementReady, topfiPlacementReady, widgetPlacementReady]);
  const isBusy = useCallback((target: SceneTarget): boolean => target === "topfi" ? topfiDisabled
    : typeof target === "number" ? disabledAlertIds.has(target) : widgetsDisabled, [disabledAlertIds, topfiDisabled, widgetsDisabled]);

  const allPositions = useCallback((): PositionedLayer[] => [
    ...alerts.filter((alert) => !hiddenTargets.has(alert.id)).map((alert) => geometryForAlert(alert)),
    ...(!hiddenTargets.has("topfi")
      ? [{ id: "topfi", x: topfiFrame.x, y: topfiFrame.y, w: topfiFrame.sw,
        h: topfiFrame.sw * savedSceneSize.w / savedSceneSize.h }]
      : []),
    ...widgets.filter((widget) => !hiddenTargets.has(widgetTarget(widget))).map((widget) => {
      const { x, y, sw } = placeOfWidget(widget);
      return { id: widgetTarget(widget), x, y, w: sw, h: sw * savedSceneSize.w / savedSceneSize.h / aspectOfWidget(widget) };
    })
  ], [alerts, geometryForAlert, hiddenTargets, placeOfWidget, savedSceneSize, topfiFrame, widgets]);

  const labelPositions = useMemo(() => {
    const labels = alerts.filter((alert) => !hiddenTargets.has(alert.id)).map((alert) => {
      const geometry = dragPreview?.id === String(alert.id) ? dragPreview.geometry : geometryForAlert(alert);
      return { id: String(alert.id), x: geometry.x, y: geometry.y };
    });
    if (!hiddenTargets.has("topfi")) labels.push({ id: "topfi",
      x: dragPreview?.id === "topfi" ? dragPreview.geometry.x : topfiFrame.x,
      y: dragPreview?.id === "topfi" ? dragPreview.geometry.y : topfiFrame.y });
    labels.sort((left, right) => Number(right.id === String(selectedId)) - Number(left.id === String(selectedId)));

    const groups: Array<{ x: number; y: number; count: number }> = [];
    const positions = new Map<string, SceneLabelPosition>();
    for (const label of labels) {
      let group = groups.find((candidate) => Math.abs(candidate.x - label.x) <= 2.5 && Math.abs(candidate.y - label.y) <= 2.5);
      if (!group) {
        group = { x: label.x, y: label.y, count: 0 };
        groups.push(group);
      }
      positions.set(label.id, { x: group.x, y: group.y, stackIndex: group.count });
      group.count++;
    }
    return positions;
  }, [alerts, dragPreview, geometryForAlert, hiddenTargets, selectedId, topfiFrame]);

  const cropAlert = (alert: EditorAlert, button: HTMLButtonElement): void => {
    setCropWarning(null);
    const cropped = cropFrameToContentDetailed(alert.doc, savedSceneSize);
    if (cropped.clamped && JSON.stringify(cropped.doc) === JSON.stringify(alert.doc)) {
      toast("Rahmen lässt sich nicht weiter verkleinern", "hint");
      return;
    }
    if (!cropped.doc.frame) return;
    if (!cropped.clamped) {
      setCropWarning(null);
      onAlertPlacementCommit(alert, cropped.doc.frame, cropped.doc);
      return;
    }
    if (mayBeLive()) {
      // Eine Frage statt zwei: die Zuschnitt-Warnung steht in der Stream-Rückfrage.
      const { frame } = cropped.doc;
      const warning = `Beim Zuschneiden werden Werte begrenzt: ${describeCropClamps(cropped.clampedFields).join(", ")}.`;
      void Promise.resolve(confirmLive("save", warning)).then((ok) => { if (ok) onAlertPlacementCommit(alert, frame, cropped.doc, true); });
      return;
    }
    const rect = button.getBoundingClientRect();
    const view = button.ownerDocument.defaultView;
    const width = Math.min(300, (view?.innerWidth ?? 1024) - 32);
    const estimatedHeight = 176;
    const top = rect.bottom + estimatedHeight + 8 < (view?.innerHeight ?? 768)
      ? rect.bottom + 8 : Math.max(8, rect.top - estimatedHeight - 8);
    const left = Math.max(16, Math.min(rect.right - width, (view?.innerWidth ?? 1024) - width - 16));
    setCropWarning({ alert, doc: cropped.doc, left, top, changes: describeCropClamps(cropped.clampedFields), trigger: button });
  };

  const cycleFocusAtPoint = useCallback((clientX: number, clientY: number): void => {
    const bounds = sceneStageRef.current?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
    const x = (clientX - bounds.left) / bounds.width * 100;
    const y = (clientY - bounds.top) / bounds.height * 100;
    const hitIds = allPositions().filter((item) => x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h)
      .map((item) => parseTarget(item.id))
      .sort((left, right) => layerOf(right) - layerOf(left) || numberOf(right) - numberOf(left));
    if (hitIds.length === 0) return;
    const currentIndex = hitIds.findIndex((id) => id === selectedId);
    const next = hitIds[(currentIndex + 1) % hitIds.length];
    if (next !== undefined) {
      onSelect(next);
      const target = [...(sceneStageRef.current?.querySelectorAll<HTMLElement>("[data-scene-id]") ?? [])]
        .find((element) => element.dataset.sceneId === String(next));
      target?.focus({ preventScroll: true });
    }
  }, [allPositions, onSelect, selectedId]);

  const nudge = useRef<{ id: SceneTarget; alert?: { alert: EditorAlert; frame: AlertFrame };
    topfi?: { x: number; y: number; sw: number }; widget?: WidgetView; next: { x: number; y: number }; commit: () => unknown; timer: number } | null>(null);
  const flushNudge = useCallback((): unknown => {
    const pending = nudge.current;
    if (!pending) return undefined;
    window.clearTimeout(pending.timer);
    nudge.current = null;
    setDragPreview(null);
    onNudgeChange(null);
    return pending.commit();
  }, [onNudgeChange]);
  // Beim Verlassen der Szene geht eine noch ruhende Verschiebung nicht verloren.
  useEffect(() => () => { flushNudge(); }, [flushNudge]);
  useEffect(() => { if (!active) flushNudge(); }, [active, flushNudge]);

  const handleNudge = useCallback((event: ReactKeyboardEvent<HTMLElement>): void => {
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
    const shown = allPositions().find((item) => item.id === String(selectedId));
    if (!shown) return;
    const pending = nudge.current;
    if (pending) window.clearTimeout(pending.timer);
    let geometry: Geometry;
    let commit: () => unknown;
    let next: { x: number; y: number };
    if (alert) {
      const base = pending?.alert ?? { alert, frame: frameForAlert(alert) };
      const from = pending?.next ?? base.frame;
      const moved = clampSceneAlert({ ...base.frame, x: from.x + dx, y: from.y + dy });
      next = moved;
      // `shown` is still the saved place, so the preview adds every step so far.
      geometry = { x: shown.x + moved.x - base.frame.x, y: shown.y + moved.y - base.frame.y, w: shown.w, h: shown.h };
      commit = () => onAlertPlacementCommit(base.alert, moved);
      nudge.current = { id: alert.id, alert: base, next, commit, timer: 0 };
    } else if (widget) {
      const base = pending?.widget ?? widget;
      const from = pending?.next ?? base.place;
      const moved = clampWidgetPlace({ ...base.place, x: from.x + dx, y: from.y + dy });
      next = moved;
      geometry = { x: moved.x, y: moved.y, w: shown.w, h: shown.h };
      commit = () => onWidgetPlacementCommit(base, moved);
      nudge.current = { id: selectedId, widget: base, next, commit, timer: 0 };
    } else {
      const base = pending?.topfi ?? { ...topfiFrame };
      const from = pending?.next ?? base;
      const moved = clampSceneTopfi({ ...base, x: from.x + dx, y: from.y + dy });
      next = moved;
      geometry = { x: moved.x, y: moved.y, w: shown.w, h: shown.h };
      commit = () => onTopfiPlacementCommit(base, moved);
      nudge.current = { id: "topfi", topfi: base, next, commit, timer: 0 };
    }
    setDragPreview({ id: String(selectedId), geometry });
    nudge.current.timer = window.setTimeout(flushNudge, NUDGE_REST_MS);
    onNudgeChange(flushNudge);
  }, [alerts, allPositions, flushNudge, frameForAlert, hiddenTargets, isBusy, isReady, onAlertPlacementCommit,
    onTopfiPlacementCommit, onNudgeChange, onWidgetPlacementCommit, selectedId, topfiFrame, widgets]);

  useEffect(() => {
    const stage = sceneStageRef.current;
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
      const geometry = allPositions().find((item) => item.id === id);
      if (!geometry) return;
      const alert = alerts.find((item) => item.id === sceneTarget) ?? null;
      const frame = alert ? frameForAlert(alert) : null;
      const startTopfi = id === "topfi" ? { ...topfiFrame } : null;
      const widget = widgets.find((item) => widgetTarget(item) === sceneTarget) ?? null;
      const aspect = frame ? frame.w / frame.h : widget ? aspectOfWidget(widget) : 1;
      activeDrag.current = { id, handle, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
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
      const positions = allPositions();
      const ratio = drag.aspect * (savedSceneSize.h / savedSceneSize.w);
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
      setDragPreview({ id: drag.id, geometry: next });
    };

    const pointerUp = (event: PointerEvent): void => {
      const current = activeDrag.current;
      if (!current || event.pointerId !== current.pointerId) return;
      activeDrag.current = null;
      setDragPreview(null);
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
        onTopfiPlacementCommit(current.topfiFrame,
          { x: current.current.x, y: current.current.y, sw: current.current.w });
      } else if (current.widget) {
        onWidgetPlacementCommit(current.widget, { x: current.current.x, y: current.current.y, sw: current.current.w });
      } else if (current.alert && current.frame) {
        onAlertPlacementCommit(current.alert, { ...current.frame, x: current.current.x, y: current.current.y,
          sw: current.current.w });
      }
    };

    const pointerCancel = (event: PointerEvent): void => {
      const current = activeDrag.current;
      if (!current || event.pointerId !== current.pointerId) return;
      activeDrag.current = null;
      setDragPreview(null);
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
  }, [alerts, allPositions, frameForAlert, isBusy, isReady, onAlertPlacementCommit, onSelect, onTopfiPlacementCommit,
    onWidgetPlacementCommit, savedSceneSize, selectedId, topfiFrame, widgets, cycleFocusAtPoint]);

  useEffect(() => {
    const drag = activeDrag.current;
    if (!drag || !isBusy(parseTarget(drag.id))) return;
    activeDrag.current = null;
    setDragPreview(null);
    const stage = sceneStageRef.current;
    if (!stage) return;
    stage.querySelector<HTMLElement>("[data-scene-guides]")?.replaceChildren();
    const geometry = allPositions().find((item) => item.id === drag.id);
    const element = stage.querySelector<HTMLElement>(`[data-scene-id="${drag.id}"]`);
    if (geometry && element) Object.assign(element.style, {
      left: `${String(geometry.x)}%`, top: `${String(geometry.y)}%`, width: `${String(geometry.w)}%`
    });
    if (drag.captured) {
      try { drag.captureElement.releasePointerCapture(drag.pointerId); }
      catch { /* Pointer capture is optional in test environments. */ }
    }
  }, [allPositions, isBusy]);

  return <>
    <section className="scene-view" data-scene-view aria-label="Szene" onKeyDown={handleNudge}>
    <div className="scene-view-layout">
      <div className="scene-stage-wrap">
        <div ref={sceneStageRef} className="scene-stage" data-scene-stage data-bg={image.dataBg}
          aria-label="Konfigurierte Szene" data-crowded={alerts.length - [...hiddenTargets].filter((target) => !isWidgetTarget(target)).length > 12 ? "" : undefined}
          onPointerDownCapture={commitFocusedNumber} style={{ aspectRatio: `${String(savedSceneSize.w)} / ${String(savedSceneSize.h)}`,
            "--scene-ratio": String(savedSceneSize.w / savedSceneSize.h), ...image.style } as CSSProperties}>
          {alerts.map((alert) => {
            if (hiddenTargets.has(alert.id)) return null;
            const frame = frameForAlert(alert);
            const dragGeometry = dragPreview?.id === String(alert.id) ? dragPreview.geometry : null;
            const geometry = geometryForAlert(alert);
            const selected = selectedId === alert.id;
            const frameDisabled = !placementReady || disabledAlertIds.has(alert.id);
            return <div key={alert.id} className={`scene-frame${selected ? " is-selected" : " is-outline"}`} data-scene-id={alert.id}
              data-scene-alert={alert.id} role="group" aria-label={`${alert.name} in der Szene`}
              aria-disabled={frameDisabled} tabIndex={frameDisabled ? -1 : 0}
              style={{ left: `${String(dragGeometry?.x ?? frame.x)}%`, top: `${String(dragGeometry?.y ?? frame.y)}%`,
                width: `${String(dragGeometry?.w ?? frame.sw)}%`,
                aspectRatio: `${String(frame.w)} / ${String(frame.h)}`, zIndex: selected ? 10 : 1 }}
              onClick={(event) => {
                if (suppressNextClick.current) { suppressNextClick.current = false; event.stopPropagation(); }
                else if (event.altKey) { event.stopPropagation(); cycleFocusAtPoint(event.clientX, event.clientY); }
                else onSelect(alert.id);
              }} onKeyDown={(event) => selectOnKey(event, () => onSelect(alert.id))}
              onDoubleClick={() => onOpen(alert)}>
              {selected && active && selectedScene && <ScenePreview scene={selectedScene} canvasSize={selectedScene.canvas}
                className="scene-frame-preview" canvasClassName="alert-preview-canvas" ariaLabel={`Vorschau: ${alert.name}`}
                ttsActive={selectedAlert?.doc.tts.enabled ?? false} active />}
              {selected && <CornerHandles name={alert.name} disabled={frameDisabled} />}
              <span className="sr-only" data-scene-frame-geometry>{geometry.x},{geometry.y},{geometry.w},{geometry.h}</span>
            </div>;
          })}
          {!hiddenTargets.has("topfi") && <div className={`scene-topfi${selectedId === "topfi" ? " is-selected" : " is-outline"}`} data-scene-id="topfi" data-scene-topfi
            role="group" aria-label="Topfi in der Szene" title="Topfi · festes Widget" aria-disabled={!topfiPlacementReady || topfiDisabled}
            tabIndex={!topfiPlacementReady || topfiDisabled ? -1 : 0}
            style={{ left: `${String(dragPreview?.id === "topfi" ? dragPreview.geometry.x : topfiFrame.x)}%`,
              top: `${String(dragPreview?.id === "topfi" ? dragPreview.geometry.y : topfiFrame.y)}%`,
              width: `${String(dragPreview?.id === "topfi" ? dragPreview.geometry.w : topfiFrame.sw)}%`, aspectRatio: "1 / 1",
              zIndex: selectedId === "topfi" ? 10 : 3 }} onClick={(event) => {
                if (suppressNextClick.current) { suppressNextClick.current = false; event.stopPropagation(); }
                else if (event.altKey) { event.stopPropagation(); cycleFocusAtPoint(event.clientX, event.clientY); }
                else onSelect("topfi");
              }} onKeyDown={(event) => selectOnKey(event, () => onSelect("topfi"))}>
            {selectedId === "topfi" && active && <TopfiWidgetPreview previewUrl={topfiPreviewUrl} subtitles={topfiSubtitles} />}
            {selectedId === "topfi" && <CornerHandles name="Topfi" disabled={!topfiPlacementReady || topfiDisabled} />}
          </div>}
          {/* Unter den Alerts wie im Overlay. Seinen Namen trägt nur eines, das noch nichts zeigt: Sonst wäre es nicht zu finden. */}
          {widgets.map((widget) => {
            const target = widgetTarget(widget);
            if (hiddenTargets.has(target)) return null;
            const place = placeOfWidget(widget);
            const dragGeometry = dragPreview?.id === target ? dragPreview.geometry : null;
            const selected = selectedId === target;
            const disabled = !isReady(target) || isBusy(target);
            return <div key={target} className={`scene-widget${selected ? " is-selected" : " is-outline"}`} data-scene-id={target}
              role="group" aria-label={`${widget.name} in der Szene`} aria-disabled={disabled} tabIndex={disabled ? -1 : 0}
              style={{ left: `${String(dragGeometry?.x ?? place.x)}%`, top: `${String(dragGeometry?.y ?? place.y)}%`,
                width: `${String(dragGeometry?.w ?? place.sw)}%`, aspectRatio: String(aspectOfWidget(widget)), zIndex: selected ? 10 : 0 }}
              onClick={(event) => {
                if (suppressNextClick.current) { suppressNextClick.current = false; event.stopPropagation(); }
                else if (event.altKey) { event.stopPropagation(); cycleFocusAtPoint(event.clientX, event.clientY); }
                else onSelect(target);
              }} onKeyDown={(event) => selectOnKey(event, () => onSelect(target))}>
              {isWidgetEmpty(widget) ? <span className="scene-widget-name">{widget.name}</span>
                : active && <WidgetScenePreview id={widget.id} kind={widget.kind} name={widget.name} settings={widget.settings} media={media} />}
              {selected && <CornerHandles name={widget.name} disabled={disabled} />}
            </div>;
          })}
          {alerts.map((alert) => {
            if (hiddenTargets.has(alert.id)) return null;
            const label = labelPositions.get(String(alert.id));
            if (!label) return null;
            return <span key={`scene-label-${String(alert.id)}`} className={`scene-frame-name${selectedId === alert.id ? " is-selected" : ""}`} data-scene-label={alert.id}
              style={{ left: `${String(label.x)}%`, top: `calc(${String(label.y)}% + ${String(3 + label.stackIndex * 19)}px)`,
                zIndex: selectedId === alert.id ? 11 : 9 }}>{alert.name}</span>;
          })}
          {!hiddenTargets.has("topfi") && (() => {
            const label = labelPositions.get("topfi");
            return label && <span className="scene-frame-name" data-scene-label="topfi"
              style={{ left: `${String(label.x)}%`, top: `calc(${String(label.y)}% + ${String(3 + label.stackIndex * 19)}px)`,
                zIndex: selectedId === "topfi" ? 11 : 9 }}>Topfi</span>;
          })()}
          <div className="scene-guides" data-scene-guides aria-hidden="true" />
        </div>
      </div>
      <div className="scene-list" aria-label="Szenenplatzierungen">
        {(() => {
          // Werte nur für das gewählte Ziel: eine feste Fläche über der Liste, damit beim Wählen nichts springt.
          if (selectedId === "topfi") {
            const disabled = !topfiPlacementReady || topfiDisabled;
            return <div className="scene-values" data-scene-values="topfi">
              <h2 title="Topfi">Topfi</h2>
              <div className="scene-values-fields" data-scene-placement-controls aria-disabled={disabled}>
                {(["x", "y", "width"] as const).map((field) => <SceneNumber key={`topfi-${field}`}
                  label={`Topfi ${fieldLabels[field]} %`} field={field} id="topfi" disabled={disabled}
                  value={topfiFrame[field === "width" ? "sw" : field]} snapshot={{ kind: "topfi", frame: topfiFrame }}
                  onCommit={(version, key, value) => {
                    if (version.kind === "topfi") onTopfiPlacementCommit(version.frame, { ...version.frame, [key]: value });
                  }} />)}
              </div>
              <span className="scene-values-note">Festes Widget, immer quadratisch.</span>
            </div>;
          }
          if (selectedWidget) {
            const target = widgetTarget(selectedWidget);
            const disabled = !isReady(target) || isBusy(target);
            const place = placeOfWidget(selectedWidget);
            return <div className="scene-values" data-scene-values={target}>
              <h2 title={selectedWidget.name}>{selectedWidget.name}</h2>
              <div className="scene-values-fields" data-scene-placement-controls aria-disabled={disabled}>
                {(["x", "y", "width"] as const).map((field) => <SceneNumber key={`${target}-${field}`}
                  label={`${selectedWidget.name} ${fieldLabels[field]} %`} field={field} id={target} disabled={disabled}
                  value={place[field === "width" ? "sw" : field]} snapshot={{ kind: "widget", widget: selectedWidget, frame: place }}
                  onCommit={(version, key, value) => {
                    if (version.kind === "widget") onWidgetPlacementCommit(version.widget, { ...version.frame, [key]: value });
                  }} />)}
              </div>
            </div>;
          }
          if (!selectedAlert) return <div className="scene-values" />;
          const alert = selectedAlert;
          const frame = frameForAlert(alert);
          const busy = disabledAlertIds.has(alert.id);
          const disabled = !placementReady || busy;
          return <div className="scene-values" data-scene-values={alert.id}>
            <h2 title={alert.name}>{alert.name}</h2>
            <div className="scene-values-fields" data-scene-placement-controls aria-disabled={disabled}>
              {(["x", "y", "width"] as const).map((field) => <SceneNumber key={`${String(alert.id)}-${field}`}
                label={`${alert.name} ${fieldLabels[field]} %`} field={field} id={String(alert.id)} disabled={disabled}
                value={frame[field === "width" ? "sw" : field]} snapshot={{ kind: "alert", alert, frame }}
                onCommit={(version, key, value) => {
                  if (version.kind === "alert") onAlertPlacementCommit(version.alert, { ...version.frame, [key]: value });
                }} />)}
            </div>
            <button type="button" className="scene-crop float-trigger" aria-expanded={cropWarning?.alert.id === alert.id} data-scene-crop={alert.id} disabled={disabled}
              aria-label={`An Inhalt anpassen: ${alert.name}`} onClick={(event) => cropAlert(alert, event.currentTarget)}>
              An Inhalt anpassen</button>
          </div>;
        })()}
        <div className="scene-list-head"><h2>Platzierungen</h2><button type="button" className={`btn-small scene-show-all${hiddenTargets.size === 0 ? " is-empty" : ""}`}
          aria-label="Alle einblenden" aria-hidden={hiddenTargets.size === 0} disabled={hiddenTargets.size === 0}
          onClick={onShowAll}>Alle einblenden</button></div>
        <div className="scene-list-tools">
          <input type="search" aria-label="Platzierungen suchen" placeholder="Suchen" value={listQuery}
            onChange={(event) => setListQuery(event.currentTarget.value)} />
          <button type="button" className="btn-small" data-scene-solo disabled={selectedId === null || visibleTargetCount <= 1}
            onClick={() => { if (selectedId !== null) onShowOnly(selectedId); }}>Nur diesen zeigen</button>
        </div>
        <div className="scene-list-rows">
          {[...alerts, "topfi" as const, ...widgets].map((item) => {
            if (item === "topfi") return { id: item, name: "Topfi", alert: null };
            return "kind" in item ? { id: widgetTarget(item), name: item.name, alert: null } : { id: item.id, name: item.name, alert: item };
          }).filter(({ name }) => name.toLocaleLowerCase("de").includes(listQuery.trim().toLocaleLowerCase("de"))).map(({ id, name, alert }) => {
            const busy = isBusy(id);
            const disabled = !isReady(id) || busy;
            const hidden = hiddenTargets.has(id);
            const usage = alert?.used_by?.[0]?.name;
            return <div key={id} className={`scene-list-row${id === "topfi" ? " scene-list-topfi" : ""}${selectedId === id ? " is-selected" : ""}${disabled ? " is-disabled" : ""}${hidden ? " is-hidden" : ""}`}
              data-target-id={id} aria-current={selectedId === id ? "true" : undefined}
              tabIndex={hidden ? -1 : 0}
              onClick={() => { if (!hidden) onSelect(id); }}
              onKeyDown={(event) => { if (!hidden) selectOnKey(event, () => onSelect(id)); }}>
              {alert?.used_by?.[0] ? <EventIcon type={(alert.used_by[0] as { event?: string }).event} /> : <span className="ev-icon" aria-hidden="true" />}
              <div className="scene-list-title"><strong title={name}>{name}</strong>
                {alert ? <span className="scene-list-sub">{usage ?? "In keiner Regel"}</span>
                  : <span className="scene-list-sub scene-fixed-badge">{id === "topfi" ? "Festes Widget" : "Widget"}</span>}
              </div>
              <div className="scene-list-title-actions">
                <button type="button" className="btn-small scene-visibility-toggle" aria-pressed={hidden}
                  disabled={!hidden && visibleTargetCount <= 1}
                  aria-label={`${name} in der Szene ${hidden ? "einblenden" : "ausblenden"}`} onClick={(event) => {
                    event.stopPropagation(); onToggleVisibility(id);
                  }}><VisibilityIcon hidden={hidden} /></button>
                {alert ? <button type="button" className="scene-open" data-scene-open={alert.id}
                  aria-label="Öffnen" title="Öffnen" aria-disabled={busy || undefined}
                  onClick={(event) => { event.stopPropagation(); if (!busy) onOpen(alert); }}><EditIcon /></button>
                  : <span className="scene-open" aria-hidden="true" />}
              </div>
            </div>;
          })}
        </div>
      </div>
    </div>
    </section>
    {cropWarning && createPortal(<div ref={cropWarningRef} className="scene-crop-warning float" data-scene-crop-warning role="dialog"
      aria-label="An Inhalt anpassen" style={{ left: `${String(cropWarning.left)}px`, top: `${String(cropWarning.top)}px` }}>
      <strong className="float-title">Beim Zuschneiden werden Werte begrenzt:</strong>
      <ul>{cropWarning.changes.map((change) => <li key={change}>{change}</li>)}</ul>
      <div className="scene-crop-warning-actions">
        <button type="button" className="btn-primary" onClick={() => {
          const current = cropWarning;
          setCropWarning(null);
          if (current.doc.frame) onAlertPlacementCommit(current.alert, current.doc.frame, current.doc);
        }}>Trotzdem anpassen</button>
        <button type="button" className="btn-small" data-crop-warning-cancel onClick={() => {
          const current = cropWarning;
          setCropWarning(null);
          current.trigger.focus({ preventScroll: true });
        }}>Abbrechen</button>
      </div>
    </div>, document.body)}
  </>;
}

function describeCropClamps(fields: readonly CropClampField[]): string[] {
  const labels: Record<CropClampField, string> = {
    frame: "Rahmen wird begrenzt",
    "text-size": "Textgröße wird kleiner",
    "text-stroke": "Textkontur wird angepasst",
    "text-shadow-blur": "Schattenunschärfe wird angepasst",
    "text-shadow-offset": "Schatten wird kürzer",
    "text-background": "Text-Hintergrund wird angepasst",
    "shape-border": "Formkontur wird angepasst",
    "shape-glow": "Leuchten wird abgeschnitten",
    "avatar-ring": "Avatar-Ring wird angepasst"
  };
  return fields.length > 0 ? [...new Set(fields)].map((field) => labels[field]) : ["Rahmen wird begrenzt"];
}

/** Focus alone selects nothing: tabbing past would hand the shared fields to another target. */
function selectOnKey(event: ReactKeyboardEvent<HTMLElement>, select: () => void): void {
  if ((event.key !== "Enter" && event.key !== " ") || event.target !== event.currentTarget) return;
  event.preventDefault();
  select();
}

const fieldLabels = { x: "X", y: "Y", width: "Breite" } as const;

/** Ein Griff auf die Bühne übernimmt zuerst den getippten Wert; sonst ginge er mit dem Wechsel des Ziels verloren. */
function commitFocusedNumber(): void {
  const focused = document.activeElement;
  if (focused instanceof HTMLInputElement && focused.dataset.sceneField) focused.blur();
}

/** Zeichen in der Farbe der Ereignislinie; der Text daneben bleibt ink bzw. muted. */
export function EventIcon({ type }: { type: string | undefined }) {
  const line = eventLine(type);
  return <span className="ev-icon" data-event-kind={line === "live" ? "stream" : line}><Glyph name={line} size={16} /></span>;
}

function EditIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16Z" /><path d="m13.5 6.5 4 4" />
  </svg>;
}

function VisibilityIcon({ hidden }: { hidden: boolean }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true" focusable="false">
    {hidden ? <>
      <path d="M3 3l18 18" />
      <path d="M10.6 6.2A10.7 10.7 0 0 1 12 6c6.5 0 10 6 10 6a16 16 0 0 1-3 3.6" />
      <path d="M6.2 6.9C3.5 8.4 2 12 2 12s3.5 6 10 6c1.3 0 2.4-.2 3.4-.7" />
    </> : <>
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
      <circle cx="12" cy="12" r="2.5" />
    </>}
  </svg>;
}

function CornerHandles({ name, disabled }: { name: string; disabled?: boolean }) {
  return <>{(["nw", "ne", "se", "sw"] as const).map((handle) => <button key={handle} type="button"
    className={`scene-resize-handle resize-${handle}`} data-scene-resize={handle} aria-label={`${name} skalieren ${handle}`}
    disabled={disabled} />)}</>;
}

const widgetTarget = (widget: WidgetView) => `widget:${widget.id}` as const;
const isWidgetTarget = (target: SceneTarget): boolean => typeof target === "string" && target !== "topfi";
/** Aus `data-scene-id`, das jedes Ziel als Text trägt. */
const parseTarget = (id: string): SceneTarget => /^\d+$/u.test(id) ? Number(id) : id as Exclude<SceneTarget, number>;
/** Wie die Ziele auf der Bühne übereinander liegen, ohne das gewählte. */
const layerOf = (target: SceneTarget): number => target === "topfi" ? 3 : typeof target === "number" ? 1 : 0;
const numberOf = (target: SceneTarget): number => typeof target === "number" ? target : Number(target.slice("widget:".length));

function aspectOfWidget({ kind, settings }: WidgetView): number {
  const size = widgetKindInfo(kind)?.size(settings);
  return size ? size.w / size.h : 1;
}

type PlacementSnapshot = { kind: "alert"; alert: EditorAlert; frame: AlertFrame } |
  { kind: "topfi"; frame: { x: number; y: number; sw: number } } |
  { kind: "widget"; widget: WidgetView; frame: WidgetPlace };

function SceneNumber({ label, field, id, value, disabled = false, snapshot, onCommit }: {
  label: string;
  field: "x" | "y" | "width";
  id: string;
  value: number;
  disabled?: boolean;
  snapshot: PlacementSnapshot;
  onCommit: (snapshot: PlacementSnapshot, field: "x" | "y" | "sw", value: number) => void;
}) {
  const start = useRef<PlacementSnapshot | null>(null);
  const editing = useRef(false);
  const committed = useRef(false);
  const edited = useRef(false);
  const [draft, setDraft] = useState(() => numberText(value));
  const latest = useRef(snapshot);
  useEffect(() => { latest.current = snapshot; });

  useEffect(() => {
    if (editing.current && edited.current) return;
    // Nach „Abbrechen“ liegt der Fokus noch im Feld: Anzeige und Ausgangsstand folgen dem gespeicherten Wert.
    setDraft(numberText(value));
    if (editing.current) start.current = structuredClone(latest.current);
  }, [value]);

  function begin(): void {
    start.current = structuredClone(snapshot);
    editing.current = true;
    committed.current = false;
    edited.current = false;
  }

  function commit(): void {
    if (!editing.current || committed.current) return;
    editing.current = false;
    committed.current = true;
    const baseline = start.current ?? snapshot;
    start.current = null;
    const fieldName = field === "width" ? "sw" : field;
    if (!edited.current) {
      setDraft(numberText(value));
      return;
    }
    edited.current = false;
    commitValue(baseline, fieldName, Number(draft));
  }

  function change(value: string, input: HTMLInputElement): void {
    setDraft(value);
    // Autofill and other browser supplied values can arrive without a focus event.
    // Treat that change as a committed value; normal keyboard edits still commit on blur/Enter.
    if (!editing.current && document.activeElement !== input) {
      const fieldName = field === "width" ? "sw" : field;
      commitValue(structuredClone(snapshot), fieldName, Number(value));
      committed.current = true;
      return;
    }
    if (!editing.current) begin();
    edited.current = true;
  }

  function commitValue(baseline: PlacementSnapshot, fieldName: "x" | "y" | "sw", entered: number): void {
    const next = baseline.kind === "topfi"
      ? clampSceneTopfi({ ...baseline.frame, [fieldName]: entered })
      : baseline.kind === "widget" ? clampWidgetPlace({ ...baseline.frame, [fieldName]: entered })
        : clampSceneAlert({ ...baseline.frame, [fieldName]: entered });
    const nextValue = next[fieldName];
    if (baseline.frame[fieldName] !== nextValue) onCommit(baseline, fieldName, nextValue);
    setDraft(numberText(nextValue));
  }

  return <label className="scene-number"><span>{field === "width" ? "Breite" : field.toUpperCase()} %</span>
    <input type="number" step="0.5" aria-label={label} data-scene-id={id} data-scene-field={field}
      disabled={disabled} value={draft} onFocus={begin} onChange={(event) => change(event.currentTarget.value, event.currentTarget)}
      onBlur={commit} onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); commit(); }
      }} /></label>;
}

function numberText(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(2))) : "0";
}

function clampSceneAlert(frame: AlertFrame): AlertFrame {
  return { ...frame, x: Math.max(-50, Math.min(150, frame.x)), y: Math.max(-50, Math.min(150, frame.y)),
    sw: Math.max(1, Math.min(150, frame.sw)) };
}

function clampSceneTopfi(frame: { x: number; y: number; sw: number }): { x: number; y: number; sw: number } {
  const sw = Math.max(100 / 1920 * 100, Math.min(100, frame.sw));
  const heightPct = sw * 1920 / 1080;
  return { x: Math.max(0, Math.min(100, frame.x)), y: Math.max(-heightPct, Math.min(100 - heightPct, frame.y)), sw };
}

function defaultAlertFrame(frame: AlertFrame | undefined, scene: CanvasSize): AlertFrame {
  return frame ?? { w: scene.w, h: scene.h, x: 0, y: 0, sw: 100 };
}
