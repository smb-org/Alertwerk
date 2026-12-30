/** Was „Widgets“ und Pult über die Szenen eines Widgets sagen, ohne React. */
import type { OverlayInfo } from "../../shared/overlays";
import type { WidgetView } from "../../shared/widgets";
import { MAIN_SCENE } from "../scenes/scene-places";
import { sceneNamesText } from "../scenes/scene-texts";

export interface WidgetScenes {
  /** Der Kanal hat mehr als eine Szene. Mit einer bleibt alles wie ohne Szenen. */
  isMulti: boolean;
  /** Liegt in keiner Szene: Einblenden geht nicht. */
  isNowhere: boolean;
  /** Eingeblendet, aber nicht in allen Szenen, in denen es liegt. */
  isPartial: boolean;
  /** Die Szenen, in denen es liegt, mit Namen; leer, solange die Liste einen davon nicht kennt. */
  named: Array<Pick<OverlayInfo, "key" | "name">>;
}

export function widgetScenes(widget: Pick<WidgetView, "live" | "places" | "shown_in">,
  scenes: ReadonlyArray<Pick<OverlayInfo, "key" | "name">> = []): WidgetScenes {
  const keys = widget.places.map(({ overlay }) => overlay);
  const shown = shownKeys(widget).length;
  const named = keys.flatMap((key) => scenes.find((scene) => scene.key === key) ?? []);
  return {
    // Ohne Liste verrät nur das Widget, dass es weitere Szenen gibt.
    isMulti: scenes.length > 1 || keys.length > 1 || keys.some((key) => key !== MAIN_SCENE),
    isNowhere: keys.length === 0,
    isPartial: widget.live !== null && shown > 0 && shown < keys.length,
    named: named.length === keys.length ? named : []
  };
}

const shownKeys = ({ places, shown_in }: Pick<WidgetView, "places" | "shown_in">): string[] =>
  places.map(({ overlay }) => overlay).filter((key) => shown_in.includes(key));

const countText = (count: number): string => count === 1 ? "1 Szene" : `${String(count)} Szenen`;

/** Der Anfang der Zustandszeile samt Szenen; `state` ist „Ausgeblendet“ oder „Eingeblendet seit …“. */
export function widgetWhereText(state: string, widget: Pick<WidgetView, "live" | "places" | "shown_in">,
  { isMulti, isNowhere, isPartial, named }: WidgetScenes): string {
  if (isNowhere && widget.live === null) return "Liegt in keiner Szene.";
  if (!isMulti || isNowhere) return state;
  const count = widget.places.length;
  const names = (keys: string[]): string => sceneNamesText(keys, named);
  if (isPartial) {
    const shown = shownKeys(widget);
    const which = named.length > 0 ? ` (${names(shown).replace(/^in /u, "")})` : "";
    return `${state} in ${String(shown.length)} von ${countText(count)}${which}`;
  }
  const where = named.length > 0 ? names(widget.places.map(({ overlay }) => overlay)) : `in ${countText(count)}`;
  return widget.live === null ? `${state} · liegt ${where}` : `${state} ${where}`;
}
