import type { ChangeActor } from "../../shared/changes";
import { isDocumentTooLarge } from "../../shared/compose";
import type { PlacedAlertInfo } from "../../shared/overlays";
import type { AlertFrame } from "../../shared/types";
import { validateWidgetPlace } from "../../shared/widgets";
import type { ChangeContext } from "../changes/context";
import { changeElements } from "../changes/element";
import { ALERT_LIMIT, MAIN_OVERLAY } from "../constants";
import { isRecord, parseJson } from "../helpers";
import { failure, identityConflict, invalid, type ExpectedIdentity, type StoreFailure } from "../store-failure";
import { alertPlaceViews, currentPlace, readAlertPlaces, type OverlayPlace, type StoredAlertPlace } from "./alert-places";
import { overlayExists, type OverlayContext } from "./read";

type PlaceAlertsContext = ChangeContext & OverlayContext;

/** One item of the request; `place` is null if it names none. */
interface WantedAlert extends ExpectedIdentity { id: number; on: boolean; place: OverlayPlace | null }

export type AlertRow = { id: number; record_id: string; revision: number; doc: string;
  x: number | null; y: number | null; sw: number | null; on: number | null };

export interface AlertChange { row: AlertRow; on: boolean; place: OverlayPlace; doc: string; frame: AlertFrame | null }

const ITEM_KEYS = ["id", "expected_revision", "expected_record_id", "on", "x", "y", "sw"];

/**
 * Switches alerts on or off in one scene and moves them there: all of them or none, with one entry in the history. An alert
 * that is already as wanted is left alone, and so is missing in the answer. In the first scene the place is `frame` of the
 * alert, and only an alert that is switched off has a row. In a further scene the row has both; an alert without a place
 * there gets the one it is at, so that it no longer moves along with the first scene.
 *
 * Afterwards `nextWake()`: an alert that waits may have lost its last scene. If the entry cannot be written, a
 * `ChangeLogError` is thrown and nothing is changed.
 */
export function placeAlerts(ctx: PlaceAlertsContext, input: { overlay: unknown; alerts: unknown }, actor: ChangeActor,
  now: number): { ok: true; alerts: PlacedAlertInfo[] } | StoreFailure {
  const wanted = readWanted(input.alerts);
  if (!Array.isArray(wanted)) return wanted;
  const { overlay } = input;
  if (typeof overlay !== "string" || !overlayExists(ctx, overlay)) return failure("overlay_not_found", 404);

  const rows = readAlertRows(ctx, overlay, wanted.map(({ id }) => id));
  const changes: AlertChange[] = [];
  for (const [index, item] of wanted.entries()) {
    const row = rows.get(item.id);
    if (!row) return { ...failure("alert_not_found", 404), id: item.id };
    const conflict = identityConflict(row, item);
    if (conflict) return { ...conflict, id: item.id };
    const change = alertChange(overlay, row, item, ctx.sceneSize());
    if (typeof change === "string") return invalid([{ field: `alerts[${String(index)}].doc`, code: change }]);
    if (change) changes.push(change);
  }
  if (changes.length === 0) return { ok: true, alerts: [] };

  ctx.transaction(() => changeElements(ctx, { elements: changes.map(({ row }) => ({ kind: "alert" as const, key: row.record_id })),
    action: "update", actor, now }, () => {
    for (const change of changes) writeAlertChange(ctx, overlay, change, now);
  }));
  const placesOf = alertPlaceViews(ctx);
  return { ok: true, alerts: changes.map(({ row: { id, record_id, revision }, frame }) =>
    ({ id, record_id, revision: revision + 1, frame, places: placesOf(record_id, { frame }) })) };
}

/** The rows a duplicate of this alert gets, without those of scenes that are deleted; null if there is no such alert. */
export function placesToCopy(ctx: OverlayContext, recordId: unknown): StoredAlertPlace[] | null {
  if (typeof recordId !== "string" || ctx.sql.exec("SELECT 1 FROM alert WHERE record_id = ?", recordId).toArray().length === 0) return null;
  return readAlertPlaces(ctx, recordId).filter(([overlay]) => overlayExists(ctx, overlay));
}

/** The alerts with these ids that exist, each with its row in the scene. */
export function readAlertRows({ sql }: Pick<OverlayContext, "sql">, overlay: string, ids: readonly number[]): Map<number, AlertRow> {
  // One parameter for all ids: a query takes at most 100.
  return new Map(sql.exec<AlertRow>(
    `SELECT alert.id, alert.record_id, alert.revision, alert.doc, place.x, place.y, place.sw, place."on"
     FROM alert LEFT JOIN overlay_alert AS place ON place.alert_record_id = alert.record_id AND place.overlay = ?
     WHERE alert.id IN (SELECT value FROM json_each(?))`, overlay, JSON.stringify(ids)
  ).toArray().map((row) => [row.id, row]));
}

/** The document, the frame in it, and the switch and place the alert has in the scene now. */
export function alertState(overlay: string, row: AlertRow): { doc: unknown; frame: AlertFrame | null; on: boolean; place: OverlayPlace } {
  const doc = parseJson(row.doc);
  const frame = isRecord(doc) && isRecord(doc.frame) ? doc.frame as unknown as AlertFrame : null;
  return { doc, frame, on: overlay === MAIN_OVERLAY ? row.on !== 0 : row.on === 1, place: currentPlace(overlay, row, frame) };
}

/**
 * What has to be written, null if nothing, or why the document cannot be: a place in the first scene needs one that can be
 * read and is not too large with its `frame`. `mainSize` is the size of the first scene.
 */
export function alertChange(overlay: string, row: AlertRow, wanted: { on: boolean; place: OverlayPlace | null },
  mainSize: { w: number; h: number }): AlertChange | "object_required" | "document_too_large" | null {
  const isMain = overlay === MAIN_OVERLAY;
  const { doc, frame, on, place: today } = alertState(overlay, row);
  const place = wanted.place ?? today;
  const isMoved = place.x !== today.x || place.y !== today.y || place.sw !== today.sw;
  if (!isMoved && wanted.on === on) return null;
  const change = { row, on: wanted.on, place, doc: row.doc, frame };
  if (!isMain || !isMoved) return change;
  if (!isRecord(doc)) return "object_required";
  // Without a frame the alert fills the first scene, so that is the size of its canvas.
  const moved = { ...(frame ?? mainSize), ...place };
  const json = JSON.stringify({ ...doc, frame: moved });
  return isDocumentTooLarge(json) ? "document_too_large" : { ...change, doc: json, frame: moved };
}

/** In the transaction of the caller. */
export function writeAlertChange({ sql }: PlaceAlertsContext, overlay: string, { row, on, place, doc }: AlertChange, now: number): void {
  if (overlay === MAIN_OVERLAY && on) sql.exec("DELETE FROM overlay_alert WHERE overlay = ? AND alert_record_id = ?", overlay, row.record_id);
  else {
    const { x, y, sw } = overlay === MAIN_OVERLAY ? { x: null, y: null, sw: null } : place;
    sql.exec(`INSERT OR REPLACE INTO overlay_alert (overlay, alert_record_id, x, y, sw, "on") VALUES (?, ?, ?, ?, ?, ?)`,
      overlay, row.record_id, x, y, sw, on ? 1 : 0);
  }
  sql.exec("UPDATE alert SET doc = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
    doc, now, row.id, row.revision, row.record_id);
}

function readWanted(raw: unknown): WantedAlert[] | StoreFailure {
  if (!Array.isArray(raw)) return invalid([{ field: "alerts", code: "array_required" }]);
  if (raw.length > ALERT_LIMIT) return invalid([{ field: "alerts", code: "alert_limit" }]);
  const wanted: WantedAlert[] = [];
  const problems: Array<{ field: string; code: string }> = [];
  const ids = new Set<unknown>();
  for (const [index, item] of (raw as unknown[]).entries()) {
    const at = `alerts[${String(index)}]`;
    if (!isRecord(item)) { problems.push({ field: at, code: "object_required" }); continue; }
    const { id, on, x, y, sw, expected_revision, expected_record_id } = item;
    const unknown = Object.keys(item).find((key) => !ITEM_KEYS.includes(key));
    const hasPlace = [x, y, sw].some((value) => value !== undefined);
    // The same limits as for `frame` in `compose.ts`.
    const place = hasPlace ? validateWidgetPlace({ x, y, sw }) : null;
    if (unknown !== undefined) problems.push({ field: `${at}.${unknown}`, code: "unknown_key" });
    if (!Number.isSafeInteger(id) || (id as number) <= 0) problems.push({ field: `${at}.id`, code: "id" });
    else if (ids.has(id)) problems.push({ field: `${at}.id`, code: "duplicate" });
    if (typeof on !== "boolean") problems.push({ field: `${at}.on`, code: "boolean" });
    if (hasPlace && !place) problems.push({ field: `${at}.place`, code: "range" });
    ids.add(id);
    wanted.push({ id: id as number, on: on as boolean, place, expected_revision, expected_record_id });
  }
  return problems.length > 0 ? invalid(problems) : wanted;
}
