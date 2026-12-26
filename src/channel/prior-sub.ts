import type { SubUpgradeInfo } from "../events";
import { PENDING_EVAL_TTL_MS, SUB_NOTICE_TTL_MS } from "./constants";
import { isRecord, parseJson } from "./helpers";

/** `kv` key: viewer id to receipt time of a chat notice that proves an earlier subscription. */
const RESUB_HINTS_KEY = "sub_resub_hints";
/** The longest a subscribe event can wait after its notice: the notice window plus the pending time. */
export const RESUB_HINT_TTL_MS = SUB_NOTICE_TTL_MS + PENDING_EVAL_TTL_MS;
const RESUB_HINT_LIMIT = 500;

export interface PriorSubQuery {
  userId: string;
  /** Purchase time from Twitch. */
  eventAt: number;
  now: number;
  /** The stored row of the event in question; `null` while it is being received and has no row yet. */
  own: { seq: number; received_at: number } | null;
}

/**
 * Whether Alertwerk knows of a subscription of this viewer other than the event in question. Order of arrival counts
 * for events and history, because an older event may be delivered late. Only `sub_state` is compared by purchase time:
 * it also holds the state the event itself wrote (same time) or a snapshot taken after the purchase.
 */
export function hasSubscribedBefore(sql: SqlStorage, { userId, eventAt, now, own }: PriorSubQuery): boolean {
  const ownSeq = own?.seq ?? Number.MAX_SAFE_INTEGER;
  const receivedAt = own?.received_at ?? Number.MAX_SAFE_INTEGER;
  if (sql.exec<{ found: number }>(
    `SELECT 1 AS found FROM sub_seen WHERE user_id = ? AND first_at < ?
     UNION ALL
     SELECT 1 AS found FROM sub_state WHERE user_id = ? AND source_event_at < ?
       AND (source_event_at > 0 OR updated_at < ?)
     UNION ALL
     SELECT 1 AS found FROM event WHERE user_id = ? AND seq < ? AND is_test = 0 AND status <> 'failed'
       AND event_type IN ('channel.subscribe','channel.subscription.message')
     LIMIT 1`, userId, receivedAt, userId, eventAt, eventAt, userId, ownSeq
  ).toArray().length > 0) return true;
  return Object.hasOwn(freshHints(sql, now), userId);
}

/** The stamp with `prior_sub` where an earlier subscription is known, now or when `stored` was written. */
export function withPriorSub(sql: SqlStorage, stamp: SubUpgradeInfo, stored: unknown, query: PriorSubQuery): SubUpgradeInfo {
  return isRecord(stored) && stored.prior_sub === true || hasSubscribedBefore(sql, query)
    ? { ...stamp, prior_sub: true } : stamp;
}

/** Keeps the proof of a resub notice for a subscribe event that arrives later. Rule conditions never read it. */
export function rememberResubHint(sql: SqlStorage, userId: string, now: number): void {
  const others = Object.entries(freshHints(sql, now)).filter(([id]) => id !== userId)
    .sort(([, left], [, right]) => left - right).slice(1 - RESUB_HINT_LIMIT);
  writeHints(sql, [...others, [userId, now]]);
}

export function dropExpiredResubHints(sql: SqlStorage, now: number): void {
  const stored = readHints(sql);
  const fresh = Object.entries(freshHints(sql, now));
  if (stored !== null && (fresh.length === 0 || fresh.length < Object.keys(stored).length)) writeHints(sql, fresh);
}

function readHints(sql: SqlStorage): Record<string, unknown> | null {
  const row = sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", RESUB_HINTS_KEY).toArray()[0];
  if (!row) return null;
  const value = parseJson(row.value);
  return isRecord(value) ? value : {};
}

function freshHints(sql: SqlStorage, now: number): Record<string, number> {
  return Object.fromEntries(Object.entries(readHints(sql) ?? {})
    .filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > now - RESUB_HINT_TTL_MS));
}

function writeHints(sql: SqlStorage, hints: Array<[string, number]>): void {
  if (hints.length === 0) sql.exec("DELETE FROM kv WHERE key = ?", RESUB_HINTS_KEY);
  else sql.exec("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    RESUB_HINTS_KEY, JSON.stringify(Object.fromEntries(hints)));
}
