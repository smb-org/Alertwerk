import type { HotWordPick } from "../../shared/hot-words";
import { widgetKindInfo, type WidgetItem } from "../../shared/widgets";
import { storedSchemaVersion, type ChangeContext } from "../changes/context";
import { MAIN_OVERLAY } from "../constants";
import { parseJson } from "../helpers";
import { supportsWidgets } from "../overlay-caps";
import { chatAllowsShow, widgetChatState } from "./chat-state";
import { stopWidgetTimer, type WidgetRuntime } from "./chat-tap";
import type { WidgetContext } from "./context";
import { parseRound, startRound, type HotWordsRound } from "./hot-words-round";
import { serverKind } from "./kinds";
import { decodeWidgetSettings, hasPlace, isPlaced, placeOf, readWidgets } from "./store";

/*
 * Which widgets are shown: the rows of `widget_live`. It is operation, not configuration, so nothing here writes an entry
 * in the history. `widget_live_overlay` says in which scenes a run is shown (`shown_at`: since when there; `run_at`: the
 * `shown_at` of the run): whoever writes or removes a row of `widget_live` does that with its rows there. Nothing reads
 * them yet. Nothing here plans an alarm either: whoever shows or hides calls `nextWake()` afterwards, which asks
 * `nextWidgetDueAt`.
 *
 * Every open overlay page that can show widgets hears of them, not only the one that gets the alerts. Showing and hiding
 * by hand send the message themselves; whoever changes what is shown in any other way calls `sendWidgets` once it is saved.
 * New counts are sent and saved by the timer in `chat-tap.ts`.
 *
 * The round of Hot Words that runs is in memory and newer than its row. Everything that reads it goes through
 * `roundInMemory`, so whoever removes a row needs to know nothing of the memory.
 */

type Sql = Pick<ChangeContext, "sql">;
type RoundContext = Pick<WidgetContext, "sql" | "runtime">;

/** The version that brought the tables for widgets. */
export const WIDGET_SCHEMA_VERSION = 18;

type ShowResult = { ok: true } | { ok: false; error: string; status: number };

/** Always begins anew, also for a widget that is already shown. One that needs the chat is only shown while it hears it. */
export function showWidget(ctx: WidgetContext, id: number, now: number): ShowResult {
  const result = writeShown(ctx, id, now);
  if (result.ok) announceSwitch(ctx, id);
  return result;
}

/** Works in every state of the channel, and for a widget that is not shown. */
export function hideWidget(ctx: WidgetContext, id: number): void {
  if (writeHidden(ctx, id)) announceSwitch(ctx, id);
}

/** `showWidget` without `announceSwitch`, for a transaction that writes more than this. With `answers`, only for Hot Words, nothing else counts. */
export function writeShown(ctx: WidgetContext, id: number, now: number, answers: HotWordPick[] | null = null): ShowResult {
  if (ctx.isSuspended()) return { ok: false, error: "channel_suspended", status: 409 };
  const row = ctx.sql.exec<{ kind: string; settings: string }>("SELECT kind, settings FROM widget WHERE id = ?", id).toArray()[0];
  if (!row) return { ok: false, error: "widget_not_found", status: 404 };
  const info = widgetKindInfo(row.kind);
  if (!info) return { ok: false, error: "widget_kind_unknown", status: 400 };
  if (!hasPlace(ctx, id)) return { ok: false, error: "widget_not_placed", status: 409 };
  if (!chatAllowsShow(widgetChatState(ctx, row.kind))) return { ok: false, error: "chat_unavailable", status: 409 };
  const settings = decodeWidgetSettings(row.settings)?.settings ?? info.defaults();
  if (serverKind(row.kind).isEmpty(settings)) return { ok: false, error: "widget_empty", status: 409 };
  ctx.sql.exec("INSERT OR REPLACE INTO widget_live (widget_id, shown_at, hide_at, saved_at, data) VALUES (?, ?, ?, ?, ?)",
    id, now, now + info.hideAfterMs(settings), now, encodeData(answers ? startRound(answers) : serverKind(row.kind).start(settings)));
  ctx.sql.exec("DELETE FROM widget_live_overlay WHERE widget_id = ?", id);
  ctx.sql.exec("INSERT INTO widget_live_overlay (widget_id, overlay, shown_at, run_at) VALUES (?, ?, ?, ?)",
    id, MAIN_OVERLAY, now, now);
  return { ok: true };
}

/** `hideWidget` without `announceSwitch`. Returns whether the widget was shown. */
export function writeHidden(ctx: Sql, id: number): boolean {
  ctx.sql.exec("DELETE FROM widget_live_overlay WHERE widget_id = ?", id);
  return ctx.sql.exec("DELETE FROM widget_live WHERE widget_id = ? RETURNING widget_id", id).toArray().length > 0;
}

/**
 * What follows once a widget was shown or hidden. Never call it before that is saved: if saving fails, the round in memory
 * goes on, with the counts that are not saved yet.
 */
export function announceSwitch(ctx: WidgetContext, id: number): void {
  forgetRound(ctx.runtime, id);
  sendWidgets(ctx);
}

/** The round that runs, and the settings of its widget as they are stored: as a text it is easy to see that they changed. */
export interface RunningRound {
  round: HotWordsRound;
  /** When it began, from the row that the round belongs to. */
  shownAt: number;
  settings: string;
}

/**
 * The round in memory, if it still belongs to what is shown. If its row is gone, is of another showing, or is overdue and only
 * waits for the alarm, the round is dropped here, unsaved counts included: this is the only place that compares the two.
 */
export function roundInMemory(ctx: RoundContext, now: number): RunningRound | null {
  const { owner, round } = ctx.runtime;
  if (!owner || !round) return null;
  const row = ctx.sql.exec<{ settings: string; shown_at: number }>(`SELECT widget.settings, widget_live.shown_at
    FROM widget_live JOIN widget ON widget.id = widget_live.widget_id
    WHERE widget_live.widget_id = ? AND widget_live.shown_at = ? AND widget_live.hide_at > ? AND widget.record_id = ?`,
  owner.widget_id, owner.shown_at, now, owner.record_id).toArray()[0];
  if (row) return { round, shownAt: row.shown_at, settings: row.settings };
  dropRound(ctx.runtime);
  return null;
}

/** The round that chat counts for, also after a restart of the object: then it goes on with what was saved. */
export function runningRound(ctx: RoundContext, now: number): RunningRound | null {
  const { runtime } = ctx;
  const known = roundInMemory(ctx, now);
  if (known || runtime.loaded) return known;
  const row = ctx.sql.exec<{ widget_id: number; record_id: string; shown_at: number; settings: string; data: string | null }>(
    `SELECT widget_live.widget_id, widget.record_id, widget_live.shown_at, widget.settings, widget_live.data
     FROM widget_live JOIN widget ON widget.id = widget_live.widget_id
     WHERE widget.kind = 'hot_words' AND widget_live.hide_at > ? ORDER BY widget_live.widget_id LIMIT 1`, now).toArray()[0];
  runtime.loaded = true;
  if (!row) return null;
  const { widget_id, record_id, shown_at, settings } = row;
  const round = parseRound(parseJson(row.data)) ?? startRound();
  runtime.owner = { widget_id, record_id, shown_at };
  runtime.round = round;
  return { round, shownAt: shown_at, settings };
}

/** For a widget that was just shown or hidden. `shown_at` alone would not tell two showings in the same millisecond apart. */
function forgetRound(runtime: WidgetRuntime, id: number): void {
  if (runtime.owner === null || runtime.owner.widget_id === id) dropRound(runtime);
}

/**
 * The next message asks the database again. This is the only place that ends a round, and with it its timer. `lastToggleAt`
 * stays, because hiding ends the round but not the lock after it, and so does `lastSentAt`: the pause between two messages
 * is for the pages, whatever round they are about.
 */
function dropRound(runtime: WidgetRuntime): void {
  stopWidgetTimer(runtime);
  runtime.owner = null;
  runtime.round = null;
  runtime.loaded = false;
  runtime.unsavedSince = null;
  runtime.isUnsent = false;
  runtime.lastSent.clear();
  runtime.filter = null;
  runtime.deletedMessages.clear();
  runtime.timeouts.clear();
}

/** What the server has of a shown widget now: the round in memory if it is the one that runs, else what was last saved. */
export function currentData(ctx: RoundContext): (row: { id: number; kind: string; data: string | null }) => unknown {
  const running = roundInMemory(ctx, Date.now());
  const ownId = ctx.runtime.owner?.widget_id;
  return ({ id, kind, data }) => running && id === ownId ? running.round : serverKind(kind).read(parseJson(data));
}

/** Hides what is due by `now` and returns how many widgets that were. The caller sends the message. */
export function hideDueWidgets(ctx: Sql, now: number): number {
  // First, while `widget_live` still says which ones are due.
  ctx.sql.exec("DELETE FROM widget_live_overlay WHERE widget_id IN (SELECT widget_id FROM widget_live WHERE hide_at <= ?)", now);
  return ctx.sql.exec("DELETE FROM widget_live WHERE hide_at <= ? RETURNING widget_id", now).toArray().length;
}

/**
 * When the next widget has to be hidden, null if none is shown. `nextWake` can already ask in the middle of the migrations,
 * when there is no table yet. Unlike for `canCleanUp`, a later version counts: widgets have to be hidden there, too.
 */
export function nextWidgetDueAt(ctx: ChangeContext): number | null {
  if (storedSchemaVersion(ctx) < WIDGET_SCHEMA_VERSION) return null;
  return ctx.sql.exec<{ at: number | null }>("SELECT MIN(hide_at) AS at FROM widget_live").one().at;
}

/** Hides every widget, without a message: this is for a suspension, which closes the pages, and they clear themselves then. */
export function clearWidgetLive(ctx: Sql): void {
  ctx.sql.exec("DELETE FROM widget_live_overlay");
  ctx.sql.exec("DELETE FROM widget_live");
}

/** Sends all shown widgets, also if there are none: to this page, or to every open one. */
export function sendWidgets(ctx: WidgetContext, socket?: WebSocket): void {
  const pages = ctx.widgetSockets().filter(supportsWidgets);
  const sockets = socket ? [socket].filter(supportsWidgets) : pages;
  if (sockets.length === 0) return;
  const items = shownItems(ctx);
  // `now` is for the clock of the page. `shownWidgets` leaves it out, or every look would find a difference.
  const message = { t: "widgets", now: Date.now(), scene: ctx.sceneSize(), items };
  for (const receiver of sockets) ctx.send(receiver, message);
  const { runtime } = ctx;
  const shown = new Map(items.map(({ id, data }) => [id, JSON.stringify(data)]));
  if (sockets.length === pages.length) runtime.lastSent = shown;
  // Another page did not get this. Where the two now differ, no text is right for both, and the next look has to send.
  else for (const [id, text] of runtime.lastSent) if (shown.get(id) !== text) runtime.lastSent.delete(id);
}

/**
 * Sends the state of one widget to every open page: only what the kind makes of it leaves the server. Does nothing for a
 * widget that is not shown or not in the scene, nor with `onlyIfChanged` if every page already shows the same.
 */
export function sendWidgetData(ctx: WidgetContext, id: number, onlyIfChanged = false): void {
  const sockets = ctx.widgetSockets().filter(supportsWidgets);
  const row = sockets.length === 0 ? undefined : readWidgets(ctx, id)[0];
  const info = row && widgetKindInfo(row.kind);
  if (!row || !info || !isPlaced(row) || row.hide_at === null) return;
  const settings = decodeWidgetSettings(row.settings)?.settings ?? info.defaults();
  const data = serverKind(row.kind).view(currentData(ctx)(row), settings, ctx.blockTerms(), ctx.mediaUrl);
  const shown = JSON.stringify(data);
  if (onlyIfChanged && ctx.runtime.lastSent.get(id) === shown) return;
  for (const receiver of sockets) ctx.send(receiver, { t: "widget_data", id, data });
  ctx.runtime.lastSent.set(id, shown);
}

/**
 * What the pages show, as a text to compare: only if it differs do they need a message. Null if no widget is shown, whatever
 * the size of the scene.
 */
export function shownWidgets(ctx: Pick<WidgetContext, "sql" | "sceneSize" | "runtime" | "blockTerms" | "mediaUrl">): string | null {
  const items = shownItems(ctx);
  return items.length === 0 ? null : JSON.stringify({ scene: ctx.sceneSize(), items });
}

/** By id, without a kind that this version does not know and without a widget that is not in the scene. */
function shownItems(ctx: RoundContext & Pick<WidgetContext, "blockTerms" | "mediaUrl">): WidgetItem[] {
  const dataOf = currentData(ctx);
  return readWidgets(ctx, null).flatMap((row): WidgetItem[] => {
    const info = widgetKindInfo(row.kind);
    if (!info || !isPlaced(row) || row.shown_at === null || row.hide_at === null) return [];
    const settings = decodeWidgetSettings(row.settings)?.settings ?? info.defaults();
    return [{ id: row.id, kind: row.kind, v: info.v, name: row.name, place: placeOf(row), shown_at: row.shown_at,
      hide_at: row.hide_at, settings: info.display(settings),
      data: serverKind(row.kind).view(dataOf(row), settings, ctx.blockTerms(), ctx.mediaUrl) }];
  });
}

/** Only for the showing that began at `shownAt`: data that comes late must neither show the widget again nor get into a new round. */
export function writeWidgetLiveData(ctx: Sql, id: number, shownAt: number, data: unknown, now: number): void {
  ctx.sql.exec("UPDATE widget_live SET data = ?, saved_at = ? WHERE widget_id = ? AND shown_at = ?",
    encodeData(data), now, id, shownAt);
}

/** `data` is only for the server. The overlay gets what `serverKind(…).view` makes of it. */
export function readWidgetLive(ctx: Sql, id: number): { shown_at: number; hide_at: number; data: unknown } | null {
  const row = ctx.sql.exec<{ shown_at: number; hide_at: number; data: string | null }>(
    "SELECT shown_at, hide_at, data FROM widget_live WHERE widget_id = ?", id).toArray()[0];
  return row ? { ...row, data: parseJson(row.data) } : null;
}

function encodeData(data: unknown): string | null {
  return data === null || data === undefined ? null : JSON.stringify(data);
}
