import type { Geometry, PositionedLayer } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import { widgetKindInfo, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import { alertInScene, type PlacedAlert } from "./scene-places";

/** Ein Alert über seine ID, Topfi oder ein Widget. */
export type SceneTarget = number | "topfi" | `widget:${number}`;

/** Ein Klick, der die Szene für ein Ziel öffnet. Die eigene Kennung macht auch den zweiten Klick wirksam. */
export interface SceneRequest {
  id: number;
  target: SceneTarget;
  /** Schlüssel der Szene, für die es gilt; ohne Angabe die gezeigte. */
  scene?: string;
}

/** Topfis Platz in Prozent der Szene; seine Box ist immer quadratisch. */
export interface TopfiFrame { x: number; y: number; sw: number }

export const widgetTarget = (widget: Pick<WidgetView, "id">) => `widget:${widget.id}` as const;
export const isWidgetTarget = (target: SceneTarget): boolean => typeof target === "string" && target !== "topfi";
/** Aus `data-scene-id`, das jedes Ziel als Text trägt. */
export const parseTarget = (id: string): SceneTarget => /^\d+$/u.test(id) ? Number(id) : id as Exclude<SceneTarget, number>;
/** Wie die Ziele auf der Bühne übereinander liegen, ohne das gewählte. */
const layerOf = (target: SceneTarget): number => target === "topfi" ? 3 : typeof target === "number" ? 1 : 0;
const numberOf = (target: SceneTarget): number => typeof target === "number" ? target : Number(target.slice("widget:".length));

/** Breite durch Höhe eines Widgets in Pixeln. */
export function aspectOfWidget({ kind, settings }: Pick<WidgetView, "kind" | "settings">): number {
  const size = widgetKindInfo(kind)?.size(settings);
  return size ? size.w / size.h : 1;
}

/** Ein Alert ohne eigenen Rahmen füllt die erste Szene; deren Größe ist überall seine Leinwand. */
export function defaultAlertFrame(mainSize: CanvasSize): AlertFrame {
  return { w: mainSize.w, h: mainSize.h, x: 0, y: 0, sw: 100 };
}

/** Der Rahmen eines Alerts in einer Szene: seine Leinwand am Platz, den er dort hat. */
export function alertFrameIn(alert: PlacedAlert, scene: string, mainSize: CanvasSize): AlertFrame {
  return { ...(alert.doc?.frame ?? defaultAlertFrame(mainSize)), ...alertInScene(alert, scene).place };
}

/** Fläche eines Alerts in Prozent der Szene; die Höhe folgt aus dem Seitenverhältnis seiner Leinwand. */
export function alertGeometry(frame: AlertFrame, scene: CanvasSize): Geometry {
  return { x: frame.x, y: frame.y, w: frame.sw, h: frame.sw * (scene.w / scene.h) * (frame.h / frame.w) };
}

/** Fläche von Topfi oder einem Widget in Prozent der Szene; `aspect` ist Breite durch Höhe in Pixeln. */
export function boxGeometry({ x, y, sw }: TopfiFrame | WidgetPlace, aspect: number, scene: CanvasSize): Geometry {
  return { x, y, w: sw, h: sw * scene.w / scene.h / aspect };
}

export function clampSceneAlert(frame: AlertFrame): AlertFrame {
  return { ...frame, x: Math.max(-50, Math.min(150, frame.x)), y: Math.max(-50, Math.min(150, frame.y)),
    sw: Math.max(1, Math.min(150, frame.sw)) };
}

/** Der ganze Rahmen beim Zuschneiden, wie ihn der Server annimmt: auch die Leinwand in ganzen Pixeln und Grenzen. */
export function clampAlertFrame(frame: AlertFrame): AlertFrame {
  return { w: Math.max(50, Math.min(4096, Math.round(frame.w))), h: Math.max(50, Math.min(4096, Math.round(frame.h))),
    x: Math.max(-50, Math.min(150, frame.x)), y: Math.max(-50, Math.min(150, frame.y)),
    sw: Math.max(1, Math.min(150, frame.sw)) };
}

/** Der Server rechnet Topfi in jeder Szene im Raster 1920 × 1080: So hoch ist er dort in Prozent. */
const topfiHeight = (sw: number): number => sw * 1920 / 1080;

/** Bis zu welchem Y Topfi reicht, wenn er damit nicht an den unteren Rand dieser Szene kommt, sonst `null`. */
export function lowestTopfiY(sw: number, scene: CanvasSize): number | null {
  return scene.w / scene.h < 1920 / 1080 ? 100 - topfiHeight(sw) : null;
}

export function clampSceneTopfi(frame: TopfiFrame): TopfiFrame {
  const sw = Math.max(100 / 1920 * 100, Math.min(100, frame.sw));
  const heightPct = topfiHeight(sw);
  return { x: Math.max(0, Math.min(100, frame.x)), y: Math.max(-heightPct, Math.min(100 - heightPct, frame.y)), sw };
}

/** Alle Ziele unter einem Punkt (in Prozent der Szene), das oberste zuerst. */
export function targetsAt(positions: readonly PositionedLayer[], x: number, y: number): SceneTarget[] {
  return positions.filter((item) => x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h)
    .map((item) => parseTarget(item.id))
    .sort((left, right) => layerOf(right) - layerOf(left) || numberOf(right) - numberOf(left));
}

export interface SceneLabelPosition { x: number; y: number; stackIndex: number }

/** Namensschilder, die fast an derselben Stelle liegen, stapeln sich; das gewählte steht oben. */
export function stackLabels(labels: ReadonlyArray<{ id: string; x: number; y: number }>,
  selectedId: SceneTarget | null): Map<string, SceneLabelPosition> {
  const ordered = [...labels].sort((left, right) => Number(right.id === String(selectedId)) - Number(left.id === String(selectedId)));
  const groups: Array<{ x: number; y: number; count: number }> = [];
  const positions = new Map<string, SceneLabelPosition>();
  for (const label of ordered) {
    let group = groups.find((candidate) => Math.abs(candidate.x - label.x) <= 2.5 && Math.abs(candidate.y - label.y) <= 2.5);
    if (!group) {
      group = { x: label.x, y: label.y, count: 0 };
      groups.push(group);
    }
    positions.set(label.id, { x: group.x, y: group.y, stackIndex: group.count });
    group.count++;
  }
  return positions;
}

/** Die Formate, unter denen eine Größe zur Wahl steht: Breite und Höhe in Pixeln. */
export const SIZE_PRESETS: Record<string, readonly [number, number]> = {
  "16:9": [1920, 1080], "4:1": [1600, 400], "3:1": [1500, 500], "1:1": [1080, 1080], "9:16": [1080, 1920]
};
