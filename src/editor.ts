import type { AlertDocument, CanvasSize, CompositionLayer } from "./shared/types";

export interface Geometry {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PositionedLayer extends Geometry {
  id: string;
}

export interface SnapGuide {
  axis: "x" | "y";
  value: number;
}

export interface SnapResult {
  geometry: Geometry;
  guides: SnapGuide[];
}

export interface CropFrameResult {
  doc: AlertDocument;
  clamped: boolean;
}

export interface DetailedCropFrameResult extends CropFrameResult {
  clampedFields: CropClampField[];
}

export type CropClampField = "frame" | "text-size" | "text-stroke" | "text-shadow-blur" | "text-shadow-offset" |
  "text-background" | "shape-border" | "shape-glow" | "avatar-ring";

export function cropFrameToContent(doc: AlertDocument, sceneSize: CanvasSize): CropFrameResult {
  const result = cropFrameToContentDetailed(doc, sceneSize);
  return { doc: result.doc, clamped: result.clamped };
}

export function cropFrameToContentDetailed(doc: AlertDocument, sceneSize: CanvasSize): DetailedCropFrameResult {
  if (doc.layers.length === 0) return { doc, clamped: false, clampedFields: [] };
  const current = doc.frame ?? { w: sceneSize.w, h: sceneSize.h, x: 0, y: 0, sw: 100 };
  let bx = 100;
  let by = 100;
  let right = 0;
  let bottom = 0;
  for (const layer of doc.layers) {
    let overflowX = 0;
    let overflowY = 0;
    if (layer.type === "shape" && layer.glow) {
      const blur = current.h * layer.glow.blur_pct / 100;
      const spread = current.h * layer.glow.spread_pct / 100;
      const overflow = spread + blur * 3;
      overflowX = overflow / current.w * 100;
      overflowY = overflow / current.h * 100;
    }
    const leftEdge = Math.max(0, Math.min(100, layer.x - overflowX));
    const topEdge = Math.max(0, Math.min(100, layer.y - overflowY));
    const rightEdge = Math.max(0, Math.min(100, layer.x + layer.w + overflowX));
    const bottomEdge = Math.max(0, Math.min(100, layer.y + layer.h + overflowY));
    bx = Math.min(bx, leftEdge);
    by = Math.min(by, topEdge);
    right = Math.max(right, rightEdge);
    bottom = Math.max(bottom, bottomEdge);
  }
  if (right - bx < 1 || bottom - by < 1) return { doc, clamped: false, clampedFields: [] };
  const currentHeightPct = current.sw * (sceneSize.w / sceneSize.h) * (current.h / current.w);
  const horizontal = constrainedCropAxis(bx, right, current.w, current.x, current.sw, doc.layers, "x", "w");
  const vertical = constrainedCropAxis(by, bottom, current.h, current.y, currentHeightPct,
    doc.layers, "y", "h");
  if (!horizontal || !vertical) return { doc, clamped: true,
    clampedFields: ["frame", ...(doc.layers.some((layer) => layer.type === "shape" && layer.glow) ? ["shape-glow" as const] : [])] };
  bx = horizontal.start;
  by = vertical.start;
  const bw = horizontal.length;
  const bh = vertical.length;
  if (bw < 1 || bh < 1) return { doc, clamped: false, clampedFields: [] };

  const next = structuredClone(doc);
  next.frame = {
    w: Math.round(current.w * bw / 100),
    h: Math.round(current.h * bh / 100),
    x: current.x + current.sw * bx / 100,
    y: current.y + currentHeightPct * by / 100,
    sw: current.sw * bw / 100
  };
  let clamped = horizontal.adjusted || vertical.adjusted;
  const clampedFields = new Set<CropClampField>();
  if (clamped) clampedFields.add("frame");
  const scale = (value: number, factor: number, minimum: number, maximum: number, field: CropClampField): number => {
    const scaled = value * factor;
    const bounded = Math.max(minimum, Math.min(maximum, scaled));
    if (bounded !== scaled) {
      clamped = true;
      clampedFields.add(field);
    }
    return bounded;
  };
  const heightScale = 100 / bh;
  const widthScale = 100 / bw;
  next.layers = next.layers.map((layer) => {
    layer.x = (layer.x - bx) / bw * 100;
    layer.y = (layer.y - by) / bh * 100;
    layer.w = layer.w / bw * 100;
    layer.h = layer.h / bh * 100;
    scaleLayerValues(layer, heightScale, widthScale, scale);
    return layer;
  });
  return { doc: next, clamped, clampedFields: [...clampedFields] };
}

function constrainedCropAxis(start: number, end: number, frameSize: number, framePosition: number,
  frameScale: number, layers: CompositionLayer[], positionKey: "x" | "y", sizeKey: "w" | "h"):
  { start: number; length: number; adjusted: boolean } | null {
  const minimumSwLength = positionKey === "x" ? 100 / frameScale : 0;
  const maximumSwLength = positionKey === "x" ? 150 / frameScale * 100 : Number.POSITIVE_INFINITY;
  const minimumLength = Math.max(end - start, 50 / frameSize * 100, minimumSwLength,
    ...layers.map((layer) => layer[sizeKey] / 150 * 100));
  const maximumLength = Math.min(4096 / frameSize * 100, maximumSwLength,
    ...layers.map((layer) => layer[sizeKey] / 0.1 * 100));
  if (!Number.isFinite(minimumLength) || !Number.isFinite(maximumLength) || minimumLength > maximumLength) {
    return null;
  }

  const minimumStart = Math.max(end - minimumLength,
    ...layers.map((layer) => layer[positionKey] - minimumLength * 1.5),
    (-50 - framePosition) * 100 / frameScale);
  const maximumStart = Math.min(start,
    ...layers.map((layer) => layer[positionKey] + minimumLength * 0.5),
    (150 - framePosition) * 100 / frameScale);
  if (minimumStart > maximumStart) return null;

  const adjustedStart = Math.max(minimumStart, Math.min(maximumStart, start));
  const adjustedEnd = adjustedStart + minimumLength;
  const epsilon = 1e-9;
  return {
    start: adjustedStart,
    length: minimumLength,
    adjusted: Math.abs(adjustedStart - start) > epsilon || Math.abs(adjustedEnd - end) > epsilon
  };
}

function scaleLayerValues(layer: CompositionLayer, heightScale: number, widthScale: number,
  scale: (value: number, factor: number, minimum: number, maximum: number, field: CropClampField) => number): void {
  if (layer.type === "text") {
    layer.size_pct = scale(layer.size_pct, heightScale, 1, 50, "text-size");
    if (layer.stroke) layer.stroke.width_pct = scale(layer.stroke.width_pct, heightScale, 0, 10, "text-stroke");
    if (layer.shadow) {
      layer.shadow.blur_pct = scale(layer.shadow.blur_pct, heightScale, 0, 20, "text-shadow-blur");
      layer.shadow.dx_pct = scale(layer.shadow.dx_pct, widthScale, -20, 20, "text-shadow-offset");
      layer.shadow.dy_pct = scale(layer.shadow.dy_pct, heightScale, -20, 20, "text-shadow-offset");
    }
    if (layer.bg) {
      layer.bg.radius_pct = scale(layer.bg.radius_pct, heightScale, 0, 50, "text-background");
      layer.bg.pad_pct = scale(layer.bg.pad_pct, heightScale, 0, 50, "text-background");
    }
  } else if (layer.type === "shape") {
    if (layer.border) layer.border.width_pct = scale(layer.border.width_pct, heightScale, 0.1, 10, "shape-border");
    if (layer.glow) {
      layer.glow.blur_pct = scale(layer.glow.blur_pct, heightScale, 0, 10, "shape-glow");
      layer.glow.spread_pct = scale(layer.glow.spread_pct, heightScale, 0, 5, "shape-glow");
    }
  } else if (layer.type === "avatar" && layer.ring) {
    layer.ring.width_pct = scale(layer.ring.width_pct, heightScale, 0.1, 5, "avatar-ring");
  }
}

export function orderLayersForEditor<T extends { z: number }>(layers: readonly T[]): T[] {
  return layers.map((layer, index) => ({ layer, index }))
    .sort((left, right) => right.layer.z - left.layer.z || right.index - left.index)
    .map(({ layer }) => layer);
}

export function validateUpload(file: { type: string; size: number }): "unsupported_type" | "empty" | "too_large" | null {
  const allowedTypes = new Set([
    "image/png", "image/jpeg", "image/webp", "image/gif",
    "video/webm", "video/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"
  ]);
  if (!allowedTypes.has(file.type.toLowerCase())) return "unsupported_type";
  if (file.size === 0) return "empty";
  if (!Number.isFinite(file.size) || file.size < 0 || file.size > 50 * 1024 * 1024) return "too_large";
  return null;
}

export function snapGeometry(
  layers: readonly PositionedLayer[],
  selectedId: string,
  proposed: Geometry,
  disabled = false,
  threshold = 1,
  resizeHandle?: string
): SnapResult {
  const clean = (value: number): number => Number(value.toFixed(3));
  const round = (value: Geometry): Geometry => ({ x: clean(value.x), y: clean(value.y),
    w: clean(value.w), h: clean(value.h) });
  const geometry = { ...proposed };
  if (disabled) return { geometry: round(geometry), guides: [] };
  const selected = layers.find((layer) => layer.id === selectedId);
  const guides: SnapGuide[] = [];
  for (const axis of ["x", "y"] as const) {
    const side = axis === "x"
      ? resizeHandle?.includes("w") ? "start" : resizeHandle?.includes("e") ? "end" : null
      : resizeHandle?.includes("n") ? "start" : resizeHandle?.includes("s") ? "end" : null;
    if (resizeHandle && side === null) continue;
    const start = axis === "x" ? geometry.x : geometry.y;
    const length = axis === "x" ? geometry.w : geometry.h;
    const movingPoint = side === "start" ? start : start + length;
    const sourcePoints = resizeHandle ? [movingPoint] : [start, start + length / 2, start + length];
    const targetPoints = [0, 50, 100];
    for (const layer of layers) {
      if (layer.id === selectedId) continue;
      const otherStart = axis === "x" ? layer.x : layer.y;
      const otherLength = axis === "x" ? layer.w : layer.h;
      targetPoints.push(otherStart, otherStart + otherLength / 2, otherStart + otherLength);
    }
    let nearest: { distance: number; source: number; target: number } | null = null;
    for (const source of sourcePoints) {
      for (const target of targetPoints) {
        const distance = Math.abs(target - source);
        if (distance <= threshold && (!nearest || distance < nearest.distance)) {
          nearest = { distance, source, target };
        }
      }
    }
    if (nearest) {
      const previousStart = selected ? (axis === "x" ? selected.x : selected.y) : start;
      const previousLength = selected ? (axis === "x" ? selected.w : selected.h) : length;
      const previousMovingPoint = side === "start" ? previousStart : previousStart + previousLength;
      const correction = nearest.target - nearest.source;
      if (Math.abs(correction) < 0.0001 && Math.abs(previousMovingPoint - movingPoint) < 0.0001) continue;
      if (axis === "x") {
        if (side === "start") { geometry.x += correction; geometry.w -= correction; }
        else if (side === "end") geometry.w += correction;
        else geometry.x += correction;
      } else {
        if (side === "start") { geometry.y += correction; geometry.h -= correction; }
        else if (side === "end") geometry.h += correction;
        else geometry.y += correction;
      }
      guides.push({ axis, value: nearest.target });
    }
  }
  return { geometry: round(clampGeometry(geometry)), guides };
}

export function snapResizeGeometry(
  layers: readonly PositionedLayer[],
  selectedId: string,
  original: Geometry,
  handle: string,
  proposed: Geometry,
  keepAspect: boolean,
  disabled = false,
  threshold = 1,
  aspectRatio?: number
): SnapResult {
  const snapped = snapGeometry(layers, selectedId, proposed, disabled, threshold, handle);
  if (!keepAspect) return snapped;
  const ratio = aspectRatio !== undefined && Number.isFinite(aspectRatio) && aspectRatio > 0
    ? aspectRatio : original.w / original.h;
  const horizontal = handle.includes("w") || handle.includes("e");
  const vertical = handle.includes("n") || handle.includes("s");
  let axis: "x" | "y" | null = horizontal && !vertical ? "x" : vertical && !horizontal ? "y" : null;
  if (!axis && snapped.guides.length === 1) axis = snapped.guides[0]!.axis;
  if (!axis && snapped.guides.length > 1) {
    const widthCorrection = Math.abs(snapped.geometry.w - proposed.w);
    const heightCorrection = Math.abs(snapped.geometry.h - proposed.h) * ratio;
    axis = widthCorrection >= heightCorrection ? "x" : "y";
  }
  const geometry = { ...snapped.geometry };
  if (axis === "x") geometry.h = geometry.w / ratio;
  else if (axis === "y") geometry.w = geometry.h * ratio;
  else geometry.h = geometry.w / ratio;

  const west = handle.includes("w");
  const east = handle.includes("e");
  const north = handle.includes("n");
  const south = handle.includes("s");
  const minimumScale = Math.max(0.1 / geometry.w, 0.1 / geometry.h);
  const maximumScale = Math.min(150 / geometry.w, 150 / geometry.h);
  const boundedScale = Math.min(maximumScale, Math.max(minimumScale, 1));
  geometry.w *= boundedScale;
  geometry.h *= boundedScale;
  geometry.x = west ? original.x + original.w - geometry.w : east ? original.x :
    original.x + (original.w - geometry.w) / 2;
  geometry.y = north ? original.y + original.h - geometry.h : south ? original.y :
    original.y + (original.h - geometry.h) / 2;
  const guides = axis === null ? [] : snapped.guides.filter((guide) => guide.axis === axis);
  const clean = (value: number): number => Number(value.toFixed(3));
  return { geometry: { x: clean(geometry.x), y: clean(geometry.y), w: clean(geometry.w), h: clean(geometry.h) }, guides };
}

/**
 * Moves the layers by the same offset. At the edge of the allowed range the common offset ends, never a single layer, so
 * the distances between them stay.
 */
export function moveTogether(layers: readonly Geometry[], dx: number, dy: number): Geometry[] {
  const limit = (offset: number, positions: number[]): number => positions.length === 0 ? 0 :
    Math.min(Math.max(0, 150 - Math.max(...positions)), Math.max(Math.min(0, -50 - Math.min(...positions)), offset));
  const x = limit(dx, layers.map((layer) => layer.x));
  const y = limit(dy, layers.map((layer) => layer.y));
  // Only the noise of the addition goes: rounding harder would change the distances.
  const clean = (value: number): number => Number(value.toFixed(9));
  return layers.map((layer) => ({ x: clean(layer.x + x), y: clean(layer.y + y), w: layer.w, h: layer.h }));
}

/** The smallest box around all of the layers. */
function boundsOf(layers: readonly Geometry[]): Geometry {
  const x = Math.min(...layers.map((layer) => layer.x));
  const y = Math.min(...layers.map((layer) => layer.y));
  return { x, y, w: Math.max(...layers.map((layer) => layer.x + layer.w)) - x, h: Math.max(...layers.map((layer) => layer.y + layer.h)) - y };
}

/**
 * Drags the layers by one offset; the box around them snaps, to the `others`, which stay where they are. `shown` is where
 * the layers are drawn now, if that is no longer the start.
 */
export function dragTogether(starts: readonly Geometry[], others: readonly PositionedLayer[], dx: number, dy: number,
  disabled = false, shown = starts): { geometries: Geometry[]; guides: SnapGuide[] } {
  const box = boundsOf(starts);
  const { geometry, guides } = snapGeometry([...others, { id: "", ...boundsOf(shown) }], "", { ...box, x: box.x + dx, y: box.y + dy }, disabled);
  const offset = { x: geometry.x - box.x, y: geometry.y - box.y };
  const geometries = moveTogether(starts, offset.x, offset.y);
  // At the edge of the range the common offset may end before the line it would have snapped to.
  return { geometries, guides: guides.filter(({ axis }) => Math.abs(geometries[0]![axis] - starts[0]![axis] - offset[axis]) < 0.001) };
}

export function clampGeometry(geometry: Geometry): Geometry {
  const clamp = (value: number, minimum: number, maximum: number, fallback: number): number =>
    Math.min(maximum, Math.max(minimum, Number.isFinite(value) ? value : fallback));
  return {
    x: clamp(geometry.x, -50, 150, 0),
    y: clamp(geometry.y, -50, 150, 0),
    w: clamp(geometry.w, 0.1, 150, 0.1),
    h: clamp(geometry.h, 0.1, 150, 0.1)
  };
}

export function resizeGeometry(
  original: Geometry,
  handle: string,
  deltaX: number,
  deltaY: number,
  keepAspect = false,
  aspectRatio?: number
): Geometry {
  const left = handle.includes("w");
  const right = handle.includes("e");
  const top = handle.includes("n");
  const bottom = handle.includes("s");
  const next = { ...original };
  if (left) { next.w = Math.min(150, Math.max(0.1, next.w - deltaX)); next.x = original.x + original.w - next.w; }
  if (right) next.w = Math.min(150, Math.max(0.1, next.w + deltaX));
  if (top) { next.h = Math.min(150, Math.max(0.1, next.h - deltaY)); next.y = original.y + original.h - next.h; }
  if (bottom) next.h = Math.min(150, Math.max(0.1, next.h + deltaY));
  if (keepAspect && (left || right) && (top || bottom)) {
    const ratio = aspectRatio !== undefined && Number.isFinite(aspectRatio) && aspectRatio > 0
      ? aspectRatio : original.w / original.h;
    const widthChange = next.w - original.w;
    const heightChange = (next.h - original.h) * ratio;
    const startsOnRatio = Math.abs(original.w / original.h / ratio - 1) <= 0.01;
    if (startsOnRatio && widthChange * heightChange < 0) {
      // Opposite axes on a box already in the target ratio: the sum keeps the size continuous where the dominant axis would flip.
      next.w = Math.max(0.1, original.w + widthChange + heightChange);
      next.h = next.w / ratio;
    } else if (Math.abs(widthChange) >= Math.abs(heightChange)) next.h = next.w / ratio;
    else next.w = next.h * ratio;
    if (left) next.x = original.x + original.w - next.w;
    if (top) next.y = original.y + original.h - next.h;
  } else if (keepAspect && (left || right)) {
    const ratio = aspectRatio !== undefined && Number.isFinite(aspectRatio) && aspectRatio > 0
      ? aspectRatio : original.w / original.h;
    next.h = next.w / ratio;
    next.y = original.y + (original.h - next.h) / 2;
  } else if (keepAspect && (top || bottom)) {
    const ratio = aspectRatio !== undefined && Number.isFinite(aspectRatio) && aspectRatio > 0
      ? aspectRatio : original.w / original.h;
    next.w = next.h * ratio;
    next.x = original.x + (original.w - next.w) / 2;
  }
  if (keepAspect) {
    const minScale = Math.max(0.1 / next.w, 0.1 / next.h);
    const maxScale = Math.min(150 / next.w, 150 / next.h);
    const scale = Math.min(maxScale, Math.max(minScale, 1));
    if (scale !== 1) {
      next.w *= scale;
      next.h *= scale;
      if (left) next.x = original.x + original.w - next.w;
      else if (!right) next.x = original.x + (original.w - next.w) / 2;
      if (top) next.y = original.y + original.h - next.h;
      else if (!bottom) next.y = original.y + (original.h - next.h) / 2;
    }
  }
  return clampGeometry(next);
}

export class BoundedHistory<T> {
  private readonly states: T[];
  private cursor = 0;

  constructor(initial: T, private readonly limit = 50) {
    this.states = [structuredClone(initial)];
  }

  push(value: T): void {
    this.states.splice(this.cursor + 1);
    this.states.push(structuredClone(value));
    if (this.states.length > this.limit + 1) this.states.shift();
    this.cursor = this.states.length - 1;
  }

  undo(): T | null {
    if (this.cursor === 0) return null;
    this.cursor -= 1;
    return structuredClone(this.states[this.cursor]!);
  }

  redo(): T | null {
    if (this.cursor >= this.states.length - 1) return null;
    this.cursor += 1;
    return structuredClone(this.states[this.cursor]!);
  }
}
