/** Ziehen und Skalieren auf der Bühne. Während der Geste steht alles nur in der Vorschau; in den Entwurf kommt es beim Loslassen. */
import { useCallback, useEffect, useRef, type RefObject } from "react";
import { clampGeometry, dragTogether, resizeGeometry, snapGeometry, snapResizeGeometry, type Geometry, type PositionedLayer,
  type SnapGuide } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import type { WidgetView } from "../../shared/widgets";
import type { addsToSelection } from "../editor/layer-actions";
import type { EditorAlert } from "../editor/preview";
import type { HeldElement } from "./scene-draft";
import { aspectOfWidget, parseTarget, targetsAt, widgetTarget, type SceneTarget } from "./scene-geometry";
import type { SceneSelection } from "./scene-selection";
import type { SceneEdits, SceneMove } from "./use-scene-draft";

/** Wo die bewegten Ziele während einer Geste stehen; in den Entwurf kommen sie erst beim Loslassen. Der Schlüssel ist `data-scene-id`. */
export type DragPreview = ReadonlyMap<string, Geometry>;

interface DragPart { id: string; held: HeldElement; original: Geometry; current: Geometry }

interface ActiveDrag {
  id: string;
  handle: string;
  pointerId: number;
  startX: number;
  startY: number;
  /** Was sich bewegt: das gegriffene Ziel, bei mehreren gewählten Alerts alle. */
  parts: DragPart[];
  /** Breite durch Höhe in Pixeln. */
  aspect: number;
  captureElement: HTMLElement;
  moved: boolean;
  altKey: boolean;
  /** Mit Umschalt auf einen nicht gewählten gedrückt: Ohne Bewegung kommt er dazu, mit Bewegung zieht man nur ihn. */
  picksOnMove: SceneTarget | null;
}

interface SceneDragOptions extends Pick<SceneEdits, "isReady" | "hold" | "place"> {
  stageRef: RefObject<HTMLDivElement | null>;
  sceneSize: CanvasSize;
  alerts: readonly EditorAlert[];
  widgets: readonly WidgetView[];
  positions: readonly PositionedLayer[];
  hiddenPositions: readonly PositionedLayer[];
  selection: SceneSelection;
  selectedId: SceneTarget | null;
  onTargets: ReadonlySet<SceneTarget>;
  frameOf: (alert: EditorAlert) => AlertFrame;
  /** Ob dieser Klick einen Alert dazunimmt oder herausnimmt. */
  toggles: (event: Parameters<typeof addsToSelection>[0], target: SceneTarget) => target is number;
  onSelect: (target: SceneTarget) => void;
  onDragPreview: (preview: DragPreview | null) => void;
}

export function useSceneDrag({ stageRef, sceneSize, alerts, widgets, positions, hiddenPositions, selection, selectedId, onTargets, frameOf,
  isReady, hold, place, toggles, onSelect, onDragPreview }: SceneDragOptions) {
  const activeDrag = useRef<ActiveDrag | null>(null);
  const suppressNextClick = useRef(false);
  const suppressNextClickTimer = useRef<number | null>(null);

  /** Ob dieser Klick noch zu einem Zug gehört. */
  const takeSuppressed = useCallback((): boolean => {
    const isSuppressed = suppressNextClick.current;
    suppressNextClick.current = false;
    return isSuppressed;
  }, []);

  const cycleFocusAtPoint = useCallback((clientX: number, clientY: number): void => {
    const bounds = stageRef.current?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
    const x = (clientX - bounds.left) / bounds.width * 100;
    const y = (clientY - bounds.top) / bounds.height * 100;
    // Ein Umriss gehört zu seiner Zeile, nicht zu dem, was übereinander liegt.
    const hitIds = targetsAt(positions.filter(({ id }) => onTargets.has(parseTarget(id))), x, y);
    if (hitIds.length === 0) return;
    const currentIndex = hitIds.findIndex((id) => id === selectedId);
    const next = hitIds[(currentIndex + 1) % hitIds.length];
    if (next !== undefined) {
      onSelect(next);
      const target = [...(stageRef.current?.querySelectorAll<HTMLElement>("[data-scene-id]") ?? [])]
        .find((element) => element.dataset.sceneId === String(next));
      target?.focus({ preventScroll: true });
    }
  }, [onTargets, positions, onSelect, selectedId, stageRef]);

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
      const parts = [...positions, ...hiddenPositions].filter((item) => moving.includes(parseTarget(item.id))).flatMap((item): DragPart[] => {
        const geometry = { x: item.x, y: item.y, w: item.w, h: item.h };
        const held = hold(parseTarget(item.id));
        return held ? [{ id: item.id, held, original: geometry, current: geometry }] : [];
      });
      if (!parts.some((part) => part.id === id)) return;
      const alert = alerts.find((item) => item.id === sceneTarget);
      const frame = alert ? frameOf(alert) : null;
      const widget = widgets.find((item) => widgetTarget(item) === sceneTarget);
      const aspect = frame ? frame.w / frame.h : widget ? aspectOfWidget(widget) : 1;
      activeDrag.current = { id, handle, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
        parts, aspect, captureElement: element, moved: false, altKey: event.altKey,
        picksOnMove: joins ? sceneTarget : null };
    };

    const pointerMove = (event: PointerEvent): void => {
      const drag = activeDrag.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= 3) {
        drag.moved = true;
        try { drag.captureElement.setPointerCapture(event.pointerId); }
        catch { /* In Tests ist Pointer Capture nicht immer verfügbar. */ }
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
      place(current.parts.map(movedBy));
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
  }, [alerts, positions, hiddenPositions, frameOf, isReady, onSelect, hold, place, onDragPreview, sceneSize, selection, toggles, widgets, cycleFocusAtPoint, stageRef]);

  return { takeSuppressed, cycleFocusAtPoint };
}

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

/** Nur was sich gegenüber dem Beginn der Geste geändert hat. */
function movedBy({ held, original, current }: DragPart): SceneMove {
  return { held, patch: {
    ...(current.x !== original.x ? { x: current.x } : {}), ...(current.y !== original.y ? { y: current.y } : {}),
    ...(current.w !== original.w ? { sw: current.w } : {}) } };
}

function placeElement(stage: HTMLElement, id: string, { x, y, w }: Geometry): void {
  const element = stage.querySelector<HTMLElement>(`[data-scene-id="${id}"]`);
  if (element) Object.assign(element.style, { left: `${String(x)}%`, top: `${String(y)}%`, width: `${String(w)}%` });
}
