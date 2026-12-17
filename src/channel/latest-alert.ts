import { isRecord, parseJson } from "./helpers";

function isPositiveId(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function showsAlert(planJson: string | null, renderJson: string | null): boolean {
  const plan = parseJson(planJson);
  const actions = isRecord(plan) && Array.isArray(plan.actions) ? plan.actions.filter(isRecord) : [];
  if (actions.some((action) => action.type === "alert" && isPositiveId(action.alert_id) ||
      action.type === "topfi" && isPositiveId(action.fallback_alert_id))) return true;
  const render = parseJson(renderJson);
  return isRecord(render) && isRecord(render.scene);
}

/**
 * The latest event that brought an alert to the stage. Runs for every status request in the object that plays the
 * alerts, so it reads row by row and stops at the first hit instead of loading all plans and scenes. The unary plus
 * keeps SQLite off `event_queue`: with that index it would read and sort all rows first instead of walking
 * `event_recent` backwards.
 */
export function findLatestAlert(sql: SqlStorage): { at: number; type: string } | null {
  const rows = sql.exec<{ event_type: string; received_at: number; plan: string | null; render: string | null }>(
    `SELECT event_type, received_at, plan, render FROM event
     WHERE is_test = 0 AND event_type NOT IN ('stream.online', 'stream.offline')
       AND +status IN ('queued', 'playing', 'done', 'failed', 'delegating', 'delegated')
     ORDER BY received_at DESC, seq DESC`);
  for (const row of rows) {
    if (showsAlert(row.plan, row.render)) return { at: row.received_at, type: row.event_type };
  }
  return null;
}
