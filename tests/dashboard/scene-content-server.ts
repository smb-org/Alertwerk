import type { TopfiFrame } from "../../src/dashboard/scenes/scene-geometry";
import type { EditorAlert } from "../../src/dashboard/editor/preview";
import type { FieldChange, OverlayInfo, PlaceChange, SceneContent, SceneContentFailure } from "../../src/shared/overlays";
import type { CanvasSize } from "../../src/shared/types";
import { DEFAULT_WIDGET_PLACE, type WidgetPlace, type WidgetView } from "../../src/shared/widgets";

/** Der Teil des Kanals, den `PUT /overlays/:key/content` ändert. */
export interface SceneState {
  scenes: OverlayInfo[];
  alerts: EditorAlert[];
  widgets: WidgetView[];
  topfi: TopfiFrame;
  mainSize: CanvasSize;
}

class Refused extends Error {
  constructor(readonly status: number, readonly body: SceneContentFailure) { super(body.error); }
}
type About = Pick<SceneContentFailure, "kind" | "id">;

const next = (stored: number, change: FieldChange | undefined, about: About): number => {
  if (change && stored !== change.from && stored !== change.to) throw new Refused(409, { error: "revision_conflict", ...about });
  return change?.to ?? stored;
};
const moved = (stored: WidgetPlace, { x, y, sw }: PlaceChange, about: About): WidgetPlace =>
  ({ x: next(stored.x, x, about), y: next(stored.y, y, about), sw: next(stored.sw, sw, about) });
const isMoved = ({ x, y, sw }: PlaceChange): boolean => Boolean(x ?? y ?? sw);

function found<T extends { id: number; record_id: string }>(list: readonly T[], { id, record_id }: { id: number; record_id: string },
  kind: "alert" | "widget"): T {
  const item = list.find((entry) => entry.id === id);
  if (!item) throw new Refused(404, { error: `${kind}_not_found`, kind, id });
  if (item.record_id !== record_id) throw new Refused(409, { error: "record_identity_conflict", kind, id });
  return item;
}

/** Wie der Server: alles oder nichts, verglichen je Feld. Liefert den neuen Stand oder die Ablehnung. */
export function applyContent(state: SceneState, key: string, content: SceneContent): SceneState | Response {
  try {
    const scene = state.scenes.find((item) => item.key === key);
    if (!scene && key !== "main") throw new Refused(404, { error: "overlay_not_found" });
    const result = { ...state };
    if (content.size) {
      const { from, to } = content.size;
      const size = key === "main" ? state.mainSize : scene!;
      const isAt = ({ w, h }: CanvasSize) => size.w === w && size.h === h;
      if (!isAt(from) && !isAt(to)) throw new Refused(409, { error: "revision_conflict" });
      if (key === "main") result.mainSize = { ...to };
      result.scenes = state.scenes.map((item) => item === scene ? { ...item, ...to, revision: item.revision && item.revision + 1 } : item);
    }
    for (const change of content.alerts ?? []) {
      const alert = found(result.alerts, change, "alert");
      const about = { kind: "alert", id: change.id } as const;
      const places = alert.places ?? [{ overlay: "main", on: true, place: null }];
      const stored = places.find(({ overlay }) => overlay === key);
      const others = places.filter(({ overlay }) => overlay !== key);
      if (change.placed === false) {
        if (change.on !== undefined || isMoved(change)) throw new Refused(400, { error: "validation_failed", ...about });
        if (stored) result.alerts = result.alerts.map((item) => item === alert ? { ...alert, revision: alert.revision + 1, places: others } : item);
        continue;
      }
      if (!stored && !change.placed) {
        if (change.on !== undefined || isMoved(change)) throw new Refused(409, { error: "alert_not_placed", ...about });
        continue;
      }
      const frame = alert.doc.frame;
      const today = stored?.place ?? (frame ? { x: frame.x, y: frame.y, sw: frame.sw } : { x: 0, y: 0, sw: 100 });
      // In einer weiteren Szene kann niemand verschoben haben, was erst jetzt dazukommt.
      const place = stored || key === "main" ? moved(today, change, about)
        : { x: change.x?.to ?? today.x, y: change.y?.to ?? today.y, sw: change.sw?.to ?? today.sw };
      const isKept = stored !== undefined && !isMoved(change);
      const doc = key === "main" && isMoved(change) ? { ...alert.doc, frame: { ...(frame ?? result.mainSize), ...place } } : alert.doc;
      const entry = { overlay: key, on: change.on ?? stored?.on ?? true, place: isKept ? stored.place : place };
      const saved = { ...alert, doc, revision: alert.revision + 1, places: key === "main" ? [entry, ...others] : [...others, entry] };
      result.alerts = result.alerts.map((item) => item === alert ? saved : item);
    }
    for (const change of content.widgets ?? []) {
      const widget = found(result.widgets, change, "widget");
      const about = { kind: "widget", id: change.id } as const;
      const stored = widget.places.find(({ overlay }) => overlay === key)?.place;
      const others = widget.places.filter(({ overlay }) => overlay !== key);
      const hidden = widget.shown_in.filter((item) => item !== key);
      if (!stored && change.placed === undefined) throw new Refused(409, { error: "widget_not_placed", ...about });
      const base = stored ?? { x: change.x?.from ?? DEFAULT_WIDGET_PLACE.x, y: change.y?.from ?? DEFAULT_WIDGET_PLACE.y,
        sw: change.sw?.from ?? DEFAULT_WIDGET_PLACE.sw };
      // Ein- und Ausblenden lässt die Revision stehen.
      const saved = { ...widget, revision: widget.revision + (isMoved(change) || change.placed !== undefined ? 1 : 0),
        places: change.placed === false ? others : [...others, { overlay: key, place: moved(base, change, about) }],
        shown_in: change.placed !== false && (change.shown ?? widget.shown_in.includes(key)) ? [...hidden, key] : hidden };
      result.widgets = result.widgets.map((item) => item === widget ? saved : item);
    }
    if (content.topfi) {
      if (scene && !scene.topfi) throw new Refused(409, { error: "revision_conflict", kind: "topfi" });
      result.topfi = moved(state.topfi, content.topfi, { kind: "topfi" });
      // Die genannten Felder passen vielleicht nicht zu den gespeicherten.
      const foot = Math.round(result.topfi.y / 100 * 1080) + Math.round(result.topfi.sw / 100 * 1920);
      if (foot < 0 || foot > 1080) throw new Refused(409, { error: "revision_conflict", kind: "topfi" });
    }
    return result;
  } catch (error) {
    if (error instanceof Refused) return Response.json(error.body, { status: error.status });
    throw error;
  }
}
