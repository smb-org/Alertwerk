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

export function orderLayersForEditor<T extends { z: number }>(layers: readonly T[]): T[] {
  return layers.map((layer, index) => ({ layer, index }))
    .sort((left, right) => right.layer.z - left.layer.z || right.index - left.index)
    .map(({ layer }) => layer);
}

export function validateUpload(file: { type: string; size: number }): "unsupported_type" | "too_large" | null {
  const allowedTypes = new Set([
    "image/png", "image/jpeg", "image/webp", "image/gif",
    "video/webm", "video/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"
  ]);
  if (!allowedTypes.has(file.type.toLowerCase())) return "unsupported_type";
  if (!Number.isFinite(file.size) || file.size <= 0 || file.size > 50 * 1024 * 1024) return "too_large";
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
    const widthChange = Math.abs(next.w - original.w);
    const heightChange = Math.abs(next.h - original.h) * ratio;
    if (widthChange >= heightChange) next.h = next.w / ratio;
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
