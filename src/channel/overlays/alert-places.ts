/** In which scenes an alert is and plays, and at which place: free functions that only read, but for `writeAlertPlaces` and `putInMain`. */
import { placeInScene } from "../../shared/compose";
import type { AlertPlaceInfo } from "../../shared/overlays";
import type { AlertDocument, AlertFrame, ResolvedScene, ScenePlace } from "../../shared/types";
import { canonicalJson } from "../changes/print";
import { MAIN_OVERLAY } from "../constants";
import { deliveryStates, type DeliveryOverlay, type OverlayView } from "../delivery";
import { isRecord, parseJson } from "../helpers";
import { alertIdFromPlan } from "../media-choice";
import { sceneAtPlace } from "../overlay-caps";
import { overlayExists, readOverlays, type OverlayContext } from "./read";

export interface AlertPlaceContext extends OverlayContext {
  /** The media token of a scene, null while it has none. */
  overlayMediaToken(overlay: string): string | null;
}

/** A place in percent of a scene, whatever its size. */
export type OverlayPlace = Pick<ScenePlace, "x" | "y" | "sw">;

/** An alert by its identity, with the place it has in the first scene; null if it fills that scene. */
export interface PlacedAlert { recordId: string; frame: OverlayPlace | null }

/**
 * `plan.replay_alert`: which alert a replay shows and in which scenes the original ran. Only a deleted alert plays by
 * these places. The one in the first scene is part of the stored scene and therefore null here.
 */
export interface ReplayAlert { record_id: string; overlays: Record<string, OverlayPlace | null> }

/** A scene an event is switched on in, whether or not it can get it. `view` as in `DeliveryOverlay`, still without a token. */
interface EnabledOverlay { key: string; view: Pick<OverlayView, "place"> | null }

/**
 * A row of `overlay_alert` in a stored state: scene, left, top, width in percent of the scene, whether it is on there. An alert
 * is only in the scenes it has a row for. In the first one that has no place, which is `frame` of the alert.
 */
export type StoredAlertPlace = [overlay: string, x: number | null, y: number | null, sw: number | null, on: number];

const IN_MAIN: StoredAlertPlace = [MAIN_OVERLAY, null, null, null, 1];

type PlaceRow = { overlay: string; x: number | null; y: number | null; sw: number | null; on: number };

/** For an alert without a place of its own: from the top left over the whole width. */
const WHOLE_WIDTH: OverlayPlace = { x: 0, y: 0, sw: 100 };
const ONLY_MAIN: readonly EnabledOverlay[] = [{ key: MAIN_OVERLAY, view: null }];

export function readPlace(value: unknown): OverlayPlace | null {
  if (!isRecord(value)) return null;
  const { x, y, sw } = value;
  return typeof x === "number" && typeof y === "number" && typeof sw === "number" ? { x, y, sw } : null;
}

/** All rows of an alert, also those of scenes that are deleted. */
export function readAlertPlaces({ sql }: Pick<OverlayContext, "sql">, recordId: string): StoredAlertPlace[] {
  return sql.exec<PlaceRow>(`SELECT overlay, x, y, sw, "on" FROM overlay_alert WHERE alert_record_id = ? ORDER BY overlay`, recordId)
    .toArray().map((row) => [row.overlay, row.x, row.y, row.sw, row.on]);
}

/** Replaces all rows of an alert. Events may have another scene to wait for then, so the caller plans the next wake. */
export function writeAlertPlaces({ sql }: Pick<OverlayContext, "sql">, recordId: string, places: readonly StoredAlertPlace[]): void {
  sql.exec("DELETE FROM overlay_alert WHERE alert_record_id = ?", recordId);
  for (const [overlay, x, y, sw, on] of places) {
    sql.exec(`INSERT INTO overlay_alert (overlay, alert_record_id, x, y, sw, "on") VALUES (?, ?, ?, ?, ?, ?)`,
      overlay, recordId, x, y, sw, on);
  }
}

/** Puts an alert into the first scene, on, unless it has a row there. In the transaction of the caller. */
export function putInMain({ sql }: Pick<OverlayContext, "sql">, recordId: string): void {
  sql.exec(`INSERT OR IGNORE INTO overlay_alert (overlay, alert_record_id, "on") VALUES (?, ?, 1)`, MAIN_OVERLAY, recordId);
}

export function isInMain(places: readonly unknown[]): boolean {
  return places.some((place) => Array.isArray(place) && place[0] === MAIN_OVERLAY);
}

/** What places from before version 22 mean: without a row for the first scene the alert is there, and on. */
export function withMainPlace(places: readonly StoredAlertPlace[]): StoredAlertPlace[] {
  return isInMain(places) ? [...places] : [...places, IN_MAIN].sort(([a], [b]) => a < b ? -1 : 1);
}

/**
 * The short form of places, only for the print of an alert: what differs from one that is on in the first scene only. It is
 * part of stored prints, so it must never change; that an alert is not in the first scene has to be said beside it. Never
 * write it to the table and never put it into an export.
 *
 * A row of a further scene that is off and has no place drops out, so the print does not tell it from no row. Nothing may
 * therefore write such a row.
 */
export function effectiveAlertPlaces(places: readonly StoredAlertPlace[]): StoredAlertPlace[] {
  return places.flatMap(([overlay, x, y, sw, on]): StoredAlertPlace[] => {
    if (overlay === MAIN_OVERLAY) return on === 0 ? [[overlay, null, null, null, 0]] : [];
    const place = readPlace({ x, y, sw });
    return on === 1 || place ? [[overlay, place?.x ?? null, place?.y ?? null, place?.sw ?? null, on]] : [];
  });
}

/** See `StoredAlertPlace`; each scene once. */
export function isAlertPlaceList(value: unknown): value is StoredAlertPlace[] {
  return Array.isArray(value) && value.every((place: unknown) => Array.isArray(place) && place.length === 5 &&
    typeof place[0] === "string" && place[0] !== "" && (place[4] === 0 || place[4] === 1) &&
    place.slice(1, 4).every((number) => number === null || Number.isFinite(number))) &&
    new Set(value.map(([overlay]: StoredAlertPlace) => overlay)).size === value.length;
}

/** Where an alert is in a scene, with its row there if it has one. In the first scene only `frame` counts. */
export function currentPlace(overlay: string, row: Record<"x" | "y" | "sw", number | null>, frame: unknown): OverlayPlace {
  return (overlay === MAIN_OVERLAY ? null : readPlace(row)) ?? readPlace(frame) ?? WHOLE_WIDTH;
}

/**
 * Tells for each alert, by its `record_id` and its document, its switch and its place in every scene that has a row for it.
 * Reads the rows of all alerts that exist at once; those of deleted or replaced ones stay unread.
 */
export function alertPlaceViews(ctx: OverlayContext): (recordId: string, doc: unknown) => AlertPlaceInfo[] {
  const scenes = readOverlays(ctx).map(({ key }) => key);
  const rows = new Map<string, Map<string, PlaceRow>>();
  for (const { alert_record_id: recordId, ...row } of ctx.sql.exec<PlaceRow & { alert_record_id: string }>(
    `SELECT alert_record_id, overlay, x, y, sw, "on" FROM overlay_alert
     WHERE alert_record_id IN (SELECT record_id FROM alert)`).toArray()) {
    const places = rows.get(recordId) ?? new Map<string, PlaceRow>();
    rows.set(recordId, places.set(row.overlay, row));
  }
  return (recordId, doc) => scenes.flatMap((overlay): AlertPlaceInfo[] => {
    const row = rows.get(recordId)?.get(overlay);
    const place = overlay === MAIN_OVERLAY ? isRecord(doc) ? doc.frame : null : row;
    return row ? [{ overlay, on: row.on === 1, place: readPlace(place) }] : [];
  });
}

/** The alert as a delivery needs it, from its row and its document. */
export function placedAlert(recordId: string, frame: unknown): PlacedAlert {
  return { recordId, frame: readPlace(frame) };
}

/**
 * The frame an alert has now, for a delivery that was prepared from the document `prepared`. Null if what was prepared
 * counts: the alert is deleted, replaced or cannot be read, or more than the frame was changed, because a new frame does not
 * fit old layers.
 */
export function movedFrame({ sql }: Pick<OverlayContext, "sql">, recordId: string, prepared: string): { frame: AlertFrame | undefined } | null {
  const row = sql.exec<{ doc: string }>("SELECT doc FROM alert WHERE record_id = ?", recordId).toArray()[0];
  if (!row || row.doc === prepared) return null;
  const [now, before] = [parseJson(row.doc), parseJson(prepared)];
  if (!isRecord(now) || !isRecord(before)) return null;
  const isSame = canonicalJson({ ...now, frame: undefined }) === canonicalJson({ ...before, frame: undefined });
  return isSame ? { frame: (now as unknown as AlertDocument).frame } : null;
}

function findAlert(ctx: Pick<OverlayContext, "sql">, column: "id" | "record_id", value: number | string): PlacedAlert | null {
  const row = ctx.sql.exec<{ record_id: string; frame: string | null }>(
    `SELECT record_id, CASE WHEN json_valid(doc) THEN doc -> '$.frame' END AS frame FROM alert WHERE ${column} = ?`,
    value).toArray()[0];
  return row ? placedAlert(row.record_id, row.frame === null ? null : JSON.parse(row.frame)) : null;
}

/** The scenes an alert is switched on in. */
function alertOverlays(ctx: OverlayContext, { recordId, frame }: PlacedAlert): EnabledOverlay[] {
  const rows = new Map(ctx.sql.exec<PlaceRow>(
    `SELECT overlay, x, y, sw, "on" FROM overlay_alert WHERE alert_record_id = ?`, recordId
  ).toArray().map((row) => [row.overlay, row]));
  return readOverlays(ctx).flatMap(({ key, w, h }): EnabledOverlay[] => {
    const row = rows.get(key);
    if (row?.on !== 1) return [];
    return [{ key, view: key === MAIN_OVERLAY ? null : { place: placeInScene({ w, h }, readPlace(row) ?? frame ?? WHOLE_WIDTH) } }];
  });
}

/** How many alerts are switched on in a scene, as `alertOverlays` has it. */
export function alertCountIn({ sql }: Pick<OverlayContext, "sql">, overlay: string): number {
  return sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM alert JOIN overlay_alert AS place ON place.alert_record_id = alert.record_id
    WHERE place.overlay = ? AND place."on" = 1`, overlay).one().n;
}

/** All alerts that are in a scene, on or not, each with the place it has there. */
export function alertsIn({ sql }: Pick<OverlayContext, "sql">, overlay: string): Array<{ recordId: string; place: OverlayPlace; on: number }> {
  return sql.exec<{ record_id: string; x: number | null; y: number | null; sw: number | null; on: number; frame: string | null }>(
    `SELECT alert.record_id, place.x, place.y, place.sw, place."on", CASE WHEN json_valid(alert.doc) THEN alert.doc -> '$.frame' END AS frame
     FROM alert JOIN overlay_alert AS place ON place.alert_record_id = alert.record_id
     WHERE place.overlay = ? ORDER BY alert.id`, overlay).toArray()
    .map((row) => ({ recordId: row.record_id, place: currentPlace(overlay, row, parseJson(row.frame)), on: row.on }));
}

/** Where a replay plays: like its alert today, or, once that is deleted, where the original ran and nowhere else. */
function replayOverlays(ctx: OverlayContext, origin: ReplayAlert): EnabledOverlay[] {
  const alert = findAlert(ctx, "record_id", origin.record_id);
  if (alert) {
    const place = alert.frame && placeInScene(ctx.sceneSize(), alert.frame);
    return alertOverlays(ctx, alert).map((overlay) =>
      overlay.key === MAIN_OVERLAY ? { ...overlay, view: { place } } : overlay);
  }
  return readOverlays(ctx).filter(({ key }) => Object.hasOwn(origin.overlays, key)).map(({ key, w, h }) => ({ key,
    view: key === MAIN_OVERLAY ? null : { place: placeInScene({ w, h }, origin.overlays[key] ?? WHOLE_WIDTH) } }));
}

/**
 * The scenes an event is switched on in by its plan. An alert nobody can identify any more belongs to the first scene: a
 * replay from before the identity was stored, or an event whose alert is gone.
 */
function enabledOverlays(ctx: OverlayContext, plan: unknown, prepared: PlacedAlert | null = null): EnabledOverlay[] {
  if (isRecord(plan) && Number.isSafeInteger(plan.replay_of)) {
    const origin = readReplayAlert(plan);
    return origin ? replayOverlays(ctx, origin) : [...ONLY_MAIN];
  }
  const alertId = alertIdFromPlan(plan);
  const alert = prepared ?? (alertId === null ? null : findAlert(ctx, "id", alertId));
  return alert ? alertOverlays(ctx, alert) : [...ONLY_MAIN];
}

/** The keys of these scenes, also of one without a token: the event has a scene then, it only cannot get there. */
export function enabledOverlayKeys(ctx: OverlayContext, plan: unknown): string[] {
  return enabledOverlays(ctx, plan).map(({ key }) => key);
}

/**
 * The scenes an event goes to by its plan. `prepared` is the alert it was prepared with; that one counts from then on,
 * even if it is deleted or its id is given to another alert meanwhile. A further scene without a token is left out,
 * because its page would get the addresses of the first scene.
 */
export function planOverlays(ctx: AlertPlaceContext, plan: unknown, prepared: PlacedAlert | null = null): DeliveryOverlay[] {
  return enabledOverlays(ctx, plan, prepared).flatMap(({ key, view }): DeliveryOverlay[] => {
    if (view === null) return [{ key, view }];
    const mediaToken = key === MAIN_OVERLAY ? null : ctx.overlayMediaToken(key);
    return key !== MAIN_OVERLAY && mediaToken === null ? [] : [{ key, view: { ...view, mediaToken } }];
  });
}

export function readReplayAlert(plan: unknown): ReplayAlert | null {
  const stored = isRecord(plan) ? plan.replay_alert : null;
  if (!isRecord(stored) || typeof stored.record_id !== "string" || !isRecord(stored.overlays)) return null;
  return { record_id: stored.record_id,
    overlays: Object.fromEntries(Object.entries(stored.overlays).map(([key, place]) => [key, readPlace(place)])) };
}

/** Notes in `render` which alert went out and where it is in the further scenes, for a later replay. */
export function noteDeliveredAlert(render: Record<string, unknown>, recordId: string | null, overlays: DeliveryOverlay[]): void {
  const places = overlays.flatMap(({ key, view }) => {
    const place = key === MAIN_OVERLAY ? null : readPlace(view?.place);
    return place ? [[key, place] as const] : [];
  });
  if (recordId === null) delete render.alert_record_id;
  else render.alert_record_id = recordId;
  if (places.length === 0) delete render.overlay_places;
  else render.overlay_places = Object.fromEntries(places);
}

/**
 * The scene a replay stores: at the place the first scene got it, which `noteDeliveredAlert` leaves out. So a replay of
 * this replay plays there too once the alert is deleted. The same object if the first scene was no target or got it as
 * it was stored.
 */
export function sceneOfReplay(scene: ResolvedScene, overlays: DeliveryOverlay[]): ResolvedScene {
  const view = overlays.find(({ key }) => key === MAIN_OVERLAY)?.view;
  return view ? sceneAtPlace(scene, view) : scene;
}

/**
 * Takes out of the copied `render` what belongs to the delivery of the original and returns it for the plan of the
 * replay. A replay that was never delivered passes on what its own plan (`sourcePlan`) says.
 */
export function takeReplayAlert(render: Record<string, unknown>, sourcePlan: unknown): ReplayAlert | null {
  const { overlays, alert_record_id: recordId, overlay_places: storedPlaces } = render;
  delete render.overlays;
  delete render.alert_record_id;
  delete render.overlay_places;
  if (overlays === undefined) return readReplayAlert(sourcePlan);
  if (typeof recordId !== "string") return null;
  const places = isRecord(storedPlaces) ? storedPlaces : {};
  return { record_id: recordId, overlays: Object.fromEntries(Object.keys(deliveryStates({ overlays }))
    .map((key) => [key, key === MAIN_OVERLAY ? null : readPlace(places[key])])) };
}

/** Whether a replay has nowhere left to play: its alert is deleted, and so is every scene the original ran in. */
export function isReplayGone(ctx: AlertPlaceContext, { record_id: recordId, overlays }: ReplayAlert): boolean {
  return findAlert(ctx, "record_id", recordId) === null && !Object.keys(overlays).some((key) => overlayExists(ctx, key));
}
