/** Mehrere Alerts einer Szene zusammen wählen und verschieben. */
import { moveTogether } from "../../editor";
import type { WidgetPlace } from "../../shared/widgets";
import type { SceneTarget } from "./scene-geometry";

/** Entweder ein Widget oder Topfi oder beliebig viele Alerts. Das zuletzt Gewählte steht hinten. */
export type SceneSelection = readonly SceneTarget[];

/** Nimmt einen Alert dazu oder heraus. Der letzte bleibt, und mit Widget oder Topfi mischt er sich nicht. */
export function toggleAlert(selection: SceneSelection, id: number): SceneSelection {
  if (selection.some((target) => typeof target !== "number")) return [id];
  if (!selection.includes(id)) return [...selection, id];
  return selection.length > 1 ? selection.filter((target) => target !== id) : selection;
}

export const selectionText = (count: number): string => count === 1 ? "1 Alert gewählt" : `${String(count)} Alerts gewählt`;

/** Verschiebt alle Plätze gleich weit. Erreicht einer seine Grenze, halten alle an: Die Abstände bleiben. */
export function movePlaces(places: readonly WidgetPlace[], dx: number, dy: number): WidgetPlace[] {
  return moveTogether(places.map(({ x, y, sw }) => ({ x, y, w: sw, h: 0 })), dx, dy).map(({ x, y, w }) => ({ x, y, sw: w }));
}
