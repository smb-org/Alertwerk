import { applyMediaChoice, type MediaKind } from "../shared/media-list";
import { replaceLayerVideo } from "../shared/personal-media";
import type { AlertDocument } from "../shared/types";
import { isRecord, parseJson } from "./helpers";
import { alertIdFromPlan, reserveNextMedia, storedMedia, type MediaChoiceContext } from "./media-choice";
import { isForTopfi } from "./overlays/topfi";
import { plannedPersonalVideo, readPersonalMediaState, suggestPersonalMedia } from "./personal-media";

const PREFETCH_MAX = 10;

interface QueueHead {
  seq: number;
  plan: Record<string, unknown>;
  alertId: number | null;
  /** Topfi may still take the event, the alert is only its fallback. */
  topfiPending: boolean;
}

/** The waiting event `seq`, or the head of the queue. */
function readQueueHead(sql: SqlStorage, seq: number | null): QueueHead | null {
  const row = sql.exec<{ seq: number; plan: string | null }>(
    `SELECT seq, plan FROM event WHERE status = 'queued' AND seq = COALESCE(?, seq)
     ORDER BY priority DESC, seq ASC LIMIT 1`, seq).toArray()[0];
  if (!row) return null;
  const parsed = parseJson(row.plan);
  const plan = isRecord(parsed) ? parsed : {};
  return { seq: row.seq, plan, alertId: alertIdFromPlan(plan), topfiPending: isForTopfi(plan) };
}

/**
 * Identifies what the pages should have loaded for the waiting event `seq`, by default the head of the queue; null when
 * it does not wait. The same for every scene. Reads only and must not throw on broken data, because the scheduler
 * compares it on every wake.
 */
export function nextPrefetchKey(sql: SqlStorage, seq: number | null = null): string | null {
  const head = readQueueHead(sql, seq);
  if (!head) return null;
  const alert = head.alertId === null ? undefined : sql.exec<{ revision: number; media_next_id: number | null }>(
    "SELECT revision, media_next_id FROM alert WHERE id = ?", head.alertId).toArray()[0];
  const keyFor = (choice: number | string, start: number): string => [head.seq, head.alertId ?? "none",
    alert?.revision ?? "none", choice, head.topfiPending ? "metadata" : "full", start].join(":");
  const personal = readPersonalMediaState(sql, head.plan, head.alertId);
  if (personal?.issue === null) {
    // `person-` keeps these keys apart from those of the media list, which takes over when the last video is gone.
    const video = head.topfiPending ? null : plannedPersonalVideo(head.plan, head.alertId, personal.videos);
    return keyFor(`person-${video?.id ?? "none"}`, video ? trimStart(sql, video.id) : 0);
  }
  const stored = isRecord(head.plan.media_choice) && head.plan.media_choice.alert_id === head.alertId
    ? head.plan.media_choice.media_id : null;
  const choice = Number.isSafeInteger(stored) ? stored as number : alert?.media_next_id ?? "none";
  // The effective start of the chosen video: a changed trim start loads it again from the new position.
  return keyFor(choice, typeof choice === "number" ? trimStart(sql, choice) : 0);
}

function trimStart(sql: SqlStorage, mediaId: number): number {
  const row = sql.exec<{ kind: string; trim_start_ms: number | null }>(
    "SELECT kind, trim_start_ms FROM media WHERE id = ?", mediaId).toArray()[0];
  return row?.kind === "video" && Number.isSafeInteger(row.trim_start_ms) && row.trim_start_ms! > 0 ? row.trim_start_ms! : 0;
}

/** Document of the next alert as its scene will play it, and the medium chosen for it. */
function documentAhead(ctx: MediaChoiceContext, { seq, plan, topfiPending }: QueueHead, alertId: number, saved: AlertDocument):
{ doc: AlertDocument; chosenId: number | null } {
  if (readPersonalMediaState(ctx.sql, plan, alertId)?.issue === null) {
    // Topfi may still take the event: no suggestion, and no reservation for an entry that a video of the person replaces.
    const suggested = topfiPending ? null : suggestPersonalMedia(ctx, seq, alertId);
    if (!suggested) return { doc: applyMediaChoice(saved, null), chosenId: null };
    const { target: { layer_id: layerId, via }, video: { id } } = suggested;
    return { chosenId: id, doc: via === "list" ? applyMediaChoice(saved, { layer_id: layerId, media_id: id, kind: "video" })
      : replaceLayerVideo(saved, layerId, id) };
  }
  // A forced test whose entry has left the list draws its own on delivery; it must not touch the reservation.
  const forcedTest = isRecord(plan.media_choice) && plan.media_choice.forced === true;
  const choice = storedMedia(ctx.sql, plan) ?? (forcedTest ? null : reserveNextMedia(ctx, alertId));
  return { doc: applyMediaChoice(saved, choice), chosenId: choice?.media_id ?? null };
}

/**
 * Media of the alert of the waiting event `seq`, the chosen one first: a video of the person, suggested in the plan of
 * the event, or the list entry, reserved if the event has no choice of its own. Because it reserves, one call is for all
 * pages. With `trim` (all of them can trim, as for the delivery) the fully loaded video carries its trimmed start as
 * `start_ms`.
 */
export function planNextPrefetch(ctx: MediaChoiceContext, seq: number, options: { trim: boolean }):
Array<{ media_id: number; r2_key: string; kind: MediaKind; full?: true; start_ms?: number }> {
  const head = readQueueHead(ctx.sql, seq);
  // A replay plays its stored scene, not the alert document.
  if (!head || head.alertId === null || Number.isSafeInteger(head.plan.replay_of)) return [];
  const alert = ctx.sql.exec<{ doc: string }>("SELECT doc FROM alert WHERE id = ?", head.alertId).toArray()[0];
  if (!alert) return [];
  const { doc, chosenId } = documentAhead(ctx, head, head.alertId, JSON.parse(alert.doc) as AlertDocument);
  const ids = new Set<number>(chosenId === null ? [] : [chosenId]);
  for (const layer of doc.layers) {
    if (layer.type === "image" || layer.type === "video") ids.add(layer.media_id);
  }
  if (doc.sound_media_id !== null) ids.add(doc.sound_media_id);
  return [...ids].slice(0, PREFETCH_MAX).flatMap((id) => {
    const media = ctx.sql.exec<{ r2_key: string; kind: MediaKind }>("SELECT r2_key, kind FROM media WHERE id = ?", id).toArray()[0];
    if (!media) return [];
    const full = id === chosenId && media.kind === "video" && !head.topfiPending;
    const start = full && options.trim ? trimStart(ctx.sql, id) : 0;
    return [{ media_id: id, r2_key: media.r2_key, kind: media.kind,
      ...(full ? { full: true as const } : {}), ...(start > 0 ? { start_ms: start } : {}) }];
  });
}
