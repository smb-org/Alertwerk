import { findMediaListLayer, type ListMediaKind, type MediaChoice } from "../shared/media-list";
import type { AlertDocument } from "../shared/types";
import { isRecord, parseJson } from "./helpers";
import { pickPersonalMedia } from "./personal-media";

export interface MediaChoiceContext {
  sql: SqlStorage;
  transactionSync<T>(run: () => T): T;
  random(): number;
}

/** Binding choice of an event, stored as `plan.media_choice`. */
export interface StoredMediaChoice {
  alert_id: number;
  layer_id: string;
  media_id: number;
  forced?: true;
}

/** Video that takes the place of the one in a layer of an alert without a media list. */
export interface LayerVideo { layer_id: string; media_id: number }

interface ListEntry extends Record<string, string | number> { id: number; kind: ListMediaKind; name: string }

interface AlertMediaList {
  layerId: string;
  /** Existing entries in list order. */
  entries: ListEntry[];
  lastId: number | null;
  nextId: number | null;
}

/** Alert played by this plan; for Topfi that is the fallback alert. */
export function alertIdFromPlan(plan: unknown): number | null {
  const actions = isRecord(plan) && Array.isArray(plan.actions) ? plan.actions.filter(isRecord) : [];
  const action = actions.find((item) => item.type === "alert" || item.type === "topfi");
  const alertId = action?.type === "topfi" ? action.fallback_alert_id : action?.alert_id;
  return Number.isSafeInteger(alertId) && (alertId as number) > 0 ? alertId as number : null;
}

function readMediaList(sql: SqlStorage, alertId: number | null): AlertMediaList | null {
  if (alertId === null) return null;
  const alert = sql.exec<{ doc: string; media_last_id: number | null; media_next_id: number | null }>(
    "SELECT doc, media_last_id, media_next_id FROM alert WHERE id = ?", alertId).toArray()[0];
  const layer = alert ? findMediaListLayer(JSON.parse(alert.doc) as AlertDocument) : null;
  if (!alert || !layer?.media_list) return null;
  const entries = sql.exec<ListEntry>(
    `SELECT media.id, media.kind, media.name FROM json_each(?) AS entry JOIN media ON media.id = entry.value
     WHERE media.pending_deletion = 0 AND media.kind IN ('image','video') ORDER BY entry.key`,
    JSON.stringify(layer.media_list.ids)).toArray();
  return { layerId: layer.id, entries, lastId: alert.media_last_id, nextId: alert.media_next_id };
}

/** Entries that may play next: all but the last one played, unless it is the only one left. */
function freshEntries(list: AlertMediaList): ListEntry[] {
  const fresh = list.entries.filter((entry) => entry.id !== list.lastId);
  return fresh.length > 0 ? fresh : list.entries;
}

/** Existing entry the event is already bound to; a choice made for another alert does not count. */
function boundEntry(list: AlertMediaList | null, alertId: number | null, stored: unknown): ListEntry | null {
  if (!isRecord(stored) || stored.alert_id !== alertId) return null;
  return list?.entries.find((entry) => entry.id === stored.media_id) ?? null;
}

function draw(entries: readonly ListEntry[], random: () => number): ListEntry | null {
  return entries[Math.min(entries.length - 1, Math.floor(random() * entries.length))] ?? null;
}

/**
 * Binds the event to one entry of its alert's media list before anything is played, or to a video of its person
 * (`plan.personal_media`), which leaves the rotation of the list alone. Without a list that video comes as `replace`
 * instead of `choice`: a choice would decide the end of the scene alone, with `replace` every video layer counts.
 * Reads `plan` and `render` anew, because actions running in parallel write the same columns; callers must go on with
 * the returned plan.
 */
export function chooseMedia(ctx: MediaChoiceContext, seq: number): {
  plan: Record<string, unknown> | null; choice: MediaChoice | null; replace?: LayerVideo
} {
  return ctx.transactionSync(() => {
    const row = ctx.sql.exec<{ plan: string | null; render: string | null; delivery_attempts: number }>(
      "SELECT plan, render, delivery_attempts FROM event WHERE seq = ?", seq).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!row || !isRecord(plan)) return { plan: null, choice: null };
    const storedRender = parseJson(row.render);
    const render = isRecord(storedRender) ? storedRender : {};
    const save = (): void => {
      ctx.sql.exec("UPDATE event SET plan = ?, render = ? WHERE seq = ?",
        JSON.stringify(plan), JSON.stringify(render), seq);
    };

    const alertId = alertIdFromPlan(plan);
    // Only a return to the queue after sending counts as an attempt, an owner change during preparation does not.
    const personal = pickPersonalMedia(ctx, plan, alertId, row.delivery_attempts > 0);
    if (personal && alertId !== null) {
      const rest = { ...plan.personal_media as Record<string, unknown> };
      delete rest.choice;
      if (personal.issue === null) {
        const { target, video } = personal;
        const bound: LayerVideo = { layer_id: target.layer_id, media_id: video.id };
        plan.personal_media = { ...rest, choice: { alert_id: alertId, ...bound } };
        delete plan.media_choice;
        render.media_choice = { media_id: video.id, name: video.name, kind: "video", personal: true };
        delete render.personal_media_issue;
        save();
        return target.via === "list" ? { plan, choice: { ...bound, kind: "video" } } : { plan, choice: null, replace: bound };
      }
      plan.personal_media = rest;
      render.personal_media_issue = personal.issue;
      save();
    }
    const list = readMediaList(ctx.sql, alertId);
    const stored = isRecord(plan.media_choice) ? plan.media_choice : null;
    const forced = list !== null && stored?.forced === true;
    const kept = boundEntry(list, alertId, stored);
    let entry = kept;
    if (!entry && list) {
      const fresh = freshEntries(list);
      // The reserved entry belongs to the next regular event; a forced test must not use it up.
      entry = (forced ? undefined : fresh.find((candidate) => candidate.id === list.nextId)) ?? draw(fresh, ctx.random);
    }

    if (!list || !entry || alertId === null) {
      const stale = stored !== null && !forced || render.media_choice !== undefined;
      if (!forced) delete plan.media_choice;
      delete render.media_choice;
      if (stale) save();
      return { plan, choice: null };
    }

    // Always the current list layer: the stored layer may have been replaced since.
    plan.media_choice = { alert_id: alertId, layer_id: list.layerId, media_id: entry.id,
      ...(forced ? { forced: true } : {}) } satisfies StoredMediaChoice;
    render.media_choice = { media_id: entry.id, name: entry.name, kind: entry.kind };
    save();
    if (!forced) {
      // A redelivery leaves the reservation to the next event, unless that would repeat its entry.
      const nextId = kept && list.nextId !== entry.id ? list.nextId : null;
      ctx.sql.exec("UPDATE alert SET media_last_id = ?, media_next_id = ? WHERE id = ?", entry.id, nextId, alertId);
    }
    return { plan, choice: { layer_id: list.layerId, media_id: entry.id, kind: entry.kind } };
  });
}

/** Entry an event is already bound to by its plan, without changing anything. */
export function storedMedia(sql: SqlStorage, plan: Record<string, unknown>): MediaChoice | null {
  if (!isRecord(plan.media_choice)) return null;
  const alertId = alertIdFromPlan(plan);
  const list = readMediaList(sql, alertId);
  const entry = boundEntry(list, alertId, plan.media_choice);
  return list && entry ? { layer_id: list.layerId, media_id: entry.id, kind: entry.kind } : null;
}

/** Entry the next event without a choice of its own will play, so that it can be loaded ahead. */
export function reserveNextMedia(ctx: MediaChoiceContext, alertId: number): MediaChoice | null {
  return ctx.transactionSync(() => {
    const list = readMediaList(ctx.sql, alertId);
    if (!list) return null;
    const fresh = freshEntries(list);
    const entry = fresh.find((candidate) => candidate.id === list.nextId) ?? draw(fresh, ctx.random);
    if (!entry) return null;
    if (entry.id !== list.nextId) {
      ctx.sql.exec("UPDATE alert SET media_next_id = ? WHERE id = ?", entry.id, alertId);
    }
    return { layer_id: list.layerId, media_id: entry.id, kind: entry.kind };
  });
}

/** Entry the event played, as stored in `render`; replays copy it along. */
export function playedMedia(render: unknown):
{ media_id: number; name: string; kind: ListMediaKind; personal?: true } | null {
  const stored = isRecord(render) ? render.media_choice : null;
  if (!isRecord(stored) || !Number.isSafeInteger(stored.media_id) || typeof stored.name !== "string" ||
      stored.name === "" || (stored.kind !== "video" && stored.kind !== "image")) return null;
  return { media_id: stored.media_id as number, name: stored.name, kind: stored.kind,
    ...(stored.personal === true ? { personal: true as const } : {}) };
}

/** Event-log summary with the played entry appended. */
export function summaryWithMedia(summary: string, render: unknown): string {
  const played = playedMedia(render);
  if (!played) return summary;
  return summary === "" ? played.name : `${summary} · ${played.name}`;
}
