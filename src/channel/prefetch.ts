import { applyMediaChoice, type MediaKind } from "../shared/media-list";
import type { AlertDocument } from "../shared/types";
import { isRecord, parseJson } from "./helpers";
import { alertIdFromPlan, reserveNextMedia, storedMedia, type MediaChoiceContext } from "./media-choice";

const PREFETCH_MAX = 10;

interface QueueHead {
  seq: number;
  plan: Record<string, unknown>;
  alertId: number | null;
  /** Topfi may still take the event, the alert is only its fallback. */
  topfiPending: boolean;
}

function readQueueHead(sql: SqlStorage): QueueHead | null {
  const row = sql.exec<{ seq: number; plan: string | null }>(
    "SELECT seq, plan FROM event WHERE status = 'queued' ORDER BY priority DESC, seq ASC LIMIT 1").toArray()[0];
  if (!row) return null;
  const parsed = parseJson(row.plan);
  const plan = isRecord(parsed) ? parsed : {};
  const actions = Array.isArray(plan.actions) ? plan.actions.filter(isRecord) : [];
  return { seq: row.seq, plan, alertId: alertIdFromPlan(plan),
    topfiPending: actions.some((action) => action.type === "topfi") &&
      !(isRecord(plan.topfi) && typeof plan.topfi.local === "string") };
}

/**
 * Identifies what the overlay should have loaded for the head of the queue; null when the queue is empty. Reads only
 * and must not throw on broken data, because the scheduler compares it on every wake.
 */
export function nextPrefetchKey(sql: SqlStorage): string | null {
  const head = readQueueHead(sql);
  if (!head) return null;
  const alert = head.alertId === null ? undefined : sql.exec<{ revision: number; media_next_id: number | null }>(
    "SELECT revision, media_next_id FROM alert WHERE id = ?", head.alertId).toArray()[0];
  const stored = isRecord(head.plan.media_choice) && head.plan.media_choice.alert_id === head.alertId
    ? head.plan.media_choice.media_id : null;
  const choice = Number.isSafeInteger(stored) ? stored as number : alert?.media_next_id ?? "none";
  // The effective start of the chosen video: a changed trim start loads it again from the new position.
  const start = typeof choice === "number" ? trimStart(sql, choice) : 0;
  return [head.seq, head.alertId ?? "none", alert?.revision ?? "none", choice,
    head.topfiPending ? "metadata" : "full", start].join(":");
}

function trimStart(sql: SqlStorage, mediaId: number): number {
  const row = sql.exec<{ kind: string; trim_start_ms: number | null }>(
    "SELECT kind, trim_start_ms FROM media WHERE id = ?", mediaId).toArray()[0];
  return row?.kind === "video" && Number.isSafeInteger(row.trim_start_ms) && row.trim_start_ms! > 0 ? row.trim_start_ms! : 0;
}

/**
 * Media of the next alert, the chosen list entry first. Reserves that entry if the event has no choice of its own.
 * With `trim` (the owner can trim) the fully loaded video carries its trimmed start as `start_ms`.
 */
export function planNextPrefetch(ctx: MediaChoiceContext, options: { trim: boolean } = { trim: false }):
Array<{ media_id: number; kind: MediaKind; full?: true; start_ms?: number }> {
  const head = readQueueHead(ctx.sql);
  // A replay plays its stored scene, not the alert document.
  if (!head || head.alertId === null || Number.isSafeInteger(head.plan.replay_of)) return [];
  const alert = ctx.sql.exec<{ doc: string }>("SELECT doc FROM alert WHERE id = ?", head.alertId).toArray()[0];
  if (!alert) return [];
  // A forced test whose entry has left the list draws its own on delivery; it must not touch the reservation.
  const forcedTest = isRecord(head.plan.media_choice) && head.plan.media_choice.forced === true;
  const choice = storedMedia(ctx.sql, head.plan) ?? (forcedTest ? null : reserveNextMedia(ctx, head.alertId));
  const doc = applyMediaChoice(JSON.parse(alert.doc) as AlertDocument, choice);
  const ids = new Set<number>(choice ? [choice.media_id] : []);
  for (const layer of doc.layers) {
    if (layer.type === "image" || layer.type === "video") ids.add(layer.media_id);
  }
  if (doc.sound_media_id !== null) ids.add(doc.sound_media_id);
  return [...ids].slice(0, PREFETCH_MAX).flatMap((id) => {
    const media = ctx.sql.exec<{ kind: MediaKind }>("SELECT kind FROM media WHERE id = ?", id).toArray()[0];
    if (!media) return [];
    const full = id === choice?.media_id && media.kind === "video" && !head.topfiPending;
    const start = full && options.trim ? trimStart(ctx.sql, id) : 0;
    return [{ media_id: id, kind: media.kind, ...(full ? { full: true as const } : {}), ...(start > 0 ? { start_ms: start } : {}) }];
  });
}
