import type { EventUse } from "../../shared/changes";
import { isRecord, parseJson } from "../helpers";
import type { ChangeContext } from "./context";

// Events that still need something: while they wait or play, it must not be deleted.

type SqlContext = Pick<ChangeContext, "sql">;

/** Events that wait or play with one of these alerts, also only as the fallback of Topfi. */
export function eventsUsingAlerts(ctx: SqlContext, ids: ReadonlySet<unknown>): EventUse[] {
  return eventsWith(ctx, "status IN ('queued','playing','pending_eval','delegating') OR deadline_at IS NOT NULL", (action) =>
    action.type === "alert" && ids.has(action.alert_id) || action.type === "topfi" && ids.has(action.fallback_alert_id));
}

/** Events that are still going to change one of these counters. */
export function eventsUsingCounters(ctx: SqlContext, names: ReadonlySet<unknown>): EventUse[] {
  return eventsWith(ctx, "(fx_pending = 1 OR status = 'pending_eval') AND plan IS NOT NULL", (action) =>
    action.type === "counter" && names.has(action.counter) || action.type === "ignore" && names.has(action.count_as));
}

function eventsWith(ctx: SqlContext, condition: string, isUse: (action: Record<string, unknown>) => boolean): EventUse[] {
  const found: EventUse[] = [];
  for (const event of ctx.sql.exec<{ seq: number; plan: string | null; status: string }>(
    `SELECT seq, plan, status FROM event WHERE ${condition}`)) {
    const plan = parseJson(event.plan);
    if (isRecord(plan) && Array.isArray(plan.actions) && plan.actions.some((action) => isRecord(action) && isUse(action))) {
      found.push({ kind: "event", id: event.seq, name: event.status });
    }
  }
  return found;
}
