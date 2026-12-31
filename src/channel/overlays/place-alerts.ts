import { isDocumentTooLarge } from "../../shared/compose";
import type { AlertFrame } from "../../shared/types";
import { MAIN_OVERLAY } from "../constants";
import { isRecord, parseJson } from "../helpers";
import { currentPlace, readAlertPlaces, type OverlayPlace, type StoredAlertPlace } from "./alert-places";
import { overlayExists, type OverlayContext } from "./read";

/*
 * One alert in one scene, its switch and its place: read, compared and written. It is in the scene if it has a row there. The
 * row has the switch and, in a further scene, the place; in the first scene the place is `frame` of the alert. An alert
 * without a place in a further scene gets the one it is at, so that it no longer moves along with the first scene.
 */

export type AlertRow = { id: number; record_id: string; revision: number; doc: string;
  x: number | null; y: number | null; sw: number | null; on: number | null };

/** `on` and `place` do not count if it is taken out. */
export interface AlertChange { row: AlertRow; takeOut: boolean; on: boolean; place: OverlayPlace; doc: string; frame: AlertFrame | null }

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

/**
 * The document, the frame in it, whether the alert is in the scene, and its switch and place there. For one that is not in
 * it, `place` is where it would be: at its `frame`.
 */
export function alertState(overlay: string, row: AlertRow):
{ doc: unknown; frame: AlertFrame | null; isPlaced: boolean; on: boolean; place: OverlayPlace } {
  const doc = parseJson(row.doc);
  const frame = isRecord(doc) && isRecord(doc.frame) ? doc.frame as unknown as AlertFrame : null;
  return { doc, frame, isPlaced: row.on !== null, on: row.on === 1, place: currentPlace(overlay, row, frame) };
}

/**
 * What has to be written, null if nothing, or why the document cannot be: a place in the first scene needs one that can be
 * read and is not too large with its `frame`. An alert that is not in the scene is put into it. `mainSize` is the size of the
 * first scene.
 */
export function alertChange(overlay: string, row: AlertRow, wanted: { on: boolean; place: OverlayPlace },
  mainSize: { w: number; h: number }): AlertChange | "object_required" | "document_too_large" | null {
  const isMain = overlay === MAIN_OVERLAY;
  const { doc, frame, isPlaced, on, place: today } = alertState(overlay, row);
  const { place } = wanted;
  const isMoved = place.x !== today.x || place.y !== today.y || place.sw !== today.sw;
  if (isPlaced && !isMoved && wanted.on === on) return null;
  const change = { row, takeOut: false, on: wanted.on, place, doc: row.doc, frame };
  if (!isMain || !isMoved) return change;
  if (!isRecord(doc)) return "object_required";
  // Without a frame the alert fills the first scene, so that is the size of its canvas.
  const moved = { ...(frame ?? mainSize), ...place };
  const json = JSON.stringify({ ...doc, frame: moved });
  return isDocumentTooLarge(json) ? "document_too_large" : { ...change, doc: json, frame: moved };
}

/** Takes the alert out of the scene, null if it is not in it. The alert itself stays as it is. */
export function alertRemoval(overlay: string, row: AlertRow): AlertChange | null {
  const { frame, isPlaced, on, place } = alertState(overlay, row);
  return isPlaced ? { row, takeOut: true, on, place, doc: row.doc, frame } : null;
}

/** In the transaction of the caller. */
export function writeAlertChange({ sql }: Pick<OverlayContext, "sql">, overlay: string, { row, takeOut, on, place, doc }: AlertChange,
  now: number): void {
  if (takeOut) sql.exec("DELETE FROM overlay_alert WHERE overlay = ? AND alert_record_id = ?", overlay, row.record_id);
  else {
    const { x, y, sw } = overlay === MAIN_OVERLAY ? { x: null, y: null, sw: null } : place;
    sql.exec(`INSERT OR REPLACE INTO overlay_alert (overlay, alert_record_id, x, y, sw, "on") VALUES (?, ?, ?, ?, ?, ?)`,
      overlay, row.record_id, x, y, sw, on ? 1 : 0);
  }
  sql.exec("UPDATE alert SET doc = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
    doc, now, row.id, row.revision, row.record_id);
}
