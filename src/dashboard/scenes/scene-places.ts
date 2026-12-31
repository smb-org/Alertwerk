/** Was in welcher Szene liegt: reine Auskünfte über Alerts und Widgets. */
import type { AlertPlaceInfo, OverlayInfo } from "../../shared/overlays";
import type { AlertDocument } from "../../shared/types";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";

/** Schlüssel der ersten Szene. */
export const MAIN_SCENE = "main";

/** Ein Alert, wie Liste und Regeln ihn kennen. `places` fehlt in einem alten Cache. */
export interface PlacedAlert {
  doc?: AlertDocument;
  places?: AlertPlaceInfo[];
}

type Place = NonNullable<AlertPlaceInfo["place"]>;

/**
 * Ohne Eintrag liegt er nicht dort, und `place` ist, wo er hinkäme. Ohne eigenen Platz gilt `frame`, sonst links oben in
 * voller Breite. Ohne `places`: nur erste Szene.
 */
export function alertInScene({ doc, places }: PlacedAlert, key: string): { isPlaced: boolean; on: boolean; place: Place } {
  const entry = places?.find((item) => item.overlay === key);
  const frame = doc?.frame;
  const place = entry?.place ?? (frame ? { x: frame.x, y: frame.y, sw: frame.sw } : { x: 0, y: 0, sw: 100 });
  const isOnlyMain = !places && key === MAIN_SCENE;
  return { isPlaced: isOnlyMain || entry !== undefined, on: isOnlyMain || entry?.on === true, place };
}

/** Schlüssel der Szenen, in denen der Alert an ist. */
export function scenesOfAlert({ places }: PlacedAlert): string[] {
  return places ? places.filter((item) => item.on).map((item) => item.overlay) : [MAIN_SCENE];
}

/** Wo es mit einem Alert weitergeht: die erste Szene, in der er liegt, an oder aus, sonst die erste des Kanals. */
export const sceneToShow = ({ places }: PlacedAlert): string => places?.[0]?.overlay ?? MAIN_SCENE;

/** Die eine Szene, in der Topfi liegt; solange die Liste fehlt, gilt die erste. */
export function sceneOfTopfi(scenes: ReadonlyArray<Pick<OverlayInfo, "key" | "topfi">> | undefined): string {
  return scenes?.find(({ topfi }) => topfi)?.key ?? MAIN_SCENE;
}

/** `place: null`: Das Widget liegt dort nicht. */
export function widgetInScene(widget: Pick<WidgetView, "places" | "shown_in">,
  key: string): { place: WidgetPlace | null; shown: boolean } {
  return { place: widget.places.find((item) => item.overlay === key)?.place ?? null, shown: widget.shown_in.includes(key) };
}

/** Womit es weitergeht, wenn ein gewählter Eintrag wegfällt: der nächste danach, den es noch gibt, sonst der davor. */
export function neighbourOf<T>(before: readonly T[], gone: T, now: readonly T[]): T | null {
  const at = before.indexOf(gone);
  if (at < 0) return null;
  return [...before.slice(at + 1), ...before.slice(0, at).reverse()].find((item) => now.includes(item)) ?? null;
}
