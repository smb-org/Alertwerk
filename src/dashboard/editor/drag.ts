import { clampGeometry, resizeGeometry, snapGeometry, snapResizeGeometry, type Geometry, type PositionedLayer } from "../../editor";
import { leaveField } from "./editor-keys";
import type { CompositionLayer } from "../../shared/types";

export interface DragLayer extends PositionedLayer {
  type: CompositionLayer["type"];
  shape?: string;
  locked?: boolean;
}

export interface DragResizeOptions {
  getLayers: () => DragLayer[];
  getCanvasSize: () => { w: number; h: number };
  onSelect: (id: string) => void;
  onChange: (id: string, geometry: Geometry, display: Geometry, guides: Array<{ axis: "x" | "y"; value: number }>) => void;
  onCommit: () => void;
}

interface ActiveDrag {
  pointerId: number;
  layerId: string;
  action: "move" | "resize";
  handle: string;
  startX: number;
  startY: number;
  original: Geometry;
}

/** Video and image: corners keep the ratio (Shift frees it), edges are free (Shift keeps it). Other types: Shift keeps it. */
export function keepsAspect(type: CompositionLayer["type"], handle: string, shift: boolean): boolean {
  if (type !== "video" && type !== "image") return shift;
  const corner = handle.length === 2;
  return corner ? !shift : shift;
}

export function canvasHint(type: CompositionLayer["type"] | undefined): string {
  return type === "video" || type === "image"
    ? "Ecken halten das Verhältnis, Umschalt löst es · Alt ohne Einrasten · Pfeile verschieben"
    : "Umschalt hält das Verhältnis · Alt ohne Einrasten · Pfeile verschieben";
}

export function attachDragResize(node: HTMLElement, options: DragResizeOptions): () => void {
  let active: ActiveDrag | null = null;

  const pointerDown = (event: PointerEvent): void => {
    const target = event.target as HTMLElement;
    const { layerId, selectionFor } = target.closest<HTMLElement>("[data-layer-id], [data-selection-for]")?.dataset ?? {};
    // The handles lie in a frame of their own above the layers.
    const id = selectionFor ?? layerId;
    if (!id) return;
    const layer = options.getLayers().find((item) => item.id === id);
    if (!layer) return;
    leaveField(node.ownerDocument);
    options.onSelect(id);
    if (layer.locked) return;
    const handle = target.closest<HTMLElement>("[data-resize]")?.dataset.resize;
    active = { pointerId: event.pointerId, layerId: id, action: handle ? "resize" : "move", handle: handle ?? "",
      startX: event.clientX, startY: event.clientY, original: { x: layer.x, y: layer.y, w: layer.w, h: layer.h } };
    try { node.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional in DOM test environments. */ }
    event.preventDefault();
  };

  const pointerMove = (event: PointerEvent): void => {
    if (!active || active.pointerId !== event.pointerId) return;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dx = (event.clientX - active.startX) / rect.width * 100;
    const dy = (event.clientY - active.startY) / rect.height * 100;
    const layers = options.getLayers();
    const layer = layers.find((item) => item.id === active!.layerId);
    if (!layer) return;
    const size = options.getCanvasSize();
    const aspectRatio = layer.type === "avatar" || (layer.type === "shape" && layer.shape === "circle")
      ? size.h / size.w : undefined;
    const keepAspect = aspectRatio !== undefined || keepsAspect(layer.type, active.handle, event.shiftKey);
    const proposed = active.action === "move"
      ? { ...active.original, x: active.original.x + dx, y: active.original.y + dy }
      : resizeGeometry(active.original, active.handle, dx, dy, keepAspect, aspectRatio);
    const positions: PositionedLayer[] = layers.map(({ id, x, y, w, h }) => ({ id, x, y, w, h }));
    const result = active.action === "resize"
      ? snapResizeGeometry(positions, active.layerId, active.original, active.handle, proposed, keepAspect,
        event.altKey, 1, aspectRatio)
      : snapGeometry(positions, active.layerId, proposed, event.altKey);
    const snapped = clampGeometry(result.geometry);
    const actual = active.action === "move"
      ? { ...snapped, w: layer.w, h: layer.h } : snapped;
    options.onChange(active.layerId, actual, snapped, result.guides);
  };

  const pointerUp = (event: PointerEvent): void => {
    if (!active || active.pointerId !== event.pointerId) return;
    active = null;
    options.onCommit();
  };

  node.addEventListener("pointerdown", pointerDown);
  node.addEventListener("pointermove", pointerMove);
  node.addEventListener("pointerup", pointerUp);
  node.addEventListener("pointercancel", pointerUp);
  return () => {
    // A drag cannot go on without its listeners: what it has moved so far is its step.
    if (active) {
      active = null;
      options.onCommit();
    }
    node.removeEventListener("pointerdown", pointerDown);
    node.removeEventListener("pointermove", pointerMove);
    node.removeEventListener("pointerup", pointerUp);
    node.removeEventListener("pointercancel", pointerUp);
  };
}
