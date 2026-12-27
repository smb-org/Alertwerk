import { clampGeometry, moveTogether, resizeGeometry, snapGeometry, snapResizeGeometry, type Geometry, type PositionedLayer } from "../../editor";
import { releaseFocus } from "./editor-keys";
import { addsToSelection } from "./layer-actions";
import type { SelectMode } from "./layer-groups";
import type { CompositionLayer } from "../../shared/types";

export interface DragLayer extends PositionedLayer {
  type: CompositionLayer["type"];
  shape?: string;
  locked?: boolean;
}

export interface DragResizeOptions {
  getLayers: () => DragLayer[];
  getCanvasSize: () => { w: number; h: number };
  getSelection: () => readonly string[];
  onSelect: (id: string, mode: SelectMode) => void;
  onChange: (geometries: ReadonlyMap<string, Geometry>, guides: Array<{ axis: "x" | "y"; value: number }>) => void;
  /** The layers were to be moved, but one of them is locked. */
  onLocked: (ids: readonly string[]) => void;
  onCommit: () => void;
}

interface ActiveDrag {
  pointerId: number;
  layerId: string;
  /** Empty while moving. */
  handle: string;
  startX: number;
  startY: number;
  /** `pressed` until the pointer has moved: it can still become a click. */
  phase: "pressed" | "dragging" | "refused";
  /** Pressed with Shift, Ctrl or Cmd: a click adds the layer or takes it out. */
  toggles: boolean;
  /** Was chosen before, so only a click without a drag chooses it anew. */
  wasSelected: boolean;
  /** Where the layers lay at the start. */
  originals: ReadonlyMap<string, Geometry>;
}

/** Closer than this a press stays a click. */
const DRAG_THRESHOLD_PX = 3;
const DOUBLE_CLICK_MS = 500;
/** How far apart the two clicks may lie; a finger never hits the same spot. */
const DOUBLE_CLICK_PX = { mouse: 6, touch: 24 };

interface Point { clientX: number; clientY: number }

export function isDrag(from: Point, to: Point): boolean {
  return Math.hypot(to.clientX - from.clientX, to.clientY - from.clientY) >= DRAG_THRESHOLD_PX;
}

export interface DoubleClicks {
  /** Notes a click; `true` if it is the second one at the same layer and place. */
  click: (layerId: string, event: PointerEvent) => boolean;
  reset: () => void;
}

/** Where a click draws its target anew or the pointer is captured, the browser's own double click has no lasting target. */
export function createDoubleClicks(): DoubleClicks {
  let last: { layerId: string; time: number; at: Point } | null = null;
  return {
    click(layerId, event) {
      const reach = event.pointerType === "touch" ? DOUBLE_CLICK_PX.touch : DOUBLE_CLICK_PX.mouse;
      const isDouble = last !== null && last.layerId === layerId && event.timeStamp - last.time <= DOUBLE_CLICK_MS &&
        Math.hypot(event.clientX - last.at.clientX, event.clientY - last.at.clientY) <= reach;
      last = isDouble ? null : { layerId, time: event.timeStamp, at: { clientX: event.clientX, clientY: event.clientY } };
      return isDouble;
    },
    reset() { last = null; }
  };
}

/** The smallest box around all of the layers. */
function boundsOf(layers: readonly Geometry[]): Geometry {
  const x = Math.min(...layers.map((layer) => layer.x));
  const y = Math.min(...layers.map((layer) => layer.y));
  return { x, y, w: Math.max(...layers.map((layer) => layer.x + layer.w)) - x, h: Math.max(...layers.map((layer) => layer.y + layer.h)) - y };
}

/** Video and image: corners keep the ratio (Shift frees it), edges are free (Shift keeps it). Other types: Shift keeps it. */
export function keepsAspect(type: CompositionLayer["type"], handle: string, shift: boolean): boolean {
  if (type !== "video" && type !== "image") return shift;
  const corner = handle.length === 2;
  return corner ? !shift : shift;
}

export function canvasHint(type: CompositionLayer["type"] | undefined, several = false): string {
  if (several) return "Umschalt-Klick wählt dazu oder ab · Alt ohne Einrasten · Pfeile verschieben";
  return type === "video" || type === "image"
    ? "Ecken halten das Verhältnis, Umschalt löst es · Alt ohne Einrasten · Pfeile verschieben"
    : "Umschalt hält das Verhältnis · Alt ohne Einrasten · Pfeile verschieben";
}

export function attachDragResize(node: HTMLElement, options: DragResizeOptions): () => void {
  let active: ActiveDrag | null = null;
  const doubleClicks = createDoubleClicks();

  /** From here on the pointer moves the chosen layers. */
  const startMove = (drag: ActiveDrag): void => {
    if (!options.getSelection().includes(drag.layerId)) options.onSelect(drag.layerId, "pick");
    const ids = options.getSelection();
    const layers = options.getLayers().filter((layer) => ids.includes(layer.id));
    if (layers.some((layer) => layer.locked)) {
      drag.phase = "refused";
      options.onLocked(ids);
      return;
    }
    drag.phase = "dragging";
    drag.originals = new Map(layers.map(({ id, x, y, w, h }) => [id, { x, y, w, h }]));
  };

  const pointerDown = (event: PointerEvent): void => {
    const target = event.target as HTMLElement;
    const { layerId, selectionFor } = target.closest<HTMLElement>("[data-layer-id], [data-selection-for]")?.dataset ?? {};
    // The handles lie in a frame of their own above the layers.
    const id = selectionFor ?? layerId;
    if (!id) return;
    const layer = options.getLayers().find((item) => item.id === id);
    if (!layer) return;
    releaseFocus(node);
    const handle = target.closest<HTMLElement>("[data-resize]")?.dataset.resize ?? "";
    if (handle && layer.locked) { options.onLocked([id]); return; }
    const toggles = !handle && addsToSelection(event);
    const selection = options.getSelection();
    const wasSelected = selection.includes(id);
    // Several chosen layers stay chosen until it is clear that this is no drag of all of them.
    if (!toggles && (!wasSelected || selection.length === 1)) options.onSelect(id, "pick");
    active = { pointerId: event.pointerId, layerId: id, handle, startX: event.clientX, startY: event.clientY,
      phase: handle ? "dragging" : "pressed", toggles, wasSelected, originals: new Map([[id, { x: layer.x, y: layer.y, w: layer.w, h: layer.h }]]) };
    try { node.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional in DOM test environments. */ }
    event.preventDefault();
  };

  const pointerMove = (event: PointerEvent): void => {
    if (!active || active.pointerId !== event.pointerId) return;
    if (active.phase === "pressed" && isDrag({ clientX: active.startX, clientY: active.startY }, event)) startMove(active);
    if (active.phase !== "dragging") return;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dx = (event.clientX - active.startX) / rect.width * 100;
    const dy = (event.clientY - active.startY) / rect.height * 100;
    const layers = options.getLayers();
    if (active.handle) resize(active, layers, dx, dy, event);
    else move(active, layers, dx, dy, event);
  };

  const resize = ({ layerId, handle, originals }: ActiveDrag, layers: DragLayer[], dx: number, dy: number, event: PointerEvent): void => {
    const layer = layers.find((item) => item.id === layerId);
    const original = originals.get(layerId);
    if (!layer || !original) return;
    const size = options.getCanvasSize();
    const aspectRatio = layer.type === "avatar" || (layer.type === "shape" && layer.shape === "circle")
      ? size.h / size.w : undefined;
    const keepAspect = aspectRatio !== undefined || keepsAspect(layer.type, handle, event.shiftKey);
    const proposed = resizeGeometry(original, handle, dx, dy, keepAspect, aspectRatio);
    const positions: PositionedLayer[] = layers.map(({ id, x, y, w, h }) => ({ id, x, y, w, h }));
    const result = snapResizeGeometry(positions, layerId, original, handle, proposed, keepAspect, event.altKey, 1, aspectRatio);
    options.onChange(new Map([[layerId, clampGeometry(result.geometry)]]), result.guides);
  };

  /** All layers move by one offset; the box around them snaps, to the layers that stay where they are. */
  const move = ({ layerId, originals }: ActiveDrag, layers: DragLayer[], dx: number, dy: number, event: PointerEvent): void => {
    const moving = layers.filter((layer) => originals.has(layer.id));
    if (moving.length === 0) return;
    const starts = moving.map((layer) => originals.get(layer.id)!);
    const box = boundsOf(starts);
    const positions: PositionedLayer[] = layers.filter((layer) => !originals.has(layer.id)).map(({ id, x, y, w, h }) => ({ id, x, y, w, h }));
    const { geometry, guides } = snapGeometry([...positions, { id: layerId, ...boundsOf(moving) }], layerId,
      { ...box, x: box.x + dx, y: box.y + dy }, event.altKey);
    const offset = { x: geometry.x - box.x, y: geometry.y - box.y };
    const moved = moveTogether(starts, offset.x, offset.y);
    // At the edge of the range the common offset may end before the line it would have snapped to.
    const reached = guides.filter(({ axis }) => Math.abs(moved[0]![axis] - starts[0]![axis] - offset[axis]) < 0.001);
    options.onChange(new Map(moving.map((layer, index) => [layer.id, moved[index]!])), reached);
  };

  const click = ({ layerId, toggles, wasSelected }: ActiveDrag, event: PointerEvent): void => {
    if (toggles) {
      doubleClicks.reset();
      options.onSelect(layerId, "toggle");
    } else if (doubleClicks.click(layerId, event)) options.onSelect(layerId, "single");
    else if (wasSelected) options.onSelect(layerId, "pick");
  };

  const pointerUp = (event: PointerEvent): void => {
    if (!active || active.pointerId !== event.pointerId) return;
    const ended = active;
    active = null;
    if (ended.phase === "pressed" && event.type === "pointerup") click(ended, event);
    else doubleClicks.reset();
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
