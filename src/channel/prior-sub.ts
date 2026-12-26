import type { SubUpgradeInfo } from "../events";
import { PENDING_EVAL_TTL_MS, SUB_NOTICE_TTL_MS, SUB_SNAPSHOT_RETRY_MS } from "./constants";
import { isRecord, parseJson } from "./helpers";
import type { EventSqlRow } from "./types";

/** `kv` key: viewer id to receipt time of a chat notice or resub message that proves an earlier subscription. */
const RESUB_HINTS_KEY = "sub_resub_hints";
/** The longest a subscribe event can wait after its notice: the notice window plus the pending time. */
export const RESUB_HINT_TTL_MS = SUB_NOTICE_TTL_MS + PENDING_EVAL_TTL_MS;
const RESUB_HINT_LIMIT = 500;
/** Longer than the alarm tick that ends a snapshot run: `done_at` is the start of that tick, its pages come later. */
const SNAPSHOT_TICK_MARGIN_MS = 10_000;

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
 * for events and history, because an older event may be delivered late. `sub_state` is compared by purchase time: it
 * also holds the state the event itself wrote (same time) or a snapshot taken after the purchase. So are ends that
 * still await their reconcile: one before the purchase belongs to an earlier subscription. A state known only from a
 * snapshot run does not count if that run may have found the purchase itself.
 * Of the event log only waiting rows are read, through the status index: evaluated ones are in `sub_seen`, and a resub
 * that expired while waiting is in `sub_message_reconcile` or `sub_state`.
 */
export function hasSubscribedBefore(sql: SqlStorage, { userId, eventAt, now, own }: PriorSubQuery): boolean {
  const ownSeq = own?.seq ?? Number.MAX_SAFE_INTEGER;
  const receivedAt = own?.received_at ?? Number.MAX_SAFE_INTEGER;
  if (sql.exec<{ found: number }>(
    `SELECT 1 AS found FROM sub_seen WHERE user_id = ? AND first_at < ?
     UNION ALL
     SELECT 1 AS found FROM sub_state WHERE user_id = ? AND source_event_at > 0 AND source_event_at < ?
     UNION ALL
     SELECT 1 AS found FROM event INDEXED BY event_queue
       WHERE status = 'pending_eval' AND user_id = ? AND +seq < ? AND is_test = 0
         AND event_type IN ('channel.subscribe','channel.subscription.message')
     UNION ALL
     SELECT 1 AS found FROM sub_message_reconcile WHERE user_id = ? AND arrival_seq < ?
     UNION ALL
     SELECT 1 AS found FROM sub_end_reconcile WHERE user_id = ? AND source_event_at < ?
     LIMIT 1`, userId, receivedAt, userId, eventAt, userId, ownSeq,
    userId, ownSeq, userId, eventAt
  ).toArray().length > 0) return true;
  const snapshotRow = sql.exec<{ updated_at: number }>(
    "SELECT updated_at FROM sub_state WHERE user_id = ? AND source_event_at = 0 AND updated_at < ?", userId, eventAt
  ).toArray()[0];
  if (snapshotRow && !snapshotMayHoldPurchase(sql, snapshotRow.updated_at, eventAt)) return true;
  return Object.hasOwn(freshHints(sql, now), userId);
}

/**
 * Whether the snapshot run that wrote a row may have read its page only after the purchase. `updated_at` is the start
 * of the run, which can span several ticks. A failed run leaves no `run_at`, only the time of the next try.
 */
function snapshotMayHoldPurchase(sql: SqlStorage, updatedAt: number, eventAt: number): boolean {
  const row = sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = 'sub_snapshot'").toArray()[0];
  const value = row ? parseJson(row.value) : null;
  const { run_at: runAt, done_at: doneAt, next_at: nextAt } = isRecord(value) ? value : {};
  if (runAt === updatedAt) return true;
  const endedAt = typeof doneAt === "number" && doneAt >= updatedAt ? doneAt
    : typeof nextAt === "number" ? nextAt - SUB_SNAPSHOT_RETRY_MS : null;
  return endedAt !== null && eventAt <= endedAt + SNAPSHOT_TICK_MARGIN_MS;
}

/** The stamp with `prior_sub` where an earlier subscription is known, now or when the stored `payload` was written. */
export function withPriorSub(sql: SqlStorage, stamp: SubUpgradeInfo, payload: Record<string, unknown> | null,
  query: PriorSubQuery): SubUpgradeInfo {
  return payload !== null && provesPriorSub(payload) || hasSubscribedBefore(sql, query)
    ? { ...stamp, prior_sub: true } : stamp;
}

/**
 * The payload of a waiting event at the moment its decision is adopted. A subscribe event takes over a proof that
 * arrived while it waited, whatever it waited for. The decision itself stays as it is.
 */
export function payloadWithPriorSub(sql: SqlStorage, row: EventSqlRow, now: number): unknown {
  const payload = parseJson(row.payload);
  if (row.event_type !== "channel.subscribe" || row.is_test === 1 || !row.user_id || !isRecord(payload) ||
      !isRecord(payload.alertwerk_sub) || provesPriorSub(payload) ||
      !hasSubscribedBefore(sql, { userId: row.user_id, eventAt: row.occurred_at, now, own: row })) return payload;
  const proven = { ...payload, alertwerk_sub: { ...payload.alertwerk_sub, prior_sub: true } };
  sql.exec("UPDATE event SET payload = ? WHERE seq = ?", JSON.stringify(proven), row.seq);
  return proven;
}

/**
 * The payload of a subscribe event that waits for another one: its stamp is made again on release, but the proof
 * stays, because the other event may enter `sub_seen` only after this one was received.
 */
export function withoutSubStamp(payload: Record<string, unknown>): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...payload, ...(provesPriorSub(payload) ? { alertwerk_prior_sub: true } : {}) };
  delete rest.alertwerk_sub;
  delete rest.alertwerk_sub_notice;
  return rest;
}

function provesPriorSub(payload: Record<string, unknown>): boolean {
  return payload.alertwerk_prior_sub === true ||
    isRecord(payload.alertwerk_sub) && payload.alertwerk_sub.prior_sub === true;
}

/** Keeps the proof of a resub, from chat or its own event, for a subscribe event that waits or arrives later. Rule conditions never read it. */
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
