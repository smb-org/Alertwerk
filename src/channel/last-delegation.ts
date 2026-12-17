import { isRecord, parseJson } from "./helpers";

export interface LastDelegation {
  seq: number;
  at: number;
  type: string;
  outcome: "running" | "played" | "unconfirmed" | "fallback" | "failed";
}

interface DelegationRow extends Record<string, string | number | null> {
  seq: number;
  event_type: string;
  received_at: number;
  status: string;
  deadline_at: number | null;
  plan: string | null;
  render: string | null;
}

function topfiPart(json: string | null): Record<string, unknown> {
  const value = parseJson(json);
  return isRecord(value) && isRecord(value.topfi) ? value.topfi : {};
}

/**
 * `attempts` is no proof, it already counts the reservation before the request. Rows from before `sent_at` count only
 * with other evidence that a request went out.
 */
function wasSent(plan: Record<string, unknown>, render: Record<string, unknown>): boolean {
  return Number.isSafeInteger(plan.sent_at) || typeof plan.job_id === "string" ||
    Number.isSafeInteger(plan.may_play_until) || Number.isSafeInteger(render.status);
}

function outcomeOf(row: DelegationRow, plan: Record<string, unknown>,
  render: Record<string, unknown>): LastDelegation["outcome"] {
  if (["failed", "expired", "ignored"].includes(row.status)) return "failed";
  if (typeof plan.local === "string") return "fallback";
  if (row.status === "delegated" && row.deadline_at === null) return render.state === "done" ? "played" : "unconfirmed";
  return "running";
}

/**
 * The latest real event that was sent to Topfi. Reads row by row and stops at the first hit. There is deliberately no
 * filter on `status`: SQLite could then use `event_queue` and would have to read and sort all rows first.
 */
export function findLastDelegation(sql: SqlStorage): LastDelegation | null {
  const rows = sql.exec<DelegationRow>(
    `SELECT seq, event_type, received_at, status, deadline_at, plan, render FROM event
     WHERE is_test = 0 AND attempts > 0 ORDER BY received_at DESC, seq DESC`);
  for (const row of rows) {
    const plan = topfiPart(row.plan);
    const render = topfiPart(row.render);
    if (wasSent(plan, render)) {
      return { seq: row.seq, at: row.received_at, type: row.event_type, outcome: outcomeOf(row, plan, render) };
    }
  }
  return null;
}
