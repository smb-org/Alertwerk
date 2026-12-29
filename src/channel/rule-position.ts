import type { RuleEventType } from "../shared/types";

/**
 * Stelle einer neuen Regel: am Ende, aber über „Alle Verlängerungen“ und „Sonst“. `after` ist die `record_id` der
 * Regel, unter der sie direkt stehen soll. `null`: Diese Regel gibt es bei dem Ereignis nicht.
 */
export function newRulePosition(sql: SqlStorage, eventType: RuleEventType, after?: unknown): number | null {
  const pinned = sql.exec<{ position: number | null }>(
    `SELECT MIN(position) AS position FROM rule WHERE event_type = ?
     AND (is_fallback = 1 OR is_legacy_fallback = 1)`, eventType).one().position;
  if (after === undefined) {
    return pinned ?? sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM rule WHERE event_type = ?", eventType).one().n;
  }
  if (typeof after !== "string") return null;
  const above = sql.exec<{ position: number }>(
    "SELECT position FROM rule WHERE event_type = ? AND record_id = ?", eventType, after).toArray()[0];
  if (!above) return null;
  return Math.min(above.position + 1, pinned ?? above.position + 1);
}
