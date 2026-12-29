import { findMediaListLayer } from "../shared/media-list";
import type { AlertDocument } from "../shared/types";
import type { StoredMediaChoice } from "./media-choice";

export const ALERT_TEST_REASON = "alert_test";

export type AlertTestError = "force_alert_missing" | "force_media_mismatch" | "alert_not_in_scene";

export interface AlertTestContext {
  sql: SqlStorage;
  /** The scenes the alert of a plan is switched on in. */
  enabledOverlayKeys(plan: unknown): string[];
}

/** Plan of a test that plays one alert without any rule; `ctx` is added by the caller. */
export interface AlertTestPlan {
  rule_id: null;
  choice_index: null;
  actions: Array<{ type: "alert"; alert_id: number; i: 0; source: "always"; state: "pending" }>;
  text_override: null;
  media_choice?: StoredMediaChoice;
}

/**
 * Checks the alert and the optional entry against the saved document and builds the plan of an alert test.
 * Alert ids are reused after a delete, so a test from an open editor passes the record id of the alert it shows.
 * An alert that is not in any scene is refused: its test would only expire.
 */
export function resolveAlertTest(
  { sql, enabledOverlayKeys }: AlertTestContext, alertId: number, mediaId?: number, recordId?: string
): { plan: AlertTestPlan; reason: typeof ALERT_TEST_REASON } | AlertTestError {
  const alert = sql.exec<{ doc: string; record_id: string }>("SELECT doc, record_id FROM alert WHERE id = ?", alertId).toArray()[0];
  if (!alert || (recordId !== undefined && alert.record_id !== recordId)) return "force_alert_missing";
  const plan: AlertTestPlan = { rule_id: null, choice_index: null, text_override: null,
    actions: [{ type: "alert", alert_id: alertId, i: 0, source: "always", state: "pending" }] };
  if (mediaId !== undefined) {
    const layer = findMediaListLayer(JSON.parse(alert.doc) as AlertDocument);
    const exists = layer?.media_list?.ids.includes(mediaId) === true && sql.exec(
      "SELECT 1 FROM media WHERE id = ? AND pending_deletion = 0 AND kind IN ('image','video')", mediaId
    ).toArray().length > 0;
    if (!layer || !exists) return "force_media_mismatch";
    plan.media_choice = { alert_id: alertId, layer_id: layer.id, media_id: mediaId, forced: true };
  }
  return enabledOverlayKeys(plan).length === 0 ? "alert_not_in_scene" : { plan, reason: ALERT_TEST_REASON };
}
